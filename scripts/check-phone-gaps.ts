import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cardRequests, diagnosticsRequest, panelRequestChannels, reads, requests } from "./phone-requests.ts";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

const ledger = "docs/phone-request-gaps.json";
type Requests = Readonly<Record<string, { reach?: string }>>;

export function phoneGapProblems(contract: Requests, phone: ReadonlySet<string>, reasons: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  for (const [channel, request] of Object.entries(contract)) {
    if (request.reach !== "views" || phone.has(channel)) continue;
    if (!Object.hasOwn(reasons, channel)) {
      problems.push(`${channel}: no reason; add one to ${ledger} or give the request to the phones in scripts/phone-requests.ts`);
      continue;
    }
    const reason = reasons[channel];
    if (typeof reason !== "string" || !/^(?:(?:refused|first-mate|command|not-needed): |task: INF-[1-9]\d* — )\S/.test(reason)) {
      problems.push(`${channel}: name a reason (refused, first-mate, command, not-needed, or task with an INF key) in ${ledger}`);
    }
  }
  for (const channel of Object.keys(reasons)) {
    const stale = !Object.hasOwn(contract, channel) ? "is no longer a request"
      : phone.has(channel) ? "is now generated for the phones"
      : contract[channel]?.reach !== "views" ? "is no longer a view request" : null;
    if (stale) problems.push(`${channel}: ${stale}; remove its reason from ${ledger}`);
  }
  return problems.sort();
}

async function main(): Promise<void> {
  const contract = JSON.parse(readFileSync(resolve(REPO_ROOT, "docs/contract.json"), "utf8")).requests as Requests;
  const reasons = JSON.parse(readFileSync(resolve(REPO_ROOT, ledger), "utf8")) as Record<string, unknown>;
  const runner = await openModuleRunner();
  try {
    const { readCatalog } = await runner.import<typeof import("../src/shared/reads.ts")>(resolve(REPO_ROOT, "src/shared/reads.ts"));
    const phone = new Set([
      ...Object.values(reads), ...Object.values(requests), ...Object.values(cardRequests), diagnosticsRequest,
      ...panelRequestChannels(contract, Object.values(readCatalog)),
    ]);
    const problems = phoneGapProblems(contract, phone, reasons);
    if (problems.length) {
      console.error(problems.join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`Phone request gaps: ${Object.keys(reasons).length} reasons, none missing or stale.`);
    }
  } finally {
    await runner.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
