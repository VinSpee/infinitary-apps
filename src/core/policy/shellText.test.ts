import { describe, expect, it } from "vitest";
import { changedText, changedTextRefusal, type LineShell } from "./shellText";

// Intent (#3883): a crewmate that fills in an app command's template expects its text to arrive as
// written. A shell fills in double-quoted text before the command starts, so a line whose text
// would change does not run, and a value the line sets or names on purpose still does. The lines
// below are the shapes crewmates wrote most, with their words replaced.

const NOTE = "infinitary-task-axi progress --text";
const found = (line: string, shell: LineShell = "posix") => changedText(line, shell)?.written;

describe("text a POSIX shell would change", () => {
  it.each([
    [`${NOTE} "The plan costs $14.99 a month."`, "$14.99"],
    [`${NOTE} "The limit is $20."`, "$20"],
    [`${NOTE} "Settings live in $HOME/.meter."`, "$HOME"],
    [`${NOTE} "Set \${SHOP_KEY} first."`, `\${SHOP_KEY}`],
    [`${NOTE} "It reads \${1} as the name."`, `\${1}`],
    [`${NOTE} "Run \`make\` first."`, "`make`"],
    [`${NOTE} "Built at $(git rev-parse HEAD)."`, "$(git rev-parse HEAD)"],
    [`${NOTE}="Costs $5.00."`, "$5.00"],
    [`git push && ${NOTE} "Costs $5.00."`, "$5.00"],
    [`if true; then ${NOTE} "Costs $5.00."; fi`, "$5.00"],
    [`R=$(${NOTE} "Costs $5.00.")`, "$5.00"],
    [`/opt/app/bin/${NOTE} "Costs $5.00."`, "$5.00"],
    [`f() { ${NOTE} "Costs $5.00."; }; f`, "$5.00"],
    [`${NOTE} "$(cat <<EOF\nCosts $5.00.\nEOF\n)"`, "$5.00"],
    [`T="Costs $5.00."; ${NOTE} "$T"`, "$T"],
    [`T="Costs $5.00."; ${NOTE} $T`, "$T"],
    [`A="Costs $KEY."; B="$A"; ${NOTE} "$B"`, "$B"],
    [`for t in "Run \`make\` first."; do ${NOTE} "$t"; done`, "$t"],
    [`set -- "Run \`make\` first."; ${NOTE} "$1"`, "$1"],
    [`say() { ${NOTE} "$1"; }; say "Run \`make\` first."`, "$1"],
    [`say() { local t="$1"; ${NOTE} "$t"; }; say "Run \`make\` first."`, "$t"],
    [`say() { ${NOTE} "$1"; }; f() { say "$@"; }; f "Run \`make\` first."`, "$1"],
    [`${NOTE} 'It's broken: run \`make\` and don't wait'`, "'"],
    [`${NOTE} 'It's broken; make it'`, "'"],
    [`${NOTE} 'Read the crews' plan, then \`make\`.'`, "'"],
    [`T='It's broken, so don't wait'; ${NOTE} "$T"`, "$T"],
    [`${NOTE} Run \`make\` first`, "`make`"],
    [`${NOTE} "Set \${(U)KEY} first."`, `\${(U)KEY}`],
    [`${NOTE} "Set \${=KEY} first."`, `\${=KEY}`],
    [`${NOTE} "Set $=KEY first."`, "$=KEY"],
    [`${NOTE} "Set $~KEY first."`, "$~KEY"],
    [`${NOTE} "Set $^KEY first."`, "$^KEY"],
    [`${NOTE} "Set $+KEY first."`, "$+KEY"],
    [`${NOTE} "Set $=1 first."`, "$=1"],
    [`${NOTE} "Set \${KEY:=it} first."`, `\${KEY:=it}`],
    [`${NOTE} "Run \${ make; } first."`, `\${ make; }`],
    [`${NOTE} "Run \${| make; } first."`, `\${| make; }`],
    [`T="\`make\`. Then read it."; ${NOTE} "$T"`, "$T"],
    [`T="$KEY. It must be set."; ${NOTE} "$T"`, "$T"],
    [`T="$HOME/.meter holds it."; ${NOTE} "$T"`, "$T"],
    [`read -r -d '' T <<EOF\nRun \`make\` first.\nEOF\n${NOTE} "$T"`, "$T"],
    [`read -r T <<< "Set $KEY first."; ${NOTE} "$T"`, "$T"],
    [`while read -r t; do ${NOTE} "$t"; done <<EOF\nSet $KEY first.\nEOF`, "$t"],
    [`printf -v T '%s' "Set $KEY first."; ${NOTE} "$T"`, "$T"],
    [`infinitary-share-axi draft --folder "$PWD/clock" --note "Costs $5.00."`, "$5.00"],
    [`infinitary-share-axi draft --folder "$PWD/clock" --description "Reads $HOME."`, "$HOME"],
    [`infinitary-secrets-axi inject --reason "Costs $5.00." -- "$HOME/run"`, "$5.00"],
    [`infinitary-secrets-axi inject --reason 'the crews' \`make\` plan isn't ready' -- run`, "'"],
    [`infinitary-stops-axi add --label "Costs $5.00." "kill $PID"`, "$5.00"],
    [`infinitary-browser-axi screenshot --reason "Costs $5.00."`, "$5.00"],
    [
      `infinitary-forge-axi write --method POST --path "/x" --body "{\\"body\\":\\"Set $KEY.\\"}"`,
      "$KEY",
    ],
  ])("finds it in %s", (line, written) => {
    expect(found(line)).toBe(written);
  });

  it.each([
    `${NOTE} 'The plan costs $14.99; run \`make\` in $HOME.'`,
    `${NOTE} 'It'\\''s $14.99.'`,
    `${NOTE} "It costs \\$14.99; run \\\`make\\\`."`,
    `${NOTE} "$(cat <<'EOF'\nIt's $14.99; run \`make\`.\nEOF\n)"`,
    `${NOTE} "A plain line, 5$ at most."`,
    `SHA=$(git rev-parse HEAD); ${NOTE} "Built at $SHA."`,
    `SHA=$(git rev-parse HEAD)\n${NOTE} "Built at \${SHA:0:12}."`,
    `for n in 1 2; do ${NOTE} "Round $n done."; done`,
    `git log -1 --format=%h | while read -r h; do ${NOTE} "At $h."; done`,
    `say() { ${NOTE} "$1"; }; say 'Costs $5.00.'`,
    `say() { ${NOTE} "$@"; }; say 'Costs $5.00.'`,
    `make; ${NOTE} "make ended with $?."`,
    `say() { local t="$1"; ${NOTE} "$t"; }; say 'Costs $5.00.'`,
    `set -- 'Costs $5.00.'; ${NOTE} "$1"`,
    `F="$HOME/my notes/a.md"; infinitary-task-axi report --text "$(cat "$F")"`,
    `SHA="$(git rev-parse HEAD)"; AT="$SHA"; ${NOTE} "Built at $AT."`,
    `typeset n=a; ${NOTE} "Built \${(U)n}."`,
    `${NOTE} 'Done.' 2>&1 | tail -1`,
    `infinitary-task-axi report --text 'Costs $5.00.' \\\n  --summary 'Done.'`,
    `infinitary-task-axi report --text=$(cat report.md)`,
    `infinitary-stops-axi add --label 'The server' "kill $PID"`,
    `infinitary-browser-axi open "$URL"`,
    `E="$HOME/my notes/out"; ${NOTE} "The files are in $E."`,
    `infinitary-change-axi prepare --story "@$S"`,
    `infinitary-secrets-axi inject --reason 'Deploy it.' -- deploy --name "$APP"`,
    `infinitary-integrations-axi call place act --reason 'why' '{"a":1}'`,
    `read -r -d '' T <<'EOF'\nIt's $14.99; run \`make\`.\nEOF\n${NOTE} "$T"`,
    `read -r h <<< "$(git rev-parse HEAD)"; ${NOTE} "At $h."`,
    `infinitary-task-axi report --text "$(cat "$TMPDIR/report.md")"`,
    `infinitary-task-axi report --text-file "$HOME/report.md" --summary 'Done.'`,
    `. ./lib.sh; infinitary-forge-axi read --path "$R/actions/runs?per_page=5" --fields id`,
    `infinitary-task-axi followup --input "@$DIR/one.json"`,
    `infinitary-share-axi check --folder "$PWD/shared/clock"`,
    `infinitary-share-axi version --folder "$TMPDIR/clock" --item clock`,
    `infinitary-share-axi draft --folder="$HOME/my panels/clock" --note 'Costs $5.00.'`,
    `infinitary-share-axi bring --folder "$(pwd)/clock"`,
    `infinitary-panel-axi capture --folder "$PWD/clock" --samples "$PWD/samples.json"`,
    `infinitary-task-axi followup --title 'Fix it' --test-failure --test-path "$DIR/a.test.ts"`,
    `infinitary-card-axi emit --title 'See it' --browser-page "$DIR/page.html"`,
    `infinitary-change-axi check --diagnosis-json "$(jq -c . d.json)"`,
    `infinitary-load-axi run --processors 1 --memory-mib 500 -- sh -c "echo $HOME"`,
    `echo "Costs $5.00"; git commit -m "Costs $5.00"`,
    `grep -n "infinitary-task-axi progress" "$HOME/notes.md"`,
  ])("finds none in %s", (line) => {
    expect(found(line)).toBeUndefined();
  });
});

