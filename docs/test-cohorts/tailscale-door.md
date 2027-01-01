# The budget of the check on who may ask for built-in Tailscale

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/axi/tailscaleDoor.integration.test.ts` | real child processes: a crew-marked program and a plain one call the connection's own local door with `curl`, and the real process list says which is which | 5 s default; 120 s for the one check that sends every caller, word, state and policy through the door |
