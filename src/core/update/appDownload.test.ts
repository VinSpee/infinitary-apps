import { expect, it } from "vitest";
import { macAppDownload } from "./appDownload";

// Intent: outside request #3145 - a damaged copy is replaced by a whole one that
// opens the person's saved work, and an older stable refuses an alpha's.
it("sends an alpha to its own disk image and any other version to the downloads page", () => {
  expect(macAppDownload("0.8.25-alpha.311")).toBe(
    "https://downloads.getinfinitary.com/releases/v0.8.25-alpha.311/Infinitary-0.8.25-alpha.311-mac-universal.dmg",
  );
  for (const version of ["0.8.24", "0.8.25-dev", "0.0.0"])
    expect(macAppDownload(version)).toBe("https://getinfinitary.com/downloads/");
});
