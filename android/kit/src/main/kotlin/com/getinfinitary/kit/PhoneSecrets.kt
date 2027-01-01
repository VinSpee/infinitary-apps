package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

/** What the home says of this phone's Secrets approvals (`inf:secrets:approvals`), the iPhone's `PhoneApprovals`. */
@Serializable
data class PhoneApprovals(
    val availability: String,
    val home: String? = null,
    val device: Enrollment? = null,
    val offered: Boolean = false,
    /** The person turned this phone's Approves secret uses switch on at the computer, so this phone offers its key now. */
    val asked: Boolean? = null,
    val waiting: List<Use> = emptyList(),
    /** Each waiting bring that gives kept keys to its program; null from a computer before signed brings. */
    val brings: List<Bring>? = null,
    /** While the computer cannot confirm the person, the name of each device set up to allow there; null otherwise. */
    val approvers: List<String>? = null,
    /** The signed formats the computer checks beside the one-use format; null from an older computer. */
    val formats: List<String>? = null,
) {
    @Serializable
    data class Enrollment(val label: String, val generation: Int, val key: String)

    /** One requested secret as the use prepared it: its name, place, reference and version. Never its value. */
    @Serializable
    data class Secret(val ref: String, val label: String, val version: Int, val environment: String = "", val name: String? = null)

    @Serializable
    data class Fact(val name: String, val value: String)

    /** One waiting use, described as the home's approval card describes it. */
    @Serializable
    data class Use(
        val request: String,
        val card: String? = null,
        val digest: String,
        val expires: Long,
        val nonce: String? = null,
        val reason: String = "",
        val recipient: String = "",
        val task: String? = null,
        val secrets: List<Secret> = emptyList(),
        val facts: List<Fact> = emptyList(),
    ) {
        /** What tells a secret apart after its name: its place, and its reference only when another of this use shares both. */
        fun detail(secret: Secret): List<String> {
            val twin = secrets.any { it.ref != secret.ref && it.label == secret.label && it.environment == secret.environment }
            return (if (secret.environment.isEmpty()) emptyList() else listOf(secret.environment)) + (if (twin) listOf(secret.ref) else emptyList())
        }

        /** A secret as the computer's card names it; from an older computer, its name, then what tells it apart. */
        fun named(secret: Secret): String {
            secret.name?.let { return it }
            val detail = detail(secret)
            return if (detail.isEmpty()) secret.label else "${secret.label} (${detail.joinToString(", ")})"
        }

        /** The sentence the system's confirmation shows, naming exactly what this Allow gives and to whom. */
        val giving: String
            get() = PhoneMessages.`phoneSecretsGiveOnce`(`recipient` = task ?: program(recipient), `secrets` = secrets.joinToString(", ") { named(it) })
    }

    /** One waiting bring that gives kept keys to its program: its Bring into Secrets signs as an Only this time does. */
    @Serializable
    data class Bring(
        val card: String,
        val pass: String,
        val request: String,
        val digest: String,
        val expires: Long,
        val nonce: String? = null,
        val recipient: String,
        val secrets: List<String>,
    ) {
        val giving: String
            get() = PhoneMessages.`phoneSecretsGiveOnce`(`recipient` = program(recipient), `secrets` = secrets.joinToString(", "))
    }

    companion object {
        fun read(value: JsonElement): PhoneApprovals = PhoneJson.format.decodeFromJsonElement(value)

        /**
         * A recipient as the system's confirmation names it: a program's path by its file name, anything else whole. On a
         * phone 320 dp wide the confirmation leaves out its PIN field once its sentence runs long, and the card the person
         * pressed on names the whole path; the iPhone's confirmation, which has room, names it whole.
         */
        fun program(recipient: String): String =
            if (recipient.startsWith("/") || WINDOWS_PATH.containsMatchIn(recipient)) recipient.substringAfterLast('/').substringAfterLast('\\')
            else recipient

        private val WINDOWS_PATH = Regex("""^([A-Za-z]:\\|\\\\)""")
    }
}

/** What this phone's approvals ask of the computer: the session to it, or a test's stand-in. */
fun interface SecretsHome {
    suspend fun request(channel: PhoneRequest, args: List<JsonElement>): JsonElement

    /** The computer's own name, which an answer with no words of its own names; a home with no name says your computer. */
    val computer: String get() = PhoneMessages.`phoneJoinYourComputer`()

    /** The ids of the live cards that ask for uses of secrets. */
    val useCards: List<String> get() = emptyList()
}

