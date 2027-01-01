import { LIVE_ATTACHMENT_LABEL_MAX } from "@shared/cards";
import { servedNumber } from "@shared/i18n/format";
import { PLAN_PART_GOAL_MAX } from "@shared/planParts";
import { TASK_BROWSER_REQUEST_MAX } from "@shared/taskBrowser";
import { SHORT_TITLE_MAX, SHORT_TITLE_WORDS, TASK_TITLE_MAX } from "@shared/taskTitle";
import { appTool } from "../axi/appToolWords";
import { browserCommand } from "../browser/commandWords";

/** The words a crewmate's emit_card schema serves for its longest parameters. */

/**
 * The summary of what changed since the captain's last merge card
 * (INF-3715): a top-level parameter, so a Claude crewmate reads it whole.
 * It says what the summary is for and who reads it, and leaves the words to
 * the crewmate: no sections, length or required items.
 */
export const SINCE_SEEN_PARAM =
  "If the captain saw an earlier merge card, summarize changes since in your words. Only the captain reads it.";

/**
 * The saved-story rule, said once (INF-416 piece J). A top-level parameter,
 * so a Claude crewmate reads it whole. The prompt, the brief and the other
 * tools do not restate it.
 */
export const SAVED_STORY_RULE = [
  `The saved-story rule, said once: every branch and local-only change uses ${appTool("prepare_change")}'s story (${appTool("show_merge_card")} prepares, publishes and shows it; the rest applies where it is not served).`,
  `Pass the current revision as presentation here and to ${appTool("open_change")} with its saved title and one merge action (no body, body_file, risk or required_actions; autonomy on merges from it). A host-identified upstream contribution shows its published presentation as a note without actions.`,
  `Local-only skips ${appTool("open_change")}: prepare then show. Other branches publish with ${appTool("open_change")}; host uses it at green.`,
  "After a push, show the same presentation (host republishes at that version). Changed words or a later local-only/plain-branch commit need a new revision (same base/title, updated verification) published before the card.",
  "After the merge click, a same-version story revision keeps approval: publish it without another merge card; only another commit needs one.",
].join(" ");

/**
 * Files for the captain on a crewmate's card (docs/card-authoring.md, "Files
 * for the captain"). A top-level parameter, so a Claude crewmate reads it whole.
 */
export const CARD_FILES_PARAM = [
  "Files for the captain to open, edit, attach or send (absolute or working-copy-relative paths, <=1 GB each).",
  "Never give a path instead (least of all on another computer or in temp/evidence folders). A revision's list replaces the card's.",
  // i18n-exempt: a parameter description served only to the crewmate's model
  "A merge card's files go in its story's files instead.",
].join(" ");

/**
 * docs/task-graph.md, "An approved plan's chain". The careful-tick sentence
 * repeats the card contract's rule for plan cards because, in the plan-chain
 * evaluation, planners that read a plan-card rule only in the card contract
 * missed it on every two-part card; emit_card refuses a careful question
 * written in the body all the same (`carefulAskRefusal`).
 */
export const PLAN_PARTS_DESCRIPTION = `Only on an answer task's plan card: the tasks its approval files, each {id (kebab-case), title (at most ${TASK_TITLE_MAX} characters), short_title (its name in at most ${SHORT_TITLE_WORDS} words and ${SHORT_TITLE_MAX} characters, in the title's language), goal (at most ${servedNumber(PLAN_PART_GOAL_MAX)} characters), repo? (project name, the plan's own when absent), into? (the branch its change goes into, when not the project's own; into_new: true has the plan's start make it), kind (implement, fix or chore ships a change through its project's delivery; research, reproduce, retrieval or plan finds something out read-only and opens no pull request), when? {question, values}: filed only when the captain's answer holds one, review? (why you recommend a careful review of it), needs: [{on: a part id, step id or task key, moment: approved (default: it needs that work's code, files or output) or merged (only when something outside its working copy must see that work merged or released), why: what must see it, required with merged}], [] when none, waits_for?: {integration, event, filter?, why: a few words read after Waiting for, such as the runtime library's 1.8.0 release}: an outside event the part also waits for, as an Automation rule names it, moment?: tag with moment_tag?: a tag name expression, such as ^v[0-9]: it starts only once a tag, matching moment_tag when given, holds the work it needs merged}. A step's prerequisites may name part ids. The app draws a careful review tick on each change part's row, one part included, ticked for a part with a review; an answer part takes no review and no merged need on it; the body asks no careful question.`;

