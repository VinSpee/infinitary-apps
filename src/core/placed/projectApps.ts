import { git } from "../workspace/git";

/** An app a project makes that has screens of its own. A cloud sandbox can read its code but not show it. */
export type ProjectApp = "desktop" | "mac" | "ios" | "android";

/** What each tool writes into the file every project built with it has. */
const MARKS: Record<ProjectApp, { pattern: string; files: string[] }> = {
  desktop: {
    pattern: '"(electron|@tauri-apps/cli)"[[:space:]]*:',
    files: ["package.json", "*/package.json"],
  },
  mac: { pattern: "MACOSX_DEPLOYMENT_TARGET", files: ["*.pbxproj"] },
  ios: { pattern: "IPHONEOS_DEPLOYMENT_TARGET", files: ["*.pbxproj"] },
  android: {
    pattern: "com\\.android\\.(application|library)|android\\.application",
    files: ["*.gradle", "*.gradle.kts", "*.toml"],
  },
};

/** The apps whose code a project's checkout holds, by its tracked files; a folder git cannot read names none. */
export async function projectApps(path: string): Promise<ProjectApp[]> {
  const found = await Promise.all(
    (Object.keys(MARKS) as ProjectApp[]).map(async (app) => {
      const { pattern, files } = MARKS[app];
      // git grep fails where nothing matches.
      const match = await git(path, ["grep", "-lIE", "-e", pattern, "--", ...files]).catch(
        () => "",
      );
      return match ? [app] : [];
    }),
  );
  return found.flat();
}
