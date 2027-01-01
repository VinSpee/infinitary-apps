import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { _electron, type ElectronApplication } from "@playwright/test";
import electronPath from "electron";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { ENGINE_SWITCH } from "../../src/main/host/engineChoice";
import { importMetaOf } from "./cjsBundle";

type Held = typeof globalThis & { __bareTaskBrowsers: TaskBrowsers };

/** The built-in task browser, its real core and host in an Electron with nothing else of the app. */
export interface BareTaskBrowser {
  app: ElectronApplication;
  /** How long the host gives one screenshot, in milliseconds. */
  captureMs: number;
  /** One of the crewmate's commands, with how long its answer took. */
  call(method: keyof CrewmateBrowser, input?: unknown): Promise<{ text: string; ms: number }>;
  close(): Promise<void>;
}

/**
 * Starts one, its bundle, data and pictures under `dir`. The hermetic
 * launcher needs the built app, which the Windows tests' job never makes.
 */
export async function bareTaskBrowser(dir: string, evidence: string): Promise<BareTaskBrowser> {
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser'; export { CAPTURE_MS } from './src/main/host/pageProtocol';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    define: importMetaOf(bundle),
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const main = join(dir, "main.cjs");
  // The app stays up with no window of its own.
  writeFileSync(main, `require("electron").app.on("window-all-closed", () => {});\n`);
  const app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [main, `--user-data-dir=${join(dir, "data")}`],
    // Windows always has Edge, which the host would otherwise choose.
    env: { ...process.env, [ENGINE_SWITCH]: "built-in" },
  });
  const captureMs = await app.evaluate(
    async ({ app: electronApp }, input) => {
      await electronApp.whenReady();
      const { createRequire } = process.getBuiltinModule("node:module");
      const { TaskBrowsers, createTaskBrowserHost, CAPTURE_MS } = createRequire(input.bundle)(
        input.bundle,
      );
      (globalThis as Held).__bareTaskBrowsers = new TaskBrowsers({
        host: createTaskBrowserHost(),
        evidenceDir: () => input.evidence,
      });
      return CAPTURE_MS as number;
    },
    { bundle, evidence },
  );
  return {
    app,
    captureMs,
    call: (method, input = {}) =>
      app.evaluate(
        async (_electron, args) => {
          const driver = (globalThis as Held).__bareTaskBrowsers.forTask("bare");
          const invoke = driver[args.method] as (input: unknown) => Promise<{ text: string }>;
          const started = Date.now();
          const answer = await invoke(args.input);
          return { text: answer.text, ms: Date.now() - started };
        },
        { method, input },
      ),
    close: async () => {
      await app.evaluate(() => (globalThis as Partial<Held>).__bareTaskBrowsers?.closeAll());
      await app.close();
    },
  };
}
