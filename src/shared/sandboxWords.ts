import { CLOUD_NAMES, knownProvider, type TaskSandbox } from "./cloudSandboxes";
import * as m from "./i18n/messages.generated";

/** The cloud sandbox a task works in, said after its project; nothing for a provider this build cannot name. */
export function sandboxWords(sandbox: TaskSandbox | undefined): string | undefined {
  const known = knownProvider(sandbox?.provider);
  if (!known) return undefined;
  const words = { provider: CLOUD_NAMES[known] };
  return sandbox?.stopped ? m.placeSandboxStopped(words) : m.placeSandbox(words);
}
