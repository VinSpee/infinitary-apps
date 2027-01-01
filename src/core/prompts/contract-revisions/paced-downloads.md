# Downloads that give way

A crewmate's large download filled the link of a computer someone was using, so a list of cards that took under a second took many.
INF-24956's approved plan, part 1, gives crewmates a way to start such a download so that it gives way (`docs/paced-downloads.md`).

The one served home is `CREWMATE_LOAD_LINE` in `src/core/pi/piResources.ts`, with its Windows version, which both gain one sentence of about 50 tokens.
The load command's help says what `--download` does and what it cannot slow.
An Antigravity crewmate's words are byte for byte the same, and so are the first mate's prompt and tools, so its fixed context does not grow.

## Served sentence ledger

- Added: Start a download of a few gigabytes with `infinitary-load-axi run --download -- <program> [arguments]`: it starts at once, with no needs to declare, and gives way while someone uses this computer.

No served sentence is removed or altered.
