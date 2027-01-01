import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * A test or script that finds an installed Google Chrome or Microsoft Edge by itself, past the owner that decides
 * whether a run may start one (scripts/installed-browser.ts). It is read lexically: the app's own finders, an installed
 * browser's file or command written out, Playwright's channels, macOS's `open -a`, and the app's task browser host in a
 * file that neither pins its engine nor starts the app in the environment that does.
 */
export type BrowserFinding = { line: number; text: string };

const FINDERS = new Set(["findChrome", "findInstalledBrowser"]);
const WRITTEN =
  /Google Chrome\.app|Microsoft Edge\.app|google-chrome|microsoft-edge|msedge|chrome\.exe/i;
const CHANNEL = /^(chrome|msedge)(-|$)/;
const APP_NAME = /^(Google Chrome|Microsoft Edge)$/;
/** What decides the engine of the task browsers a file starts. */
const DECIDES = new Set(["launchApp", "hermeticEnv", "requireInstalledBrowsers", "ENGINE_SWITCH"]);

export function browserFindings(text: string, file: string): BrowserFinding[] {
  if (!/\.[cm]?[jt]sx?$/.test(file))
    return text
      .split("\n")
      .flatMap((line, at) => (WRITTEN.test(line) ? [{ line: at + 1, text: line.trim() }] : []));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: BrowserFinding[] = [];
  const hosts: BrowserFinding[] = [];
  let decided = text.includes("INFINITARY_TASK_BROWSER_ENGINE");
  const at = (node: ts.Node): BrowserFinding => ({
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    text: node.getText(source).slice(0, 120),
  });
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      if (FINDERS.has(node.text)) found.push(at(node));
      // A stand-in's own property of that name starts nothing.
      const standIn = ts.isPropertyAssignment(node.parent) && node.parent.name === node;
      if (node.text === "createTaskBrowserHost" && !standIn) hosts.push(at(node));
      if (DECIDES.has(node.text)) decided = true;
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const { parent } = node;
      const channel =
        ts.isPropertyAssignment(parent) &&
        parent.name.getText(source) === "channel" &&
        CHANNEL.test(node.text);
      const opens =
        APP_NAME.test(node.text) &&
        ts.isArrayLiteralExpression(parent) &&
        parent.elements.some((each) => ts.isStringLiteralLike(each) && each.text === "-a");
      if (WRITTEN.test(node.text) || channel || opens) found.push(at(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return decided ? found : [...found, ...hosts];
}

/** Every test and script of the project: Vitest files, journeys, their helpers and fixtures, and the scripts. */
export function testsAndScripts(root: string): string[] {
  const code = /\.([cm]?[jt]sx?|sh|py|swift|ps1)$/;
  const under = (folder: string, take: (file: string) => boolean) =>
    readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
      .map((entry) =>
        join(entry.parentPath, entry.name)
          .slice(root.length + 1)
          .replaceAll("\\", "/"),
      )
      .filter(take);
  return [
    ...under("src", (file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)),
    ...["tests", "scripts", "docs-site/scripts"].flatMap((folder) =>
      under(folder, (file) => code.test(file)),
    ),
  ].sort();
}

/** The Vitest files that take a browser from the owner, straight or through the Chrome engine's shared site. */
export function startsInstalledBrowser(text: string): boolean {
  const source = ts.createSourceFile("file.test.ts", text, ts.ScriptTarget.Latest, true);
  return source.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      return false;
    const from = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    const names =
      bindings && ts.isNamedImports(bindings)
        ? bindings.elements.map((element) => (element.propertyName ?? element.name).text)
        : [];
    if (/scripts\/installed-browser(\.ts)?$/.test(from)) return names.includes("installedBrowser");
    return (
      /helpers\/(chromeEngineSite|browserProgram)$/.test(from) &&
      names.some((name) => ["chrome", "installed", "starts"].includes(name))
    );
  });
}

export function browserFindingsIn(
  root: string,
  files: readonly string[],
): Map<string, BrowserFinding[]> {
  const all = new Map<string, BrowserFinding[]>();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    // Parsing every test takes seconds; a file naming none of these holds no finding.
    if (!/findChrome|findInstalledBrowser|createTaskBrowserHost|chrome|edge/i.test(text)) continue;
    const findings = browserFindings(text, file);
    if (findings.length > 0) all.set(file, findings);
  }
  return all;
}
