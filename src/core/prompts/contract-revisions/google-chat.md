# Google's row reaches Google Chat

Google Chat joins the Google row, as issue #1071 asks: one Google sign-in covers it too, and a sign-in that leaves Chat's permissions out keeps every other service.

What the first mate is now told:

- The `integration-add` line says `google` connects Gmail, Calendar, Drive, Docs, Sheets and Google Chat.

Before and after, the one served sentence this alters:

- Altered, kept: "Connect an integration when asked (kind: github, gitlab, github-enterprise, google for Gmail, Calendar, Drive, Docs and Sheets, ...)" now reads "google for Gmail, Calendar, Drive, Docs, Sheets and Google Chat"; nothing else in it changes.

Home: the `app_change` line (`src/shared/integrationActions.ts`).
The actions themselves are the row's own descriptions, which the integrations command serves when an agent reads the row; they are not part of this contract.
The fixed context does not grow: the line is served only when the first mate reads that area, and it is two words longer.
