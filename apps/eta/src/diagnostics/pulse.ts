/**
 * The host's pulse: that it is alive, and whether it gets to run.
 *
 * A host that is killed says nothing, and a quiet one may have written its last entry hours before.
 * So it notes every half minute that it lives and what it uses: one row written over, no entry. The
 * next start reads it. And a timer that comes late says that nothing else in the process ran either,
 * which is what a client sees as a lost connection.
 */
import type { DiagnosticsStore, LogInput } from "./store";
import process from "node:process";

const ALIVE_MS = 30_000;
const TICK_MS = 500;
/** Late by this much with the processor busy: something in the host held the event loop. */
const BLOCKED_MS = 2000;
/** Late by this much with it idle: the host was not run (or waited on a disk or a lock). */
const IDLE_MS = 10_000;
/**
 * How much of the time has to be the process's own for it to be busy. Little: a crowded computer
 * shares its processors out. While the computer sleeps it is none.
 */
const BUSY = 0.2;

/** What a tick that came `lateMs` late says, having used `cpuMs` of processor time meanwhile. */
export function stallOf(lateMs: number, cpuMs: number): LogInput | undefined {
  const seconds = (lateMs / 1000).toFixed(1);
  const attributes = {
    lateMs: Math.round(lateMs),
    cpuMs: Math.round(cpuMs),
  };
  if (cpuMs >= lateMs * BUSY)
    return lateMs < BLOCKED_MS
      ? undefined
      : {
          level: "warn",
          source: "host",
          message: `the event loop was blocked for ${seconds} s`,
          attributes,
        };
  return lateMs < IDLE_MS
    ? undefined
    : {
        level: "info",
        source: "host",
        message: `the host did not run for ${seconds} s (the computer may have slept)`,
        attributes,
      };
}

/** Until the returned function is called. Keeps no process alive. */
export function startPulse(store: DiagnosticsStore): () => void {
  const alive = (): void => store.alive(process.memoryUsage.rss());
  alive();
  const beat = setInterval(alive, ALIVE_MS);
  let last = performance.now();
  let used = process.cpuUsage();
  const tick = setInterval(() => {
    const now = performance.now();
    const { user, system } = process.cpuUsage(used);
    used = process.cpuUsage();
    const stall = stallOf(now - last - TICK_MS, (user + system) / 1000);
    last = now;
    if (stall !== undefined) store.log(stall);
  }, TICK_MS);
  beat.unref();
  tick.unref();
  return () => {
    clearInterval(beat);
    clearInterval(tick);
  };
}
