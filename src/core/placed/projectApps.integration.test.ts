import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "../workspace/git";
import { projectApps } from "./projectApps";

// Intent: the captain's ask to improve the context the decision model gets: a change to a project
// with a phone app needs Xcode or Android tools though its words never say so. Each file below holds
// the lines this repository's own files, or each tool's own project template, have.
const FILES = {
  "package.json": '{\n  "devDependencies": {\n    "electron": "43.2.0"\n  }\n}\n',
  "ios/App.xcodeproj/project.pbxproj": "\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 26.0;\n",
  "mac/App.xcodeproj/project.pbxproj": "\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 26.0;\n",
  "android/app/build.gradle.kts": 'plugins {\n  id("com.android.application")\n}\n',
};

async function project(files: Record<string, string>) {
  const path = scratchDir("project-apps-");
  await git(path, ["init", "-q"]);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  await git(path, ["add", "-A"]);
  return path;
}

it.each<[string, Record<string, string>, string[]]>([
  ["a desktop app", { "package.json": FILES["package.json"] }, ["desktop"]],
  ["every app", FILES, ["desktop", "mac", "ios", "android"]],
  [
    "a service that only writes about them",
    {
      "package.json": '{ "description": "An electron and Android news feed" }',
      "notes.md": "IPHONEOS_DEPLOYMENT_TARGET and com.android.application",
    },
    [],
  ],
])("names the apps %s holds", async (_, files, apps) => {
  expect(await projectApps(await project(files))).toEqual(apps);
});

it("names none for a folder git cannot read", async () => {
  expect(await projectApps(scratchDir("project-apps-none-"))).toEqual([]);
});
