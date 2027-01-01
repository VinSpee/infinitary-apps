import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { parsePairingLink } from "../../src/shared/devices";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { SSH_SERVER_AVAILABLE, type SshServer, startSshServer } from "../helpers/sshServer";
import { ask } from "./deviceFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { joinByLink } from "./replacedPage";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import {
  commandSearch,
  focusOn,
  pressKey,
  pressWindowKey,
  typeInto,
  untilFocused,
  untilWindowCommands,
} from "./windowKeys";

/**
 * Connecting to an existing first mate from any window, by keys alone
 * (docs/view.md, "The switcher"): the computer's name at the top opens the
 * menu with one first mate kept too, Connect to an existing first mate opens
 * Join by its address with its field focused, and the form says what the
 * address found. Every app runs on this computer; a throwaway SSH server on
 * loopback stands in for the other computer's, and each of its sessions
 * reads the data folder that computer's account would.
 */

/** A card on a first mate's stage, so its window is told apart and its first mate counts as used. */
function used(title: string): string {
  const dir = scratchDir("connect-first-mate-");
  const db = openDatabase(dir);
  new CardStore(db).upsert({
    id: "card-seeded",
    author: "firstmate",
    priority: 50,
    meta: "harbour",
    status: "ready",
    createdAt: Date.now(),
    title,
    body: "<p>Ready when you are.</p>",
    actions: [],
  });
  db.close();
  return dir;
}

/** The ssh a computer here starts, whose sessions at `sshd` read `userDataDir` as the account there. */
function sshToward(sshd: SshServer, userDataDir: string): string {
  const there = scratchDir("connect-first-mate-there-");
  return sshd.ssh({
    remote: { HOME: there, CFFIXED_USER_HOME: there, INFINITARY_USER_DATA_DIR: userDataDir },
  }).program;
}

const topLine = (page: Page) => page.locator("[data-first-mate-switcher]");

/** Opens the menu at the top by its key and walks to the item named. */
async function menuItem(app: ElectronApplication, page: Page, name: string | RegExp) {
  await untilWindowCommands(page, 30_000);
  await pressWindowKey(app, "i", ["meta"]);
  const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitemradio", { name }).or(menu.getByRole("menuitem", { name }));
  for (
    let step = 0;
    step < 6 && !(await item.evaluate((node) => node === document.activeElement));
    step++
  )
    await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  return { menu, item };
}

/** Types the address and port into the form the menu opened, whose field already holds focus. */
async function typeAddress(page: Page, sshd: SshServer): Promise<void> {
  const field = page.locator("#join-address");
  await untilFocused(field);
  await typeInto(field, sshd.address);
  await page.keyboard.press("Tab");
  await typeInto(page.locator("#join-port"), String(sshd.port));
  await page.keyboard.press("Enter");
}

