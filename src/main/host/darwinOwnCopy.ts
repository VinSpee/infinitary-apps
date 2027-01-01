import koffi from "koffi";
import { hostPlatform } from "../../core/platform";

/**
 * macOS's check of the copy of the app that is running, against that copy's own
 * signature: 0 when it passes, else the OSStatus it failed with, and undefined
 * where macOS cannot be asked. The Keychain's service makes the same check
 * before it shows a dialog for a saved item, and refuses with no dialog when it
 * fails (docs/secrets.md, "In the app").
 */
export type OwnCopyCheck = () => Promise<number | undefined>;

/**
 * The failures that mean the files on disk no longer match the signature they
 * came with: errSecCSSignatureFailed and errSecCSInfoPlistFailed. Any other
 * code, such as errSecCSStaticCodeChanged for a copy replaced while it runs,
 * says nothing against the copy in place, so it is only logged.
 */
const DAMAGED = new Set([-67061, -67030]);

export function saysDamaged(status: number | undefined): boolean {
  return status !== undefined && DAMAGED.has(status);
}

/** Runs on one of Koffi's worker threads, since the check reads the app's program file. */
export const checkOwnCopy: OwnCopyCheck = async () => {
  if (hostPlatform() !== "darwin") return undefined;
  try {
    const security = koffi.load("/System/Library/Frameworks/Security.framework/Security");
    const coreFoundation = koffi.load(
      "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
    );
    const copySelf = security.func("SecCodeCopySelf", "int32", [
      "uint32",
      koffi.out(koffi.pointer(koffi.pointer("void"))),
    ]);
    const checkValidity = security.func("SecCodeCheckValidity", "int32", [
      "void *",
      "uint32",
      "void *",
    ]);
    const release = coreFoundation.func("CFRelease", "void", ["void *"]);
    const self: [unknown] = [null];
    const status = copySelf(0, self) as number;
    if (status !== 0 || self[0] == null) return status;
    try {
      return await new Promise<number>((resolve, reject) => {
        checkValidity.async(self[0], 0, null, (error: unknown, checked: number) => {
          if (error) reject(error);
          else resolve(checked);
        });
      });
    } finally {
      release(self[0]);
    }
  } catch {
    return undefined;
  }
};
