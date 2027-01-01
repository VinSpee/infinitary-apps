import type { SecretsView } from "@shared/secrets";
import { SECRET_ASK_CARD_WORDS } from "@shared/secrets";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { KeyringNotice } from "./KeyringPasswordForm";

// Intent: outside request #3145 - where macOS finds the app's own copy damaged,
// only a fresh copy opens Secrets, so Settings offers it there and nowhere else.
it("offers the download under the words only where the app's copy is damaged", () => {
  const drawn = (appDownload?: string) =>
    renderToStaticMarkup(
      <KeyringNotice
        view={{ availability: "locked", message: "Said", appDownload } as unknown as SecretsView}
        there={null}
        onlyThere={undefined}
        busy={false}
        check={() => {}}
        unlock={async () => {}}
      />,
    );
  expect(drawn("https://example.com/whole.dmg")).toMatch(
    new RegExp(`Said.*${SECRET_ASK_CARD_WORDS.download}</`, "s"),
  );
  expect(drawn()).toContain("Said");
  expect(drawn()).not.toContain(SECRET_ASK_CARD_WORDS.download);
});
