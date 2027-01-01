# A link whose address reads hidden opens by its ref

On a signed-in page a link's address may read `[key hidden]`, and the crewmate needs to know it can still follow the link (outside issue #3882).

The rule's one home is `KEYS_HIDDEN_WORDS` (`src/core/browser/crewmateCommands.ts`), served under a page answer that hid a key, so no fixed context grows, and the first mate's prompt and tools are unchanged.

Added at its end: "A link whose address reads [key hidden] still opens by its ref."
Nothing is removed or altered.
