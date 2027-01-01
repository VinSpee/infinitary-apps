import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { scratchDir } from "./helpers/scratchDirs";

// Issue #3845: an upgrade of the Ubuntu package while the app runs took the app's AppArmor profile away.
// The scripts here are the package's own, over stand-ins for the system's tools;
// scripts/linux-upgrade-case.sh runs them under a real dpkg and a real AppArmor.

const ROOT = join(__dirname, "..");
const BASH = "/bin/bash";

function program(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

const PROFILE = "profile infinitary /opt/infinitary/infinitary flags=(unconfined) {}\n";
/** What a system tool does before it goes on: nothing, or end the script that started it, as a power loss would. */
const CUT =
  'n=$(($(cat "$CASE/calls") + 1)); echo $n > "$CASE/calls"; [ "$n" != "$(cat "$CASE/cut")" ] || { kill -9 $PPID; exit 1; }';

/** A computer with AppArmor, holding the published 0.8.24 with its profile loaded. */
function computer() {
  const root = scratchDir("infinitary-upgrade-");
  const folder = join(root, "etc/apparmor.d");
  mkdirSync(folder, { recursive: true });
  mkdirSync(join(root, "opt/infinitary/resources/launcher"), { recursive: true });
  writeFileSync(join(folder, "infinitary"), PROFILE);
  writeFileSync(join(root, "opt/infinitary/resources/apparmor-profile"), PROFILE);
  writeFileSync(join(root, "loaded"), "");
  const bin = join(root, "bin");
  for (const tool of ["cp", "mv", "rm"]) program(join(bin, tool), `${CUT}\nexec /bin/${tool} "$@"`);
  program(join(bin, "sync"), CUT);
  program(join(bin, "apparmor_status"), "exit 0");
  // As the real one: a file that names no profile takes none away, and loads none.
  program(
    join(bin, "apparmor_parser"),
    [
      'case " $* " in *" --skip-kernel-load "*) exit 0 ;; esac',
      CUT,
      'for file; do :; done; grep -q "^profile infinitary " "$file" || exit 0',
      'case "$1" in --remove) /bin/rm -f "$CASE/loaded" ;; --replace) : > "$CASE/loaded" ;; esac',
    ].join("\n"),
  );
  for (const tool of [
    "update-alternatives",
    "update-mime-database",
    "update-desktop-database",
    "runuser",
  ])
    program(join(bin, tool), "exit 0");

  const place = (text: string) =>
    text
      // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholder, matched literally.
      .replaceAll("${executable}", "infinitary")
      // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholder, matched literally.
      .replaceAll("${sanitizedProductName}", "infinitary")
      .replace(/(?<=[\s'"=])\/(?=(?:etc|opt|usr)\/)/g, `${root}/`);
  const packaged = (name: string) =>
    place(readFileSync(join(ROOT, "packaging/linux", name), "utf8"));
  const scripts = {
    "before-install": packaged("scripts/before-install.sh"),
    "after-install": packaged("scripts/after-install.tpl"),
    "after-remove": packaged("scripts/after-remove.tpl"),
    // The step of 0.8.24's removal script that every upgrade from it still runs.
    "after-remove of 0.8.24": place(
      `P=/etc/apparmor.d/infinitary\nif [ -f "$P" ]; then apparmor_parser --remove "$P" || true; rm -f "$P"; fi\n`,
    ),
    launcher: packaged("launcher/infinitary")
      .replace(`DIR=${root}/opt/infinitary`, `DIR=${root}/app`)
      .replaceAll("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", `${root}/restricts`),
  };
  writeFileSync(join(root, "restricts"), "1\n");
  program(join(bin, "unshare"), "exit 1");
  program(join(root, "app/infinitary"), 'echo "$*"');

  return {
    /** Runs one of the package's scripts, cut off at its `cut`th command; answers how many it started and what it said. */
    async run(script: keyof typeof scripts, words: readonly string[], cut = 0) {
      const file = join(root, "script");
      writeFileSync(file, scripts[script]);
      writeFileSync(join(root, "calls"), "0\n");
      writeFileSync(join(root, "cut"), `${cut}\n`);
      return await new Promise<{ commands: number; said: string }>((done, failed) => {
        const ran = spawn(BASH, [file, ...words], {
          env: { ...hostEnv(), PATH: `${bin}:/usr/bin:/bin`, CASE: root },
          stdio: ["ignore", "pipe", "ignore"],
        });
        let said = "";
        ran.stdout.on("data", (chunk) => {
          said += chunk;
        });
        ran.on("error", failed).on("close", (code) => {
          if (code !== (cut === 0 ? 0 : null))
            failed(new Error(`${script} ${words.join(" ")} ended with ${code}`));
          const commands = Number(readFileSync(join(root, "calls"), "utf8"));
          done({ commands, said: said.trim() });
        });
      });
    },
    loaded: () => existsSync(join(root, "loaded")),
    /** Each file the system loads at its start, with what it holds. */
    files: () =>
      Object.fromEntries(
        readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
      ),
    withoutProfile() {
      rmSync(join(folder, "infinitary"));
      rmSync(join(root, "loaded"));
    },
  };
}
type Computer = ReturnType<typeof computer>;
type Step = readonly [Parameters<Computer["run"]>[0], ...string[]];

// Each word dpkg (deb-postrm(5)) and rpm (the count of versions left) start a removal script with.
it.each([
  ["remove", true],
  ["purge", true],
  ["0", true],
  ["upgrade", false],
  ["failed-upgrade", false],
  ["abort-install", false],
  ["abort-upgrade", false],
  ["disappear", false],
  ["1", false],
  ["2", false],
] as const)(
  "the removal script started with %s takes the profile away: %s",
  async (word, takes) => {
    const box = computer();
    await box.run("after-remove", [word]);
    expect(box.loaded()).toBe(!takes);
    expect(box.files()).toEqual(takes ? {} : { infinitary: PROFILE });
  },
);

/** dpkg's order on an upgrade (deb-postrm(5), Debian policy 6.6). */
const upgrade = (from: Step[0]): readonly Step[] => [
  ["before-install", "upgrade", "0.8.24"],
  [from, "upgrade", "0.8.25"],
  ["after-install", "configure", "0.8.24"],
];
const FROM = ["after-remove of 0.8.24", "after-remove"] as const;

// The rule: through an upgrade the kernel holds the profile at every moment, and a file the system loads at its
// start holds it whole; the upgrade, finished or given up, leaves the profile's own file alone.
// Cut off at every command of every script, from either version's removal script.
it.each(FROM)(
  "an upgrade over %s keeps the profile wherever it is cut off",
  async (from) => {
    const steps = upgrade(from);
    const whole = computer();
    const cases: { at: number; cut: number }[] = [];
    for (const [at, [script, ...words]] of steps.entries()) {
      const { commands } = await whole.run(script, words);
      for (let cut = 1; cut <= commands; cut++) cases.push({ at, cut });
      cases.push({ at, cut: 0 });
    }
    // Each script whole, and the install script's copy and load at the least.
    expect(cases.length).toBeGreaterThanOrEqual(5);
    const lane = async () => {
      for (let one = cases.shift(); one !== undefined; one = cases.shift()) {
        const { at, cut } = one;
        const box = computer();
        for (const [script, ...words] of steps.slice(0, at)) await box.run(script, words);
        const [script, ...words] = steps[at] as Step;
        await box.run(script, words, cut);
        const moment = `${script}, cut off at command ${cut || "none"}`;
        expect(box.loaded(), moment).toBe(true);
        expect(Object.values(box.files()), moment).toContain(PROFILE);
        // An earlier version's launcher looks for the file until the new package is unpacked.
        if (at === 0) expect(Object.keys(box.files()), moment).toContain("infinitary");
        expect((await box.run("launcher", ["run"])).said, moment).toBe("run");
        // The package is installed again, which runs the whole order once more.
        for (const [again, ...rest] of steps) {
          await box.run(again, rest);
          expect(Object.values(box.files()), `${moment}, then ${again}`).toContain(PROFILE);
        }
        expect(box.loaded(), moment).toBe(true);
        expect(box.files(), moment).toEqual({ infinitary: PROFILE });
      }
    };
    await Promise.all([lane(), lane(), lane(), lane()]);
  },
  25_000,
);

it("an upgrade given up while it unpacks puts the profile's file back", async () => {
  const box = computer();
  await box.run("before-install", ["upgrade", "0.8.24"]);
  await box.run("after-remove", ["abort-upgrade", "0.8.24"]);
  expect(box.loaded()).toBe(true);
  expect(box.files()).toEqual({ infinitary: PROFILE });
});

it.each(["remove", "purge"])(
  "%s after an upgrade that never finished takes the profile",
  async (word) => {
    const box = computer();
    await box.run("before-install", ["upgrade", "0.8.24"]);
    await box.run("after-remove of 0.8.24", ["upgrade", "0.8.25"]);
    await box.run("after-remove", [word]);
    expect(box.loaded()).toBe(false);
    expect(box.files()).toEqual({});
  },
);

it("a system with no profile gets none from the pre-install script", async () => {
  const box = computer();
  box.withoutProfile();
  await box.run("before-install", ["upgrade", "0.8.24"]);
  expect(box.files()).toEqual({});
  expect(box.loaded()).toBe(false);
});
