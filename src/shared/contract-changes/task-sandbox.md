A task's row and `task_changed` may carry `sandbox`: the provider of the cloud sandbox its crewmate works in, by the provider's id, and `stopped` while that sandbox stands still.
It is there from the moment the provider is picked, on `task_changed` it is null for a work task in no sandbox, and it never names the account.

An app from before ignores it and shows that crewmate with the first mate's own computer, as it did.
A home from before sends none, so its crewmates in a sandbox stay with the first mate's own computer.
An app that meets a provider it does not know does the same.
