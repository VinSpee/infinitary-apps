# A declared repair that outlives its request

A declared repair,
`check_change` with `conflictRepair`,
is the one change whose work goes on past the home's limit on a request (`docs/helper.md`,
"The home's limit on a request"),
since stopping it would lose what the crewmate declared (`RequestsToTheirEnd`,
`src/core/session/requestLimit.ts`).

- The answer at the limit says the work goes on and that a message will tell how it ended.
- The same declaration sent again meanwhile, its evidence and validation in the same words or others, waits on the work that runs, never on a second one.
- The crewmate hears the end once:
  as the call's answer while a call still waits for it,
  and otherwise as one message (`repair-ended-late`,
  `src/core/orchestrator/repairWakes.ts`) with that answer,
  a refusal's reason included,
  or with what stopped it.
- Work with no end after an hour is given up (`WORK_END_MS`), and the message says so.
- A restart of the app ends the work with no message, so the answer at the limit also says what to check once the hour is over.

`src/core/session/requestsToTheirEnd.bounded.test.ts` runs every order of six calls, steps, waits and ends.
