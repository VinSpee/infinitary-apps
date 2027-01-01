import { test } from "@playwright/test";
import { runStepInInstalledApp } from "./stepInCard";

/**
 * A step's command in the installed app's own terminal (docs/terminals.md,
 * "The installed app"): on each Linux package's system beside its other
 * check, and in the packaged Mac app, whose signed helper starts the shell.
 * The Windows installer's journey runs the same.
 */
test("the installed app runs a step's command in its card, and its quit ends the command", async () => {
  test.setTimeout(3 * 60_000);
  await runStepInInstalledApp(async (_app, holder) => {
    process.kill(holder, "SIGTERM");
  });
});
