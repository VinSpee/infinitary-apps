# Bundles brought into a partial clone

`src/core/workspace/bundles.bounded.test.ts` has a budget of 60 s for each of its two bounded checks (the slower one took 12.1 s on a loaded Mac).
With real git,
it makes a partial clone and another computer's copy for each of 102 branches,
and drops each object in turn from 21 smaller bundles,
bringing a later branch built on each after it,
six cases at once at the run's own priority.