/**
 * The browser button, on the emit_card of a crewmate whose task has its own
 * browser (docs/task-browser.md, "From a card"); every other crewmate's
 * schema, and the Firstmate's, go without it. Its rules ride its own
 * description, which a Claude model reads.
 */
export const BROWSER_BUTTON_DESCRIPTION = [
  `Optional: label (<=${LIVE_ATTACHMENT_LABEL_MAX} chars) for a button under the card opening this task's browser to watch.`,
  "It never answers or closes the card.",
  `Needs a browser opened with ${browserCommand("open <url>")} (reopens if stopped); for a local server, pass --start '<command>' --within <seconds> (wakes you once on failure).`,
].join(" ");

/**
 * The page a crewmate's browser button opens from its task's project
 * (docs/task-browser.md, "A page from the project"). Its rules ride its own
 * description, which a Claude model reads.
 */
export const BROWSER_PAGE_DESCRIPTION = [
  "Optional (only beside browser_button): project .html/.htm working-copy-relative path (no .. or symlink) opened by the button.",
  "Serves only project files (opens current file or says missing); needs no open browser; never beside browser_handoff.",
].join(" ");

/** The label the request's description gives as its example of the captain's step to sign in. */
export const BROWSER_SIGN_IN_STEP = "Open browser and sign in";
/** And its example of the captain's step to pay, which the browser's purchase review names. */
export { BROWSER_PAY_STEP } from "@shared/taskBrowser";

/**
 * The request for the captain to take over the browser, on the same
 * crewmate's emit_card (docs/task-browser.md, "Asking for help"). Its rules
 * ride the top-level description, which a Claude model reads.
 */
export const BROWSER_HANDOFF_DESCRIPTION = [
  "Optional: ask the captain to take over this task's browser for what only a person should do - a sign-in, a code, a payment - never in a card reply.",
  `Give site (host), reason (why) and after (next step), each <=${TASK_BROWSER_REQUEST_MAX} chars.`,
  `A hand-off is a decision naming site and why, with exactly one action whose effect is { kind: "open", target: "browser" }, labeled as their step such as ${BROWSER_SIGN_IN_STEP}, beside one such as Leave waiting.`,
  "The app pauses your browser until control returns (resuming you once, earlier refs gone); put steps and values to copy in the body.",
  // i18n-exempt: served to a crewmate; a link pasted in the address field is kept nowhere (docs/task-browser.md, "Typing an address").
  "While the captain holds the browser they can type or paste an address there, so never ask for a link in a reply.",
  // i18n-exempt: served to a crewmate; the phone apps take the browser over too (docs/task-browser.md, "From a phone").
  "The captain can take it over from any of their computers or from Infinitary on their phone or tablet, so never wait for them to reach a computer. Where the site signs in with a device code, offer that beside the hand-off, with its page and code on the card.",
  `Returning control gives the signed-in site, never permission to buy, pay or submit something that matters; ${browserCommand("stop")} withdraws a waiting request.`,
  // What a purchase review names lives in the browser's home view and the
  // help of the commands that press (`BROWSER_RULES.review`), read when the
  // work reaches a purchase; this keeps who makes it (INF-6570's budget card).
  "A purchase, booking or other submission that commits the captain is the captain's to make: prepare it up to its last step and ask here, with the card as its review; your browser's home view says what a review names.",
].join(" ");

/**
 * The handoff's sign-in mark (docs/task-browser.md, "Signed-in sites"): the
 * captain's Take control opens the site in the computer's kept profile, so
 * the sign-in stays there for later tasks under the captain's rule. Its
 * rules ride its own top-level description, which a Claude model reads.
 */
export const BROWSER_SIGN_IN_DESCRIPTION = [
  "Optional, only beside browser_handoff: true whenever the captain will sign in to the site or create an account there.",
  "The captain's Take control then opens the site in this computer's kept browser profile, where the sign-in stays for later tasks under the captain's rule.",
  "Never for a code, a payment or a review alone.",
].join(" ");
