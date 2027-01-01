# The Node a journey run needs

Every run,
`--list` included,
first refuses a Node older than `engines.node` in `package.json`,
naming both (`scripts/node-floor.ts`):
pnpm runs a command under an older Node all the same,
and a journey that imports the core then fails to load with only a missing `node:crypto` export to show for it.
The check compares each number the field gives, the minor version included.
The field reads `>=24.7` because `src/core/standby/sealedSecrets.ts` imports `encapsulate` and `decapsulate` from `node:crypto`, which Node added in 24.7.0.
