/**
 * What the host says on its console, kept in the log as well.
 *
 * Every part of the host (and the libraries in it) reports through the console, so this is the one
 * place to listen. The console still gets everything, unchanged.
 */
import type { LogLevel } from "@eta/client-contracts";
import type { DiagnosticsStore, LogInput } from "./store";
import process from "node:process";
import { format } from "node:util";
import { errorDetail } from "./errors";

const METHODS = [
  "debug",
  "info",
  "warn",
  "error",
] as const satisfies readonly LogLevel[];

/** `[cpa] …` and `[eta] web: …` name where they come from. */
function parseLine(line: string): { source: string; message: string } {
  const tagged = /^\[([\w.-]{1,32})\]\s+/.exec(line);
  const rest = tagged === null ? line : line.slice(tagged[0].length);
  const tag = tagged?.[1];
  if (tag !== undefined && tag !== "eta") return { source: tag, message: rest };
  const named = /^([a-z][a-z-]{1,23}): (?=\S)/.exec(rest);
  return named === null
    ? { source: "host", message: rest }
    : { source: named[1]!, message: rest.slice(named[0].length) };
}

function entryOf(level: LogLevel, args: readonly unknown[]): LogInput {
  const { source, message } = parseLine(
    format(...args.map((arg) => (arg instanceof Error ? arg.message : arg))),
  );
  return {
    level,
    source,
    message,
    detail: errorDetail(args.find((arg) => arg instanceof Error)),
  };
}

/**
 * Listen until the returned function is called. An uncaught error or a rejection nobody handles is
 * kept on its way to ending the process, which it still does.
 */
export function captureConsole(
  store: DiagnosticsStore,
  target: Pick<Console, (typeof METHODS)[number]> = globalThis.console,
): () => void {
  const offs = METHODS.map((name) => {
    const own = target[name];
    target[name] = (...args: unknown[]) => {
      own.apply(target, args);
      store.log(entryOf(name, args));
    };
    return () => {
      target[name] = own;
    };
  });
  const crashed = (error: unknown, origin: string): void => {
    const known = error instanceof Error ? error : undefined;
    store.log({
      level: "error",
      source: "host",
      message: `uncaught: ${known?.message ?? String(error)}`,
      detail: errorDetail(error),
      attributes: { origin },
    });
  };
  // Bun ends the process on a rejection nobody handles without telling the monitor. Having a
  // listener would keep it going, so this one takes itself away and rejects again: the process ends
  // as it would have, with everything Bun prints. Another listener's decision is left to it.
  const rejected = (reason: unknown): void => {
    crashed(reason, "unhandledRejection");
    process.off("unhandledRejection", rejected);
    if (process.listenerCount("unhandledRejection") === 0)
      void Promise.reject(reason);
    else process.on("unhandledRejection", rejected);
  };
  process.on("uncaughtExceptionMonitor", crashed);
  process.on("unhandledRejection", rejected);
  return () => {
    for (const off of offs) off();
    process.off("uncaughtExceptionMonitor", crashed);
    process.off("unhandledRejection", rejected);
  };
}
