# What the account vault's owners select

`AccountVault` (`src/core/pi/accountVault.ts`) keeps its owners behind its own methods (`docs/architecture.md` §16).
`accountVaultCutOffs.ts`, `accountVaultModelPool.ts` and `accountVaultSettings.ts` are imported by the vault alone,
and the first by the settings too, for a type,
so an edit to one selects the unit tests the vault selects.
An owner a module outside these imports too, even for a type, no longer inherits them:
a type another module needs belongs in `accountRecord.ts`.

Most of the vault's journeys follow it through a stand-in under `tests/e2e/` that writes the vault's files,
so each `@journey-area` line that names the vault has one beside it for each of the three.
The computer sign-in journeys follow them through `SIGN_IN_COMPUTER_PATHS` in `scripts/affected-journeys.ts`,
and the seven that only reach the vault by import through a row of `FALLBACKS` there.
`tests/unit-reach-account-vault.test.ts` holds all of it.

`accountVault.owners.test.ts` beside the vault pins what each owner answers, always through the vault's own methods.
