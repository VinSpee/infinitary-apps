# The Google row reaches Google Chat

A Google row's `client` in `inf:integrations:list` and the `inf:integrations` push may carry `withoutChat: true`: the sign-in has none of Google Chat's permissions, so Chat's actions are refused while the row's other services work (`integrationClientViewSchema`, `src/shared/integrations.ts`).
Its `client.mcp.off` may name `chat`, Google Chat's MCP server.
A view that does not list this change gets neither: `withoutChat` is left out, `chat` is taken out of `off`, and a refusal that stops Chat alone is not sent (`src/core/connection/cardCompatibility.ts`).
It then shows the row as one from before Chat, with the same actions offered to the first mate and crew.
