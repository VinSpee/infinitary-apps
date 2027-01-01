import { isAlphaVersion } from "@shared/semver";
import { DOWNLOADS_PAGE } from "@shared/sitePages";
import { PUBLIC_RELEASE_NAMES } from "./releaseSource";
import { buildDownloadUrl } from "./updateChannels";

/**
 * Where a person gets a whole copy of the Mac app that runs `version`. The
 * downloads page lists only the newest stable, which refuses work an alpha has
 * already moved on, so an alpha names its own disk image instead.
 */
export function macAppDownload(version: string): string {
  return isAlphaVersion(version)
    ? buildDownloadUrl(version, `Infinitary-${version}-mac-universal.dmg`, PUBLIC_RELEASE_NAMES)
    : DOWNLOADS_PAGE;
}