/** Connects from the menu by the address typed, answering the key line and the question. */
async function connect(app: ElectronApplication, page: Page, sshd: SshServer): Promise<void> {
  await menuItem(app, page, m.devicesFirstMatesConnect());
  await page.keyboard.press("Enter");
  await typeAddress(page, sshd);
  const key = page.locator("[data-join-key]");
  await expect(key.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  const confirm = page.locator('[data-join-another-mac="confirm"]');
  await pressKey(confirm.getByRole("button", { name: "Control it from here" }), "Enter");
}

async function controls(page: Page, title: string): Promise<void> {
  await expect(page.locator("[data-remote-control]")).toHaveAttribute(
    "data-remote-control",
    "in-reach",
    { timeout: 60_000 },
  );
  await expect(shownCard(page, title)).toBeVisible({ timeout: 30_000 });
}

test("from a window on its own first mate, the menu connects to a second one while the first runs", async () => {
  test.skip(!SSH_SERVER_AVAILABLE, "needs the system's own SSH server and client");
  test.setTimeout(240_000);
  const harbour = used("Chart the harbour");
  const boathouse = used("Paint the boathouse");
  const pro = await launchApp({
    userDataDir: harbour,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro", INFINITARY_JOINS_FROM_ANOTHER_MAC: "1" },
  });
  const sshd = await startSshServer();
  sshd.knownHosts("unknown");
  let mini: LaunchedApp | undefined;
  try {
    mini = await launchApp({
      userDataDir: boathouse,
      env: { INFINITARY_DEVICE_NAME: "Mac mini", INFINITARY_SSH: sshToward(sshd, pro.userDataDir) },
    });
    const { app, page } = mini;
    await expect(topLine(page)).toHaveAccessibleName(
      m.devicesFirstMatesMenuNamed({ name: "Mac mini" }),
    );

    await test.step("the address form also leads to its link", async () => {
      await menuItem(app, page, m.devicesFirstMatesConnect());
      await page.keyboard.press("Enter");
      await untilFocused(page.locator("#join-address"));
      await pressKey(page.locator("[data-join-paste-instead]"), "Enter");
      await expect(page.locator('[data-join-another-mac="paste"]')).toBeVisible();
      await page.keyboard.press("Escape");
      if (!(await topLine(page).isVisible())) await page.keyboard.press("Escape");
      await expect(topLine(page)).toBeVisible();
    });

    await connect(app, page, sshd);
    await controls(page, "Chart the harbour");

    // Its own first mate kept running: the menu lists it, and shows it again.
    const own = await menuItem(app, page, /^Mac mini/);
    await expect(own.item).toContainText(m.devicesFirstMatesThisComputer());
    await page.keyboard.press("Enter");
    await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
  } finally {
    await mini?.close();
    await sshd.stop();
    await pro.close();
  }
});

test("from a window that controls one first mate, the menu connects to a second one and keeps the first", async () => {
  test.skip(!SSH_SERVER_AVAILABLE, "needs the system's own SSH server and client");
  test.setTimeout(240_000);
  const joins = { INFINITARY_JOINS_FROM_ANOTHER_MAC: "1" };
  const harbour = used("Chart the harbour");
  const mainsail = used("Rig the mainsail");
  const pro = await launchApp({
    userDataDir: harbour,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro", ...joins },
  });
  const studio = await launchApp({
    userDataDir: mainsail,
    env: { INFINITARY_DEVICE_NAME: "Studio", ...joins },
  });
  const sshd = await startSshServer();
  sshd.knownHosts("unknown");
  let air: LaunchedApp | undefined;
  try {
    air = await launchApp({
      env: {
        INFINITARY_DEVICE_NAME: "MacBook Air",
        INFINITARY_SSH: sshToward(sshd, studio.userDataDir),
      },
    });
    const { app, page } = air;
    // Nothing was done with this first mate yet, so a join replaces it and the top left is empty.
    await expect(topLine(page)).toHaveCount(0);
    const { link } = await pro.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    await joinByLink(page, link);
    await controls(page, "Chart the harbour");
    await expect(topLine(page)).toHaveAccessibleName(
      m.devicesFirstMatesMenuNamed({ name: "MacBook Pro" }),
    );

    await connect(app, page, sshd);
    await controls(page, "Rig the mainsail");
    const first = await menuItem(app, page, /^MacBook Pro/);
    await expect(first.item).toContainText(m.devicesFirstMatesAnswers(), { timeout: 60_000 });
    await page.keyboard.press("Enter");
    await controls(page, "Chart the harbour");
  } finally {
    await air?.close();
    await sshd.stop();
    await studio.close();
    await pro.close();
  }
});

test("Join by its address says what it found there", async () => {
  test.skip(!SSH_SERVER_AVAILABLE, "needs the system's own SSH server and client");
  test.setTimeout(300_000);
  const harbour = used("Chart the harbour");
  const own = [1, 2, 3].map(() => used("Paint the boathouse"));
  const underPolicy = (policy: unknown) => {
    const dir = scratchDir("connect-first-mate-policy-");
    writeFileSync(join(dir, "managed-policy.json"), JSON.stringify(policy));
    return launchApp({ env: { INFINITARY_MANAGED_POLICY_DIR: dir } });
  };
  const open: { close: () => Promise<unknown> }[] = [];
  const sshd = await startSshServer();
  try {
    const pro = await launchApp({
      userDataDir: harbour,
      env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
    });
    open.push(pro);
    const phones = await underPolicy({ allowRemoteAccess: ["phones"] });
    open.push(phones);
    const closed = await underPolicy({ disableRemoteAccess: true });
    open.push(closed);
    const { link } = await pro.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    // An account that runs work for MacBook Pro's first mate, with none of its own.
    const worker = scratchDir("connect-first-mate-worker-");
    mkdirSync(join(worker, "work"));
    writeFileSync(
      join(worker, "work", "home.json"),
      JSON.stringify({ homeKey: parsePairingLink(link).key }),
    );
    // The address typed also names the account; the organization is the computer's.
    const organization = m.devicesJoinAtOrganization({ name: "127.0.0.1" });
    const worksFor = m.devicesJoinAtWorksFor({
      address: `ssh://${sshd.address}:${sshd.port}`,
      name: "MacBook Pro",
    });
    for (const [there, refused, words] of [
      [phones.userDataDir, "organization", organization],
      [closed.userDataDir, "organization", organization],
      [worker, "works-for", worksFor],
    ] as const) {
      const mini = await launchApp({
        userDataDir: own.shift(),
        env: { INFINITARY_DEVICE_NAME: "Mac mini", INFINITARY_SSH: sshToward(sshd, there) },
      });
      try {
        const { app, page } = mini;
        if (refused === "works-for") {
          await joinByLink(page, link);
          await controls(page, "Chart the harbour");
        }
        await menuItem(app, page, m.devicesFirstMatesConnect());
        await page.keyboard.press("Enter");
        await typeAddress(page, sshd);
        const yes = page.locator("[data-join-key]").getByRole("button").first();
        const warn = page.locator(`[data-join-refused="${refused}"]`);
        await expect(yes.or(warn).first()).toBeVisible();
        if (await yes.isVisible()) await pressKey(yes, "Enter");
        await expect(warn).toContainText(words);
        await expect(page.locator("#join-address")).toHaveValue(sshd.address);
      } finally {
        await mini.close();
      }
    }
  } finally {
    for (const app of open.reverse()) await app.close();
    await sshd.stop();
  }
});

test("command search and the first mate both open Add another first mate", async () => {
  const { app, page, close } = await launchApp({ withMockProvider: true });
  try {
    const place = settingsSection(page, "devices").locator('[data-setting="add-first-mate"]');
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await untilFocused(search.field);
    await typeInto(search.field, "existing first mate");
    const row = search.dialog.locator('[role="option"][data-command-setting="add-first-mate"]');
    await expect(row).toContainText(m.devicesFirstMatesAdd());
    const count = await search.rows.count();
    for (let i = 0; i < count && (await row.getAttribute("aria-selected")) !== "true"; i++)
      await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(place).toHaveAttribute("data-setting-landed", "on");
    await expect(place.locator("[data-join-address-chip]")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-settings-column]")).toHaveCount(0);

    await ask(page, "show-settings", { section: "devices", item: "add-first-mate" });
    await expect(place).toHaveAttribute("data-setting-landed", "on");
    await focusOn(place.locator("[data-join-address-chip]"));
    await page.keyboard.press("Enter");
    await untilFocused(page.locator("#join-address"));
  } finally {
    await close();
  }
});
