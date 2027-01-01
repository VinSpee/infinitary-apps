export const reads = { cards: "inf:cards:list", feed: "inf:feed:recent" };

export const requests = {
  converse: "inf:converse", lastTurn: "inf:conversation:last-turn", board: "inf:tasks:board",
  // INF-6366: the strip's rounds and the Conversation, a page at a time (docs/ios.md, "Talk and tasks").
  conversation: "inf:conversation:thread",
  detail: "inf:tasks:detail", search: "inf:tasks:search", asks: "inf:tasks:asks", crew: "inf:tasks:crewmate",
  live: "inf:tasks:crewmate:live", result: "inf:tasks:crewmate:result",
  run: "inf:task:run", pin: "inf:task:pin", steer: "inf:task:steer", interrupt: "inf:task:interrupt",
  notifications: "inf:settings:notifications:get",
  conversationState: "inf:conversation:state", computers: "inf:computers:presence",
  // INF-1109's phone approvals (docs/secrets.md, "Remote decisions").
  secretApprovals: "inf:secrets:approvals", secretEnroll: "inf:secrets:enroll", secretDecide: "inf:secrets:decide",
  // INF-4239 piece 4: Keep on Infinitary's own ask to keep a secret (docs/secrets.md, "Asking to keep a secret").
  secretKeep: "inf:secrets:keep",
  // Bring into Secrets on Infinitary's own bring card: the pass and the ticked rows (docs/secrets.md, "Bringing secrets from another tool").
  secretBring: "inf:secrets:bring",
  // INF-3454's phone part: Google's row in the phone's Settings (docs/ios.md, "Google in Settings").
  integrations: "inf:integrations:list", signIn: "inf:integrations:sign-in", signInReturn: "inf:integrations:sign-in-return",
  signInCancel: "inf:integrations:sign-in-cancel", integrationRemove: "inf:integrations:remove",
  // INF-6342: the person's own Google client, kept from its file on the computer (docs/ios.md, "Google in Settings").
  keepClient: "inf:integrations:client",
  // Issue 2439: that client is removed again before its account signs in (docs/ios.md, "Google in Settings").
  forgetClient: "inf:integrations:forget-client",
  // The Google row's return check: back from Google Cloud, the phone asks the computer to check Google again (docs/ios.md, "Google in Settings").
  integrationCheck: "inf:integrations:check",
  // Several Google accounts: a sign-in that came back as another account is added as its own row or let go (docs/ios.md, "Google in Settings").
  otherAccount: "inf:integrations:other-account",
  // INF-3563: the phone's Settings pages read what the computer's Settings reads and change it through the
  // computer's own actions (docs/ios.md, "Settings pages in the computer's words").
  accounts: "inf:accounts:list", quota: "inf:quota:snapshot", providers: "inf:auth:providers",
  devicesShown: "inf:devices:shown", deviceSignIns: "inf:devices:sign-ins", firstmateAccount: "inf:settings:firstmate-account:get",
  automations: "inf:automation:list", automationHistory: "inf:automation:history", automationPreview: "inf:automation:preview",
  automationProjects: "inf:projects:list",
  // A change to a project file's rule, applied from the phone's rule page (docs/project-files.md, "Apply").
  automationApply: "inf:automation:apply",
  automationState: "inf:automation:state", automationPauseAll: "inf:automation:pause-all", automationSave: "inf:automation:save",
  usageSummary: "inf:usage:summary", projects: "inf:repos:list", projectsFolder: "inf:repos:folder",
  projectConfigure: "inf:repos:configure", runbooks: "inf:settings:runbooks:get", runbookSet: "inf:settings:runbooks:set",
  // A project runbook's waiting change, applied at the commit its row shows (docs/runbooks.md, "From a project").
  runbookApply: "inf:settings:runbooks:apply",
  // An added runbook's Remove, Update and Turn back on, as its row on the computer has them (docs/personal-panels.md, "Updates and withdrawals").
  runbookRemove: "inf:settings:runbooks:remove", addedUpdate: "inf:settings:added:update", addedTurnOn: "inf:settings:added:turn-on",
  // INF-17153's and INF-19239's plans, parts phone-community and phone-community-tabs: Community's Find, Added and Mine
  // with their presses, and whether the person's star shows (docs/ios.md, "Community"). A phone never sends
  // `inf:star:opened`, so its visits record nothing.
  listingFind: "inf:settings:listings:find", listingAdd: "inf:settings:listings:add", star: "inf:star:get",
  listingsMine: "inf:settings:listings:mine", share: "inf:settings:share",
  // INF-21958's plan, part phones: how each of the person's own items stands beside its shared copy, and what Keep to
  // myself, a listing's pick and Unlink change. The computer reads GitHub; the phone never does.
  listingsCopies: "inf:settings:listings:copies", listingsLink: "inf:settings:listings:link",
  // INF-19745's plan, part phone-pages: a shared item's own page and its panel's picture, which the computer reads from
  // GitHub and checks for the phone.
  listingLook: "inf:settings:listings:look", listingPicture: "inf:settings:listings:picture",
  addedPanels: "inf:settings:added-panels:get", addedPanelRemove: "inf:settings:added-panels:remove",
  // INF-4012's direction 1: the computer's own update, read and started from the phone on any major (src/shared/homeUpdate.ts).
  homeUpdate: "inf:home-update:status", homeUpdateInstall: "inf:home-update:install", homeUpdateLater: "inf:home-update:later",
  // INF-14651's plan, part 2: Check for updates reads the computer's release source now (`home-update-check.md`).
  homeUpdateCheck: "inf:home-update:check",
  // INF-4794: the phone hands its computer where its cards are pushed, or null to stop (docs/phone-push.md).
  devicesPush: "inf:devices:push",
  // The phone tells its computer whether its own Tailscale is on (docs/ios.md, "Tailscale in this app").
  devicesPhoneTailscale: "inf:devices:phone-tailscale",
  // INF-6763's plan, part 3: the revert icon takes back the newest message (docs/task-capture.md, "Taking back a message").
  takeBack: "inf:conversation:take-back",
  // Interrupt in the message box, and Try again on the message it set aside (docs/composer.md, "Interrupting your first mate").
  interruptFirstmate: "inf:firstmate:interrupt", tryAgain: "inf:firstmate:try-again",
  // A call with the first mate, held through the home (docs/live-voice.md, "From a phone").
  liveVoice: "inf:settings:live-voice",
  callShown: "inf:call:shown", callStart: "inf:call:start", callAudio: "inf:call:audio", callCard: "inf:call:card", callEnd: "inf:call:end",
  // INF-15533's plan, part voice-phone-calls: what the phone's run of a voice move came to (docs/live-voice.md, "From a phone").
  callMoved: "inf:call:moved",
  // INF-16277's plan, part iphone-call-speaker: where the phone plays the voice, for the call-start trace (docs/live-voice.md, "From a phone").
  callOutput: "inf:call:output",
  // The call that is on, whichever device holds it, which this phone shows and may end (docs/live-voice.md, "From a phone").
  callNow: "inf:call:now",
  // A phone that has not chosen its own crew grouping starts from the computer's, once (docs/ios.md, "Grouping the crew").
  crewGrouping: "inf:settings:crew-grouping:get",
  // INF-6888's part 3: the person's own color themes worked out, which the phone draws under Yours (docs/themes.md).
  ownThemes: "inf:settings:own-themes:get",
  // INF-7521's plan, part 3: each picture the captain sent, read by its record and number (docs/composer.md, "Pictures you sent").
  sentPicture: "inf:pictures:sent",
  // INF-9573's plan, part 1: the first-run record so the phone shows the stage greeting on an empty home.
  firstRun: "inf:app:first-run",
  // INF-10525: the phone answers a move's reach check the home asks it by `inf:view:ask` (docs/ios.md, "Moving the first mate").
  viewAnswer: "inf:view:answer",
  devicesAddedAddressAdd: "inf:devices:added-address:add",
  // A task's browser, watched and driven from the phone (docs/task-browser.md, "From a phone").
  browserWatch: "inf:browser:watch", browserUnwatch: "inf:browser:unwatch", browserSize: "inf:browser:size",
  browserInput: "inf:browser:input", browserTake: "inf:browser:take", browserReturn: "inf:browser:return",
  browserAsk: "inf:browser:ask", browserStop: "inf:browser:stop", browserReopen: "inf:browser:reopen",
  // A Report sheet's facts and its Send (docs/sharing.md, "A report of a model's words").
  reportPreview: "inf:settings:sharing:report-preview", report: "inf:settings:sharing:report",
  // A card shared as a link (docs/card-links.md, "Sharing from a phone"): the first mate's computer builds, seals and
  // sends the copy; the phone only names the card and the author's choices, then reads what came in from the link.
  cardLinks: "inf:card-links:get", cardLinkCard: "inf:card-links:card", cardLinkPreview: "inf:card-links:preview",
  cardLinkPost: "inf:card-links:post", cardLinkPostSwitch: "inf:card-links:post-switch",
  cardLinkCreate: "inf:card-links:create", cardLinkUpdate: "inf:card-links:update", cardLinkEnd: "inf:card-links:end",
  cardLinkDecision: "inf:card-links:show-decision", cardLinkCounts: "inf:card-link-input:counts",
  cardLinkInput: "inf:card-link-input:card", cardLinkRemove: "inf:card-link-input:remove",
  // #660: the captain's Private sites list, by which a card's plain http addresses link (src/shared/linkify.ts); the
  // push of the same name hands each change.
  privateSites: "inf:browser:private-sites",
};