/**
 * The session as `SecretsHome`: a request that changes things goes as a change, the rest as reads. The list of approvals
 * never counts as a computer that stopped answering, since a busy one may take minutes over it: cut for it, the phone
 * asked for the whole list again and it never landed (#2917).
 */
val PhoneSession.secretsHome: SecretsHome
    get() = object : SecretsHome {
        override suspend fun request(channel: PhoneRequest, args: List<JsonElement>): JsonElement =
            if (channel.changes) change(channel, args) else ask(channel, args, waits = channel != PhoneRequest.`secretApprovals`)

        override val computer: String get() = mac.value.name

        override val useCards: List<String> get() = cards.value.filter(PhoneSecrets::asksUse).map { it.id }
    }

/**
 * This phone's side of Secrets approvals, the iPhone's `PhoneSecrets`: its key, its enrollment on one computer and its
 * decisions. The computer decides; the phone only offers its key, signs an Allow the person confirmed, or refuses.
 * Every member is used on `scope`'s one thread, as the session's are.
 */
class PhoneSecrets(
    private val home: SecretsHome,
    /** The name this phone offers with its key, the one it joined with. */
    val label: String,
    private val keys: ApprovalKeys,
    private val scope: CoroutineScope,
) {
    private val _approvals = MutableStateFlow<PhoneApprovals?>(null)
    val approvals: StateFlow<PhoneApprovals?> = _approvals.asStateFlow()
    private val _key = MutableStateFlow<ApprovalKey?>(null)
    val key: StateFlow<ApprovalKey?> = _key.asStateFlow()
    private val _damage = MutableStateFlow<ApprovalKey.Damage?>(null)
    /** The damaged record this phone last read in place of a key, which only `setUpAgain` replaces. */
    val damage: StateFlow<ApprovalKey.Damage?> = _damage.asStateFlow()
    private val _problem = MutableStateFlow<String?>(null)
    val problem: StateFlow<String?> = _problem.asStateFlow()
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    private var loaded = false
    /**
     * The list's reads (`read`): how many were asked, the last-asked one that landed and that failed, how many are out,
     * whether a change came while no more could go, and the next one, due after a wait that grows with `tries`.
     */
    private var asked = 0
    private var landed = 0
    private var missed = 0
    private var out = 0
    private var changedSince = false
    private var again: Job? = null
    private var tries = 0
    /** The offer this phone makes by itself when the computer asks. */
    internal var asking: Job? = null; private set
    /** The newest read a change notice started (`changed`). */
    internal var rereading: Job? = null; private set

    val confirmation: String get() = keys.confirmation

    enum class Standing { Unavailable, None, Damaged, Offered, Enrolled, Replaced }

    /** Enrolled only while the computer holds this phone's own key, and nothing to set up until its Secrets are open. */
    val standing: Standing
        get() {
            val approvals = _approvals.value
            if (approvals == null || approvals.availability != "available") return Standing.Unavailable
            if (_key.value == null && _damage.value != null) return Standing.Damaged
            if (approvals.offered) return Standing.Offered
            val enrolled = approvals.device ?: return Standing.None
            return if (enrolled.key == _key.value?.publicKey) Standing.Enrolled else Standing.Replaced
        }

    /**
     * The waiting use the list names on this card; null while it names none, or other rows than the card draws, since one of
     * the two is then older and an Allow would leave out a row the person saw or take one they did not.
     */
    fun named(card: String, answers: List<JsonElement> = emptyList()): PhoneApprovals.Use? {
        val waiting = _approvals.value?.waiting?.filter { it.card == card }.orEmpty()
        val drawn = answers.mapNotNull { it["name"].text }.filter { it.startsWith(PhoneDecision.rowField) }
        if (drawn.isNotEmpty() && drawn.toSet() != waiting.map { PhoneDecision.rowField + it.request }.toSet()) return null
        return waiting.firstOrNull()
    }

    /** The use a press on this card answers: its oldest row the press did not read unticked. */
    fun use(card: String, answers: List<JsonElement> = emptyList()): PhoneApprovals.Use? =
        _approvals.value?.waiting?.firstOrNull { it.card == card && reading(answers, it) == Reading.Ticked }

    /** How a press read one row's Allow box: ticked with its one value or with no box; unticked with none; else unreadable. */
    enum class Reading { Ticked, Unticked, Unreadable }

    /** What one Only this time on a shared card signs where the computer reads `rowsFormat`; null otherwise. */
    fun rows(card: String, answers: List<JsonElement> = emptyList()): Rows? {
        if (!shares(card) || _approvals.value?.formats?.contains(PhoneDecision.rowsFormat) != true) return null
        return listed(card, answers)
    }

    data class Rows(val ticked: List<PhoneApprovals.Use>, val refused: List<String>)

    /** Every row of this card the press did not read unticked, in the card's order, and the rows it read unticked. */
    internal fun listed(card: String, answers: List<JsonElement>): Rows? {
        val listed = _approvals.value?.waiting?.filter { it.card == card }.orEmpty()
        if (listed.isEmpty()) return null
        val read = listed.map { it to reading(answers, it) }
        if (read.any { it.second == Reading.Unreadable }) return null
        return Rows(read.filter { it.second == Reading.Ticked }.map { it.first }, read.filter { it.second == Reading.Unticked }.map { it.first.request })
    }

    /** Whether this card lists more than one waiting use: its Not now is then the card's own choice. */
    fun shares(card: String): Boolean = (_approvals.value?.waiting?.count { it.card == card } ?: 0) > 1

    /** The bring on this card that gives kept keys to its program, as the computer last said. */
    fun keyBring(card: String): PhoneApprovals.Bring? = _approvals.value?.brings?.firstOrNull { it.card == card }

    /** Whether this phone can approve this bring: it is enrolled and the computer gave it the bring's challenge. */
    fun allows(bring: PhoneApprovals.Bring): Boolean = standing == Standing.Enrolled && bring.nonce != null

    /** Whether this phone can allow this use itself: it is enrolled and the computer gave it this use's challenge. */
    fun allows(use: PhoneApprovals.Use): Boolean = standing == Standing.Enrolled && use.nonce != null

    /**
     * The Allow a Bring into Secrets carries when its bring gives kept keys to its program: the person confirms first, and
     * the signature covers this computer, the prepared run, its challenge and expiry.
     */
    suspend fun bringDecision(bring: PhoneApprovals.Bring): JsonObject {
        val key = _key.value
        val enrolled = _approvals.value?.device
        val computer = _approvals.value?.home
        val nonce = bring.nonce
        if (key == null || !allows(bring) || enrolled == null || computer == null || nonce == null) throw PhoneError.Refused(PhoneMessages.`phoneSecretsTurnOnFirst`())
        val message = PhoneDecision.message(computer, key.device, enrolled.generation, bring.request, bring.digest, nonce, bring.expires)
        val signature = key.sign(message, bring.giving)
        return PhoneJson.obj("device" to JsonPrimitive(key.device), "generation" to JsonPrimitive(enrolled.generation),
            "nonce" to JsonPrimitive(nonce), "signature" to JsonPrimitive(signature))
    }

    /**
     * The line under a use's choices: what Allow asks here, or where else it can be allowed. While the list does not name
     * the use, it says the phone is still reading.
     */
    fun note(use: PhoneApprovals.Use?, computer: String): String? {
        if (use == null) return Choice.Reading.notice(computer)
        if (allows(use)) return PhoneMessages.`phoneCardsApprovalAsks`(`confirmation` = confirmation)
        return Choice.SetUpFirst.notice(computer, _approvals.value?.approvers)
    }

    /** What a press on one of a use card's own choices does here (docs/secrets.md, "Remote decisions"). */
    enum class Choice {
        /** The phone confirms the person and signs an Only this time with its own key. */
        Allow,
        /** The phone confirms the person and signs Allow for this task over the card's ticked rows. */
        AllowTask,
        /**
         * The phone confirms the person and signs the one Allow on a card that gives a secret to a connection for good
         * (docs/secrets.md, "Handing a kept secret to a connection"), whose confirmation says so.
         */
        AllowGive,
        /** The phone refuses; a refusal needs no key. */
        Deny,
        /** An Only this time on a phone not enrolled: the press says where to set up, or to allow on the computer. */
        SetUpFirst,
        /** A choice confirmed on a computer, never on a phone. */
        OnComputer,
        /**
         * Any Allow while the list of approvals does not name this card's use: the phone cannot say yet who may allow it,
         * so it names no computer to do it on, sends nothing and keeps nothing to send later.
         */
        Reading;

        /** What a press says instead of deciding, for a choice made elsewhere; `approvers` while the computer cannot confirm. */
        fun notice(computer: String, approvers: List<String>? = null): String? = when (this) {
            Allow, AllowTask, AllowGive, Deny -> null
            SetUpFirst -> when {
                approvers == null -> PhoneMessages.`phoneCardsApprovalTurnOn`(`computer` = computer)
                approvers.isEmpty() -> null
                else -> PhoneMessages.`phoneCardsApprovalOnDevices`(`computer` = computer, `devices` = PhoneFormats.list(approvers, or = true))
            }
            OnComputer -> if (approvers == null) PhoneMessages.`phoneCardsDoThisOn`(`computer` = computer)
                else PhoneMessages.`phoneCardsApprovalComputer`()
            Reading -> PhoneMessages.`phoneCardsApprovalReading`(`computer` = computer)
        }

        /** The choice's tag for the journeys: the phone's own Only this time and Not now keep theirs, any other its pass's. */
        fun tag(pass: String?): String = when (this) {
            Allow -> "approval-allow"
            Deny -> "approval-deny"
            else -> "card-action-${pass.orEmpty()}"
        }
    }

    /** Which answer a choice gives, read from the start of its pass (`allow-once:<id>`, the computer's SECRET_USE_ANSWERS). */
    fun choice(pass: String?, use: PhoneApprovals.Use?): Choice = when (answer(pass)) {
        "deny" -> Choice.Deny
        else if use == null -> Choice.Reading
        "allow-once" -> if (allows(use)) Choice.Allow else Choice.SetUpFirst
        "allow-task" if _approvals.value?.formats?.contains(PhoneDecision.taskFormat) == true -> if (allows(use)) Choice.AllowTask else Choice.SetUpFirst
        "allow-give" -> if (allows(use)) Choice.AllowGive else Choice.SetUpFirst
        else -> Choice.OnComputer
    }

    /** What a press on a use card's choice does now (`press`). */
    sealed interface Press {
        /** Sends nothing and says why, or says nothing where the card already does. */
        data class Says(val words: String?) : Press
        /** Goes as the card's own choice, as on any card. */
        data object AsCard : Press
        data class Decides(val choice: Choice, val use: PhoneApprovals.Use) : Press
    }

    /**
     * What a press does by the list as it stands now, never waited for: an Allow answers only a use the list names on this
     * card, and Not now before that, or on a shared card, goes as the card's own choice.
     */
    fun press(pass: String?, card: String, answers: List<JsonElement>, computer: String): Press {
        val named = named(card, answers)
        val choice = choice(pass, named)
        if (choice == Choice.Deny) return if (named == null || shares(card)) Press.AsCard else Press.Decides(choice, named)
        if (choice == Choice.SetUpFirst || choice == Choice.OnComputer || choice == Choice.Reading) return Press.Says(choice.notice(computer, _approvals.value?.approvers))
        val use = use(card, answers) ?: return Press.Says(PhoneMessages.`secretsRowsNoneTicked`())
        return Press.Decides(choice, use)
    }

    /**
     * The computer's Secrets changed, or contact came back: every notice starts a read of its own, up to `READS_AT_ONCE`,
     * and the last-asked read to answer stands, so changes that arrive together end at the computer's last answer.
     */
    fun changed() {
        rereading = scope.launch { if (out < READS_AT_ONCE) read() else changedSince = true }
    }

    /** Reads the list unless a read is out or due: a card just shown whose use the list does not name asks for it. */
    fun look() {
        if (out == 0 && again == null) changed()
    }

    /**
     * Reads the computer's answer again, and returns once a list asked for after the call landed or failed, however many
     * are out: a press that awaits it goes by the computer's answer now. A failed read leaves the last list standing,
     * whose uses the computer still checks one by one as they are decided; a computer without phone approvals refuses
     * every read and the phone shows none.
     * When the person turned this phone's switch on at the computer, the phone offers its key at once.
     */
    suspend fun read() {
        if (!loaded) loadKept()
        again?.cancel(); again = null
        asked += 1; out += 1
        val mine = asked
        var reachable = true
        try {
            val answer = PhoneApprovals.read(home.request(PhoneRequest.`secretApprovals`,
                listOf(PhoneJson.obj("device" to JsonPrimitive(_key.value?.device ?: UNENROLLED)))))
            // An answer overtaken by one asked later is older news; one a later read has yet to answer still stands, or
            // changes that come faster than the computer answers would keep every list from landing.
            if (land(answer, mine) && answer.asked == true && !_busy.value && standing in setOf(Standing.None, Standing.Replaced, Standing.Enrolled)) {
                asking = scope.launch { setUp() }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: PhoneError.Unavailable) {
            reachable = false
        } catch (_: Exception) {
            missed = maxOf(missed, mine)
        } finally { out -= 1 }
        if (changedSince) { changedSince = false; changed(); return }
        // Out of reach nothing can be asked, and the next reach reads again. Otherwise the last list that landed stands,
        // and the phone asks again without waiting for a change.
        if (!reachable || out > 0) return
        if (missed > landed || home.useCards.any { named(it) == null }) readLater() else tries = 0
    }

    private fun land(answer: PhoneApprovals, mine: Int): Boolean {
        if (mine <= landed) return false
        landed = mine
        _approvals.value = answer
        return true
    }

    private fun readLater() {
        val wait = minOf(LONGEST_PAUSE_MS, 2_000L shl minOf(tries, 5))
        tries += 1
        again = scope.launch {
            delay(wait)
            again = null
            read()
        }
    }

    /**
     * Offers this phone's key to the computer, which asks the person to compare the code and confirm there. A phone whose
     * enrollment the computer no longer holds offers a new key; a kept key it could not read before is read again first.
     */
    suspend fun setUp() {
        if (_busy.value) return
        _busy.value = true; _problem.value = null
        try {
            if (_key.value == null && !loaded) { _key.value = keptKey(); _damage.value = null; loaded = true }
            if (_key.value == null || standing == Standing.Replaced) { _key.value = keys.create(); loaded = true }
            offer()
        } catch (damaged: PhoneError.DamagedApproval) {
            _damage.value = damaged.damage
        } catch (error: Exception) {
            _problem.value = error.message
        } finally { _busy.value = false }
    }

    /**
     * Set up approvals again, the person's choice for a damaged record: a new key under a new device name in place of only
     * that record, which the computer enrolls like a first key. A refused replacement reads the record again.
     */
    suspend fun setUpAgain() {
        val damage = _damage.value
        if (_busy.value || damage == null) return
        _busy.value = true; _problem.value = null
        try {
            try {
                _key.value = keys.replace(damage)
            } catch (error: Exception) {
                loaded = false
                read()
                _problem.value = error.message
                return
            }
            _damage.value = null; loaded = true
            try { offer() } catch (error: Exception) { _problem.value = error.message }
        } finally { _busy.value = false }
    }

    private suspend fun offer() {
        val key = _key.value ?: return
        asked += 1
        val mine = asked
        land(PhoneApprovals.read(home.request(PhoneRequest.`secretEnroll`, listOf(PhoneJson.obj(
            "device" to JsonPrimitive(key.device), "label" to JsonPrimitive(label), "key" to JsonPrimitive(key.publicKey))))), mine)
    }

    /** Reads the kept key; a damaged record is its own state, and any other failure is a problem to show, never an absence. */
    private suspend fun loadKept() {
        try { _key.value = keys.load(); _damage.value = null; loaded = true; _problem.value = null }
        catch (damaged: PhoneError.DamagedApproval) { _key.value = null; _damage.value = damaged.damage; _problem.value = null }
        catch (error: Exception) { _problem.value = error.message }
    }

    /** The kept key, or null when it keeps none or only a key it refuses, which a new key replaces. */
    private suspend fun keptKey(): ApprovalKey? = try { keys.load() } catch (_: PhoneError.UnusableApproval) { null }

    /** The result of one decision, in the words the phone shows. */
    sealed interface Outcome {
        data object Accepted : Outcome
        data object StillWaiting : Outcome
        data class Refused(val words: String) : Outcome

        companion object {
            /**
             * A receipt is not acceptance of a different choice, nor permission to repeat an uncertain use. `computer`
             * names the computer that sent the receipt.
             */
            fun of(state: String, allowing: Boolean, computer: String): Outcome = when {
                (allowing && state in setOf("executing", "completed")) || (!allowing && state == "denied") -> Accepted
                state == "waiting" -> StillWaiting
                else -> Refused(when (state) {
                    "unavailable" -> PhoneMessages.`phoneSecretsRefusedUnavailable`()
                    "expired" -> PhoneMessages.`phoneSecretsRefusedExpired`()
                    "denied" -> PhoneMessages.`phoneSecretsRefusedDenied`()
                    "cancelled", "invalidated" -> PhoneMessages.`phoneSecretsRefusedGone`()
                    "executing", "completed" -> PhoneMessages.`phoneSecretsRefusedStarted`()
                    else -> PhoneMessages.`phoneSecretsRefusedUnknown`(`computer` = computer)
                })
            }
        }
    }

    /** Allows one use: the person confirms now, and the signature covers this computer, request, digest, challenge and expiry. */
    suspend fun allow(use: PhoneApprovals.Use, reason: String = use.giving): Outcome {
        val key = _key.value
        val enrolled = _approvals.value?.device
        val computer = _approvals.value?.home
        val nonce = use.nonce
        if (key == null || standing != Standing.Enrolled || enrolled == null || computer == null || nonce == null) throw PhoneError.Refused(PhoneMessages.`phoneSecretsTurnOnFirst`())
        val message = PhoneDecision.message(computer, key.device, enrolled.generation, use.request, use.digest, nonce, use.expires)
        val signature = key.sign(message, reason)
        return decide(PhoneJson.obj("kind" to JsonPrimitive("allow"), "request" to JsonPrimitive(use.request), "device" to JsonPrimitive(key.device),
            "generation" to JsonPrimitive(enrolled.generation), "nonce" to JsonPrimitive(nonce), "signature" to JsonPrimitive(signature)))
    }

    /**
     * Allows a shared card's ticked rows with one signature (`PhoneDecision.rowsFormat`): the person confirms once, and the
     * signature covers each row's request, digest, challenge and expiry in the card's order; the unticked rows go beside it.
     * `pass` is the choice pressed, which the computer allows only while its card still offers it.
     */
    suspend fun allowRows(card: String, pass: String, ticked: List<PhoneApprovals.Use>, refused: List<String>, task: Boolean = false): Outcome {
        val key = _key.value
        val enrolled = _approvals.value?.device
        val computer = _approvals.value?.home
        if (key == null || standing != Standing.Enrolled || enrolled == null || computer == null || ticked.isEmpty()) throw PhoneError.Refused(PhoneMessages.`phoneSecretsTurnOnFirst`())
        val uses = ticked.map { use ->
            PhoneDecision.Use(use.request, use.digest, use.nonce ?: throw PhoneError.Refused(PhoneMessages.`phoneSecretsTurnOnFirst`()), use.expires)
        }
        val message = PhoneDecision.rowsMessage(computer, key.device, enrolled.generation, uses, task)
        val signature = key.sign(message, if (task) PhoneMessages.`phoneSecretsGiveTask`(`count` = uses.size) else PhoneMessages.`phoneSecretsGiveRows`(`count` = uses.size))
        val decision = mutableMapOf<String, JsonElement>(
            "kind" to JsonPrimitive("allow-rows"), "card" to JsonPrimitive(card), "pass" to JsonPrimitive(pass),
            "device" to JsonPrimitive(key.device), "generation" to JsonPrimitive(enrolled.generation),
            "uses" to JsonArray(uses.map { PhoneJson.obj("request" to JsonPrimitive(it.request), "nonce" to JsonPrimitive(it.nonce)) }),
            "refused" to JsonArray(refused.map(::JsonPrimitive)), "signature" to JsonPrimitive(signature),
        )
        if (task) decision["allows"] = JsonPrimitive("task")
        return decide(JsonObject(decision))
    }

    /**
     * Decides a press on a use card's own choice: Allow for this task signs the ticked rows; on a shared card whose computer
     * reads `rowsFormat`, Only this time signs every ticked row at once; otherwise it decides the one use.
     */
    suspend fun decide(choice: Choice, use: PhoneApprovals.Use, card: String, pass: String?, answers: List<JsonElement>): Outcome {
        if (choice == Choice.AllowTask) {
            val rows = pass?.let { listed(card, answers) }
            if (pass == null || rows == null || rows.ticked.isEmpty()) throw PhoneError.Refused(PhoneMessages.`phoneSecretsRefusedGone`())
            return allowRows(card, pass, rows.ticked, rows.refused, task = true)
        }
        if (choice == Choice.Allow && pass != null) {
            val rows = rows(card, answers)
            if (rows != null && rows.ticked.isNotEmpty()) return allowRows(card, pass, rows.ticked, rows.refused)
        }
        return decide(choice, use)
    }

    /** Decides one use by a choice the phone makes itself: Only this time and a give's Allow sign and Not now refuses. */
    suspend fun decide(choice: Choice, use: PhoneApprovals.Use): Outcome = when (choice) {
        Choice.Allow -> allow(use)
        Choice.AllowGive -> allow(use, PhoneMessages.`secretsGiveConfirm`())
        Choice.Deny -> deny(use)
        Choice.SetUpFirst, Choice.OnComputer, Choice.AllowTask, Choice.Reading -> throw PhoneError.Refused(PhoneMessages.`phoneSecretsTurnOnFirst`())
    }

    /** Refuses one use. A refusal needs no key. */
    suspend fun deny(use: PhoneApprovals.Use): Outcome =
        decide(PhoneJson.obj("kind" to JsonPrimitive("deny"), "request" to JsonPrimitive(use.request)))

    private suspend fun decide(decision: JsonObject): Outcome {
        val decided = home.request(PhoneRequest.`secretDecide`, listOf(decision))
        // The answer to the press never waits on the next list, which may take the computer minutes.
        changed()
        return Outcome.of(decided["state"].text ?: "", allowing = decision["kind"].text != "deny", computer = home.computer)
    }

    companion object {
        /** A device name no phone keeps, for reading before this phone has a key. */
        const val UNENROLLED = "unenrolled"

        /**
         * The most reads out at once for changes. A computer slower than its changes would otherwise be asked for one more
         * list at every change; a change past this many is read once one of them ends.
         */
        const val READS_AT_ONCE = 4

        /** The longest wait before the list is read again after a failure, or while it does not name a card on the stage. */
        const val LONGEST_PAUSE_MS = 60_000L

        /** Which answer a use card's choice gives, from the start of its pass. */
        private fun answer(pass: String?): String? = pass?.substringBefore(':')

        /**
         * Whether this card asks for uses of secrets, which this phone allows only as the computer's list of approvals names
         * them. Read from the card, so it holds before that list has come.
         */
        fun asksUse(card: PhoneCard): Boolean =
            !card.isPast && card.value["ended"].isNull && card.author == "host" &&
                card.id.startsWith(PhoneDecision.useCard) && card.actions.any { it["effect"]["op"].text == "secrets-decision" }

        /**
         * Whether this button is a use card's Not now. It needs no list and no signature: sent as the card's own choice, it
         * refuses every use the card lists (docs/secrets.md, "Remote decisions").
         */
        fun refusesUse(action: JsonElement, card: PhoneCard): Boolean = asksUse(card) && answer(action["id"].text) == "deny"

        /**
         * Whether a choice draws as a small link beside the note, apart from the choices made here: one only a computer makes,
         * and while the list is still read, one that usually is, so the choices keep their places as it lands.
         */
        fun aside(choice: Choice, pass: String?): Boolean =
            choice == Choice.OnComputer || (choice == Choice.Reading && answer(pass) !in setOf("allow-once", "allow-task", "allow-give"))

        /**
         * Whether this button is a Secrets confirmation the computer asks of the person at it, such as Confirm on an
         * approval key's enrollment: the phone says to do it there and sends nothing. An ask's Don't save and a bring's
         * Don't bring or Read it hand nothing out, so the phone sends those as any other choice. The iPhone's
         * `PhoneSwipeDecision.onMac` for Secrets.
         */
        fun onComputer(action: JsonElement, card: PhoneCard): Boolean =
            action["effect"]["kind"].text == "host" && action["effect"]["op"].text == "secrets-decision" &&
                !(PhoneSecretAsk.of(card) != null && action["declines"].flag) && !PhoneSecretBring.isDecision(action, card) &&
                !refusesUse(action, card)

        /** How a press read one row's Allow box. */
        fun reading(answers: List<JsonElement>, use: PhoneApprovals.Use): Reading {
            val box = answers.firstOrNull { it["name"].text == PhoneDecision.rowField + use.request } ?: return Reading.Ticked
            val values = box["values"].list
            if (values.isEmpty()) return Reading.Unticked
            return if (values.size == 1 && values[0].text == PhoneDecision.rowValue) Reading.Ticked else Reading.Unreadable
        }
    }
}
