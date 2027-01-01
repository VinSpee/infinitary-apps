"use strict";

/**
 * Node's `fs` as a thread sees a file the system holds or reads slowly,
 * for `src/core/tasks/handoverFiles.test.ts`: opening a file whose name
 * starts with `held-` waits, as macOS's privacy question holds an open()
 * until someone answers it, and so does each read of a file whose name
 * starts with `slow-`, as a slow disk's does. Every other call is Node's own.
 *
 * A wait ends only when the test ends it, never after a time: the thread
 * posts the gate it waits at on the `held-file-system` channel, and the test
 * stores 1 in it, or leaves it shut until the thread is ended.
 *
 * It is plain CommonJS because the keep's thread loads it with `require`
 * from evaluated source, which reads no TypeScript.
 */

const fs = require("node:fs");
const path = require("node:path");
const { BroadcastChannel } = require("node:worker_threads");

const waits = new BroadcastChannel("held-file-system");
// An idle thread keeps no process alive, and neither does its channel.
waits.unref();
const slow = new Set();

function waitForTest() {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  waits.postMessage(gate);
  Atomics.wait(gate, 0, 0);
}

module.exports = {
  ...fs,
  openSync(file, ...rest) {
    const name = path.basename(file);
    if (name.startsWith("held-")) waitForTest();
    const fd = fs.openSync(file, ...rest);
    if (name.startsWith("slow-")) slow.add(fd);
    return fd;
  },
  readSync(fd, ...rest) {
    if (slow.has(fd)) waitForTest();
    return fs.readSync(fd, ...rest);
  },
  closeSync(fd) {
    slow.delete(fd);
    return fs.closeSync(fd);
  },
};
