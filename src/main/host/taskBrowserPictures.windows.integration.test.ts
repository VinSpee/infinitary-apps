import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BareTaskBrowser, bareTaskBrowser } from "../../../tests/helpers/bareTaskBrowser";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { TASK_BROWSER_PAGE } from "../../shared/taskBrowser";

/**
 * The built-in engine's pictures on Windows, one after another on a fresh
 * page and after a scroll (outside issue #540, reproduced by INF-11788):
 * Windows never answered a never-shown window's first screenshot, and then
 * every other one, so pictures alternated. The real core and Electron host
 * run in a bare Electron; `tests/e2e/task-browser-pictures.spec.ts` checks
 * the same on Linux and the Mac.
 */

// An unanswered picture waits out the command's 30 s bound.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// Three bands, each one page tall: a picture at the top is all red, one at the bottom all green.
const BANDS = { top: [208, 0, 0], middle: [0, 0, 208], bottom: [0, 160, 0] } as const;
const band = (rgb: readonly number[]) =>
  `<div style="height:${TASK_BROWSER_PAGE.height}px;background:rgb(${rgb.join(",")})"></div>`;
const SITE = `<!doctype html><title>Pictures</title><style>body{margin:0;background:#fff}</style>
${band(BANDS.top)}${band(BANDS.middle)}${band(BANDS.bottom)}`;

describe.runIf(process.platform === "win32")(
  "the built-in task browser's pictures on Windows",
  () => {
    let bare: BareTaskBrowser | undefined;
    let server: Server | undefined;
    let url = "";
    let evidence = "";

    // A describe body runs even where runIf skips the file, and the scratch
    // cleanup's afterAll does not, so the folder is made here.
    beforeAll(async () => {
      const dir = scratchDir("task-browser-pictures-");
      evidence = join(dir, "evidence");
      server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(SITE);
      });
      await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
      url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
      bare = await bareTaskBrowser(dir, evidence);
    });

    afterAll(async () => {
      await bare?.close();
      await new Promise((done) => server?.close(done));
    });

    // The colour of the picture's centre column on its first, middle and last row.
    const rows = (app: BareTaskBrowser["app"], name: string) =>
      app.evaluate(
        ({ nativeImage }, path) => {
          const image = nativeImage.createFromPath(path);
          const { width, height } = image.getSize();
          // toBitmap is BGRA.
          const bitmap = image.toBitmap();
          const at = (y: number) => {
            const i = (y * width + Math.floor(width / 2)) * 4;
            return [bitmap[i + 2], bitmap[i + 1], bitmap[i]];
          };
          return { width, height, colours: [at(0), at(Math.floor(height / 2)), at(height - 1)] };
        },
        join(evidence, `${name}.png`),
      );

    const near = (colour: (number | undefined)[], want: readonly number[]) =>
      colour.every((value, i) => Math.abs((value ?? -999) - (want[i] ?? 0)) <= 24);

    it("answers every picture in a row, the first included, and after a scroll, each whole within the screenshot's bound", async () => {
      const { app, call, captureMs: bound } = bare as BareTaskBrowser;
      const photograph = async (name: string, want: readonly number[]) => {
        const answer = await call("capture", { name });
        expect(answer.text, name).toContain("Saved");
        expect(answer.ms, `${name} took ${answer.ms} ms`).toBeLessThan(bound);
        const picture = await rows(app, name);
        expect({ width: picture.width, height: picture.height }, name).toEqual(TASK_BROWSER_PAGE);
        for (const colour of picture.colours)
          expect(near(colour, want), `${name}: ${colour.join(",")}`).toBe(true);
      };
      await call("navigate", { url });
      for (let shot = 1; shot <= 5; shot++) await photograph(`top-${shot}`, BANDS.top);
      await call("act", { action: "scroll", direction: "bottom" });
      for (let shot = 1; shot <= 2; shot++) await photograph(`bottom-${shot}`, BANDS.bottom);
      await call("close");
    });
  },
);
