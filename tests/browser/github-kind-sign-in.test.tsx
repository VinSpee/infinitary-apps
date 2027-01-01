import type { Card } from "@shared/cards";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A user's report: Settings -> Integrations' "Make a key on github" opened
 * https://github/settings/tokens/new?... A card's sign-in that names GitHub
 * by its kind, "github", reached Integrations as an address "github" and
 * opened GitHub Enterprise's key form with it. GitHub's own sign-in is
 * github.com's code sign-in, the one a card naming "github.com" starts, so a
 * card naming "github" starts that one and opens no key form.
 */

const SIGN_IN: Card = {
  id: "card-github-sign-in",
  status: "ready",
  author: "firstmate",
  priority: 10,
  title: "Sign in to GitHub", // i18n-exempt: not shown, test data
  meta: "firstmate",
  body: "<p>Sign in to GitHub so the crew can open pull requests.</p>", // i18n-exempt: test data
  actions: [
    {
      id: "sign-in",
      label: "Sign in", // i18n-exempt: test data
      default: true,
      effect: { kind: "open", target: "projects", signIn: "github" },
    },
  ],
  createdAt: 0,
};

test("a card's sign-in naming GitHub by its kind starts github.com's code sign-in", async () => {
  const home = freshHome();
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:act", {
    effect: { kind: "open", target: "projects", signIn: "github" },
  });
  bridge.answer("inf:forges:cancel", home["inf:forges:list"] as never);
  bridge.answer("inf:forges:sign-in", (host: string) => ({
    host,
    userCode: "ABCD-1234",
    verificationUri: "https://github.com/login/device",
    expiresAt: Date.now() + 15 * 60_000,
  }));
  await openSize();
  await openWindow(bridge);
  useShellStore.setState({ cards: [SIGN_IN], cardIndex: 0 });

  await useShellStore.getState().actOnCard(SIGN_IN.id, "sign-in");

  await expect.element(page.getByRole("tabpanel")).toHaveTextContent("Integrations");
  await expect.poll(() => bridge.requests("inf:forges:sign-in")).toEqual([["github.com"]]);
  expect(document.querySelector("[data-forge-key-form]")).toBeNull();
});
