import * as fs from "node:fs";
import {
  type OutboxNews,
  type OutboxOrder,
  type OutboxTransportFactory,
  outboxWriterCore,
} from "../../src/core/helper/outboxWriter";

/**
 * The outbox's writer as its thread runs it (`outboxWriterCore`, the same
 * source the thread evaluates), on the test's own thread and one step at a
 * time: `write` runs one file's waiting writes on the real file system, and
 * `hear` hands the main thread the writer's next word, so a test chooses
 * where each lands among the main thread's own steps. With `holdArrivals`
 * the orders wait as messages the thread has not taken yet, and `arrive`
 * hands it the next ones, since the thread can write between two orders the
 * main thread sent together.
 */
export function steppedOutbox(io: typeof fs = fs, options: { holdArrivals?: true } = {}) {
  const news: OutboxNews[] = [];
  const sent: OutboxOrder[] = [];
  let heard: ((news: OutboxNews) => void) | undefined;
  const core = outboxWriterCore(
    io,
    (word) => news.push(word),
    () => 0,
    0,
  );
  const hearAll = () => {
    for (let word = news.shift(); word; word = news.shift()) heard?.(word);
  };
  const arrive = (count = sent.length) => {
    for (const order of sent.splice(0, count)) core.receive(order);
  };
  const factory: OutboxTransportFactory = (listener) => {
    heard = listener;
    return {
      send: (order) => {
        sent.push(order);
        if (!options.holdArrivals) arrive();
      },
      // As the thread's close: every waiting write tried once, every word heard.
      close: async () => {
        arrive();
        core.drain();
        hearAll();
      },
    };
  };
  return {
    factory,
    /** Orders sent that the writer has not taken yet. */
    unarrived: () => sent.length,
    arrive,
    /** Whether a file has writes waiting. */
    waiting: () => core.wait() >= 0,
    write: () => core.next(),
    /** Words the writer said that the main thread has not heard yet. */
    unheard: () => news.length,
    hear: () => {
      const word = news.shift();
      if (word) heard?.(word);
    },
    hearAll,
  };
}

/**
 * The outbox's writer run as its thread runs it, one file's writes per turn
 * of the loop and each word heard on a later turn, but on the test's own
 * thread and file system `io`. The thread loads its own `node:fs`, which no
 * `vi.mock` reaches, so a file that stands in for the disk's syncs gives the
 * computer's outbox this writer to reach them too.
 */
export function outboxOnThisThread(io: typeof fs = fs): OutboxTransportFactory {
  return (listener) => {
    const news: OutboxNews[] = [];
    let hearing: NodeJS.Immediate | undefined;
    let turn: NodeJS.Immediate | undefined;
    let retry: NodeJS.Timeout | undefined;
    const hearAll = () => {
      hearing = undefined;
      for (let word = news.shift(); word; word = news.shift()) listener(word);
    };
    const core = outboxWriterCore(io, (word) => {
      news.push(word);
      hearing ??= setImmediate(hearAll);
    });
    const schedule = () => {
      turn ??= setImmediate(work);
    };
    function work() {
      turn = undefined;
      if (core.next()) return schedule();
      const wait = core.wait();
      if (wait >= 0 && !retry)
        retry = setTimeout(() => {
          retry = undefined;
          schedule();
        }, wait);
    }
    return {
      send: (order) => {
        core.receive(order);
        schedule();
      },
      // As the thread's close: every waiting write tried once, every word heard.
      close: async () => {
        clearImmediate(turn);
        clearTimeout(retry);
        turn = retry = undefined;
        core.drain();
        clearImmediate(hearing);
        hearAll();
      },
    };
  };
}
