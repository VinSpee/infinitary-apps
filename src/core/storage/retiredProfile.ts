import { existsSync } from "node:fs";
import { join } from "node:path";
import { RETIRED_PROFILE_MARKER } from "../../shared/userDataFolders";

export { RETIRED_PROFILE_MARKER };

export const RETIRED_PROFILE_TITLE = "Your saved work has moved to Infinitary";
export const RETIRED_PROFILE_MESSAGE =
  "This saved work now lives in Infinitary. Open Infinitary to continue. Nothing here has been changed.";

export function isProfileRetired(dataRoot: string): boolean {
  return existsSync(join(dataRoot, RETIRED_PROFILE_MARKER));
}