export const cardRequests = {
  act: "inf:cards:act", close: "inf:cards:close", seen: "inf:cards:seen", seenUpdate: "inf:cards:seen-update",
  thread: "inf:cards:thread", past: "inf:cards:past", reply: "inf:cards:reply",
  picture: "inf:cards:picture", typeface: "inf:cards:typeface", media: "inf:cards:media", data: "inf:cards:data",
  // A piece of a code library or binary file a card's body names, for the card's own page.
  library: "inf:cards:library",
  // INF-3887: a merge card's proof log opens in the phone's log reader.
  log: "inf:cards:log",
  // INF-944 item 3: opening a minimized card on the phone brings it back on the Mac too.
  minimize: "inf:cards:minimize",
  // INF-2794: every live note's one button, Done or Got it.
  noteDone: "inf:cards:note-done",
  // INF-5445 piece 2: each open card's unsent draft, read at each welcome and changed once the captain pauses.
  drafts: "inf:cards:drafts", draft: "inf:cards:draft",
  // What a review button's model menu lists, read each time the captain opens it.
  reviewModels: "inf:cards:review-models",
  // What a ready plan card's Approve button menu lists, read each time the captain opens it.
  buildMenu: "inf:cards:build-menu",
  // INF-7850 part 2: a card's file for the captain, a piece of 1 MB at a time, which the phone opens in its viewer.
  file: "inf:cards:file",
  // A crewmate's card held for its close-out, a card away for its critique or advice among them, brought forward on a tap.
  show: "inf:cards:show",
};

