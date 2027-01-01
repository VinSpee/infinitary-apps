import { expect, it } from "vitest";
import { gitSsh } from "../../worker-environments/drivers/windows/hyperv.ts";

// Bug: Windows' own ssh can wait for good after its command has ended
// (docs/worker-environments.md, "A Linux on Windows"), so the driver takes the one Git brings.

const GIT = "C:\\Program Files\\Git";
const WINDOWS = ["C:\\Windows\\system32", "C:\\Windows\\System32\\OpenSSH\\"];
/** A Windows PC's own ssh, a shim of a package manager, and Git for Windows as its installer leaves it. */
const FILES = [
  "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
  "C:\\Users\\Ann\\scoop\\shims\\git.exe",
  ...["cmd\\git.exe", "bin\\git.exe", "mingw64\\bin\\git.exe"].map((file) => `${GIT}\\${file}`),
  ...["usr\\bin\\ssh.exe", "usr\\bin\\ssh-keygen.exe"].map((file) => `${GIT}\\${file}`),
];
const exists = (path: string) => FILES.includes(path);

it.each(["cmd", "bin", "mingw64\\bin"])("finds Git's ssh from a search path with its %s", (git) => {
  const Path = [...WINDOWS, "C:\\Users\\Ann\\scoop\\shims", `${GIT}\\${git}`].join(";");
  expect(gitSsh({ Path }, exists)).toBe(`${GIT}\\usr\\bin\\ssh.exe`);
});

it("never takes Windows' own", () => {
  expect(gitSsh({ PATH: WINDOWS.join(";") }, exists)).toBeUndefined();
});

// Bug: the machine's key was made with a program of Windows that a PC can lack, after its images had come.
it.each(["ssh.exe", "ssh-keygen.exe"])("takes no Git that brings no %s", (missing) => {
  const without = (path: string) => exists(path) && !path.endsWith(`usr\\bin\\${missing}`);
  expect(gitSsh({ Path: `${GIT}\\cmd` }, without)).toBeUndefined();
});
