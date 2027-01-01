import { LOAD_COMMAND } from "../../../src/shared/load";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";

export const LOAD_RUN_MARKER = "wait for capacity for my heavy run";
export const LOAD_RUN_READY = ".load-run-ready";
export const LOAD_RUN_RELEASE = ".load-run-release";
export const LOAD_RUN_DEMAND = { cpu: 0.25, memoryBytes: 64 * 1024 ** 2 };

/**
 * INF-1621 piece 2: a real program starts only after the task's declared run is admitted.
 * The program asks for the release file itself every 50 ms, since both of Node's watches can miss it
 * and leave the run going for good. A directory watch (`fs.watch`) rides macOS's file events, which
 * come seconds late or never (INF-2633). Stat polling (`fs.watchFile`) tells only changes from its
 * first reading, so a release written just before that reading is never told (INF-25655).
 */
export const loadRun: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream || hasToolResults || !latestUserTail.includes(LOAD_RUN_MARKER))
      return undefined;
    return { calls: [loadRunCall()] };
  };

/** The crewmate's declared run of `LOAD_RUN_DEMAND`, in the background, as a bash call. */
export function loadRunCall(): ScriptedCall {
  const program = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(LOAD_RUN_READY)},'admitted');const look=setInterval(()=>{if(fs.existsSync(${JSON.stringify(LOAD_RUN_RELEASE)}))clearInterval(look)},50);console.log('admitted')`;
  return {
    name: "bash",
    args: {
      command: `${LOAD_COMMAND} run --processors ${LOAD_RUN_DEMAND.cpu} --memory-mib ${LOAD_RUN_DEMAND.memoryBytes / 1024 ** 2} -- node -e ${JSON.stringify(program)}`,
      background: true,
      description: "Run the declared program after capacity is available",
    },
  };
}