export const diagnosticsRequest = "inf:settings:sharing:phone";

const panelHostRequests = ["inf:plugins:invoke", "inf:plugins:db", "inf:plugins:integrations", "inf:plugins:fetch",
    "inf:plugins:retry", "inf:plugins:update", "inf:plugins:allow", "inf:plugins:ask-again", "inf:plugins:ask-firstmate", "inf:plugins:library", "inf:plugins:files", "inf:plugins:personal:list", "inf:shell:preferences", "inf:cards:list",
    "inf:plugins:app-panels", "inf:plugins:app-panel-files",
    // The captain's own panel's `files.show`: native code reads the kept file a piece at a time into the system viewer.
    "inf:plugins:kept-file",
    // A panel's granted setting change, once the computer takes it from a view (`panel-settings-from-a-view`), and the
    // task moves and pins of a panel that moves tasks, each sent only on the captain's own tap in the panel's page
    // (panelHost.ts).
    "inf:plugins:settings:change", "inf:task:run", "inf:task:pin",
    // The captain's first tap in a panel's page, which native code sends itself (`panel-pressed-once`).
    "inf:plugins:pressed"];

export function panelRequestChannels(
  contractRequests: Readonly<Record<string, { reach?: string }>>,
  reading: readonly { channel: string }[],
): string[] {
  // A read only the computer's own window may ask, such as Observe's, stays out: the phone could never be answered.
  return [...new Set([...reading.map((read) => read.channel), ...panelHostRequests])]
    .filter((channel) => contractRequests[channel]?.reach === "views" || panelHostRequests.includes(channel)).sort();
}
