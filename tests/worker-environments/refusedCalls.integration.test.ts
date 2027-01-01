import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * Intent: the release note's "your crew's commands reach none of your PC's
 * files". WSL serves them on a socket of Hyper-V's own kind.
 * Formal verification (bounded check), the rule: a program inside opens no
 * socket of Hyper-V's own kind, by whichever of the processor's calls it asks.
 * windowsLinux.integration.test.ts shows that both ways into an environment
 * refuse the calls.
 */

const REFUSE = resolve("worker-environments/drivers/windows/guest/refuse.pl");
/** An environment's root may set a filter; anyone else first gives up new privileges. */
const REFUSING = `require $ARGV[0]; shift; my $intel = (POSIX::uname())[4] eq 'x86_64';
syscall($intel ? 157 : 167, 38, 1, 0, 0, 0) == 0 or die; refuse_calls() or die;`;
const REFUSED = 1;

function perl(script: string, ...args: string[]) {
  const { stdout, stderr } = spawnSync("perl", ["-e", `${REFUSING} ${script}`, REFUSE, ...args], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
  });
  return stdout + stderr;
}
/** The error a call of a 64-bit program ends with, 0 when it worked. */
const asks = (...words: (number | string)[]) =>
  Number(perl(`print syscall(${words.join(",")}) < 0 ? $! + 0 : 0`));

const vm = 40;
const internet = 2;
const intel = process.arch === "x64";
const socket = intel ? 41 : 198;

it.runIf(process.platform === "linux")("refuses a 64-bit program a socket to Windows", () => {
  expect(asks(socket, vm, 1, 0)).toBe(REFUSED);
  // The kernel reads the kind from the lower half of its word alone.
  expect(asks(socket, `${vm} + (1 << 32)`, 1, 0)).toBe(REFUSED);
  expect(asks(425, 1, 0)).toBe(REFUSED);
  if (intel) expect(asks("0x40000000 + 41", vm, 1, 0)).toBe(REFUSED);
  expect(asks(socket, internet, 1, 0)).toBe(0);
  expect(asks(socket, 1, 1, 0)).toBe(0);
});

it.runIf(process.platform === "linux" && intel)(
  "refuses a 32-bit program a socket to Windows",
  () => {
    const program = join(scratchDir("refused-calls-"), "asks");
    /** Makes one call of a 32-bit program and ends with its error, or 0. */
    const asks32 = (number: number, first: number, second = 0, third = 0, kind = 0) => {
      writeFileSync(program, program32(number, first, second, third, kind), { mode: 0o755 });
      return Number(perl("print system($ARGV[0]) >> 8", program));
    };
    expect(asks32(359, vm, 1)).toBe(REFUSED);
    expect(asks32(425, 1)).toBe(REFUSED);
    expect(asks32(102, 1, WORDS_AT, 0, vm)).toBe(REFUSED);
    expect(asks32(359, internet, 1)).toBe(0);
    // Asks for a name of no socket, which only the kernel itself can answer: EBADF.
    expect(asks32(102, 6, WORDS_AT, 0, 999)).toBe(9);
  },
);

const AT = 0x08048000;
const HEADERS = 52 + 32;
/** Where the program keeps socketcall's own words: the kind, a stream and no protocol. */
const WORDS_AT = AT + HEADERS + 64;

/** A whole program for a 32-bit Intel Linux: an ELF file whose code makes the one call. */
function program32(number: number, first: number, second: number, third: number, kind: number) {
  const file = Buffer.alloc(HEADERS + 64 + 12);
  file.write("\x7fELF\x01\x01\x01", "latin1");
  const word = (at: number, ...values: number[]) => {
    for (const [index, value] of values.entries()) file.writeUInt32LE(value, at + index * 4);
  };
  const half = (at: number, ...values: number[]) => {
    for (const [index, value] of values.entries()) file.writeUInt16LE(value, at + index * 2);
  };
  half(16, 2, 3);
  word(20, 1, AT + HEADERS, 52);
  half(40, 52, 32, 1);
  word(52, 1, 0, AT, AT, file.length, file.length, 5, 0x1000);
  const load = (register: number, value: number) => {
    const code = Buffer.alloc(5, 0xb8 + register);
    code.writeUInt32LE(value, 1);
    return code;
  };
  Buffer.concat([
    ...[load(0, number), load(3, first), load(1, second), load(2, third)],
    // int 0x80; xor ebx, ebx; neg eax; js over the next two bytes when it worked; mov ebx, eax
    Buffer.from([0xcd, 0x80, 0x31, 0xdb, 0xf7, 0xd8, 0x78, 0x02, 0x89, 0xc3]),
    load(0, 1),
    Buffer.from([0xcd, 0x80]),
  ]).copy(file, HEADERS);
  word(HEADERS + 64, kind, 1, 0);
  return file;
}