describe("text PowerShell would change", () => {
  it.each([
    [`${NOTE} "The plan costs $14.99 a month."`, "$14.99"],
    [`${NOTE} "Settings live in $HOME\\.meter."`, "$HOME"],
    [`${NOTE} "Set $env:SHOP_KEY first."`, "$env:SHOP_KEY"],
    [`${NOTE} "Run $(New-Item a.txt) first."`, "$(New-Item a.txt)"],
    [`${NOTE} "Run \`make\` first."`, "`make`"],
    [`${NOTE} \u201cSet $KEY first.\u201d`, "$KEY"],
    [`${NOTE} @"\nSet $KEY first.\n"@`, "$KEY"],
    [`& "C:\\app\\infinitary-task-axi.cmd" progress --text "Set $KEY."`, "$KEY"],
    [`$r = ${NOTE} "Set $KEY."`, "$KEY"],
    [`$r=${NOTE} "Set $KEY."`, "$KEY"],
    [`$null = ${NOTE} "Set $KEY."`, "$KEY"],
    [`return ${NOTE} "Set $KEY."`, "$KEY"],
    [`${NOTE} "It is $null, not $true."`, "$null"],
    [`${NOTE} "It is $true or $false."`, "$true"],
    [`$t = "Set $KEY."; ${NOTE} "$t"`, "$t"],
    [`$t = "Set $KEY."; ${NOTE} $t`, "$t"],
    [`function Say($text) { ${NOTE} "$text" }; Say "Set $KEY."`, "$text"],
    [`function Say { ${NOTE} "$args" }; Say "Set $KEY."`, "$args"],
    [`${NOTE} 'It's broken: run $(make) and don't wait'`, "'"],
    [`${NOTE} 'It\u2019s broken'`, "'"],
    [`${NOTE} Run $(make) first`, "$(make)"],
  ])("finds it in %s", (line, written) => {
    expect(found(line, "powershell")).toBe(written);
  });

  it.each([
    `${NOTE} 'It''s $14.99; run \`make\` in $HOME.'`,
    `${NOTE} @'\nIt's $14.99 in $HOME.\n'@`,
    `${NOTE} "It costs \`$14.99."`,
    `$sha = git rev-parse HEAD; ${NOTE} "Built at $sha."`,
    `foreach ($n in 1..2) { ${NOTE} "Round $n done." }`,
    `$r = ${NOTE} 'Costs $5.00.'`,
    `${NOTE} 'Costs $5.00.' > $null`,
    `${NOTE} 'Costs $5.00.' 2>&1 | Out-Null`,
    `make; ${NOTE} "make ended with $LASTEXITCODE."`,
    `1..2 | ForEach-Object { ${NOTE} "Round $_ done." }`,
    `function Say($text) { ${NOTE} "$text" }; Say 'Costs $5.00.'`,
    `infinitary-task-axi report --text "$(Get-Content -Raw report.md)"`,
    `infinitary-task-axi report --text-file "$env:TEMP\\report.md"`,
    `infinitary-share-axi check --folder "$env:TEMP\\clock"`,
  ])("finds none in %s", (line) => {
    expect(found(line, "powershell")).toBeUndefined();
  });
});

it("says what the shell would replace, that nothing ran and each way that passes", () => {
  const changed = { command: "infinitary-task-axi", written: "$14.99" };
  const posix = changedTextRefusal(changed, "posix");
  expect(posix).toContain("replace $14.99 in the text you gave infinitary-task-axi");
  expect(posix).toContain("nothing on this line ran");
  for (const way of ["single quotes", "'\\''", "--text-file", '"$SHA"', '"$(cat FILE)"'])
    expect(posix).toContain(way);
  const powershell = changedTextRefusal(changed, "powershell");
  for (const way of ["single quotes", "as ''", "--text-file", '"$sha"', "Get-Content -Raw"])
    expect(powershell).toContain(way);
  const early = { ...changed, written: "'" };
  expect(changedTextRefusal(early, "posix")).toContain("apostrophe ends the single-quoted text");
});
