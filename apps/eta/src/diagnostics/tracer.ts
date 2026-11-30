/**
 * How long a run's parts took: the run, each model call, each tool call, each compaction.
 *
 * Read off the session's own events, which a session on eta's loop and one on an external runtime
 * both send. Names, times, counts and outcomes only: never what was said, what a tool was given or
 * what it answered. Attribute names are OpenTelemetry's for generative AI where it has one.
 */
import type { DiagnosticAttributes, SpanKind } from "@eta/client-contracts";
import type { SessionMeta } from "@eta/server";
import type { SessionHooks } from "../session-hooks";
import type { DiagnosticsStore } from "./store";
import { randomBytes } from "node:crypto";
import { kernelOn } from "@eta/core";

interface OpenSpan {
  spanId: string;
  kind: SpanKind;
  name: string;
  startedAt: number;
  attributes: DiagnosticAttributes;
}

interface OpenRun {
  traceId: string;
  root: OpenSpan;
  /** The spans going on inside it, by what ends them. */
  inside: Map<string, OpenSpan>;
  /** The kind of failure it ended on. */
  failure?: string;
}

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");

const spanOf = (
  kind: SpanKind,
  name: string,
  startedAt: number,
  attributes: DiagnosticAttributes = {},
): OpenSpan => ({ spanId: hex(8), kind, name, startedAt, attributes });

/** The kind of failure a tool's answer is, and the status a command ended with; not its words. */
function toolFailure(result: unknown): DiagnosticAttributes {
  const { content, details } = (result ?? {}) as {
    content?: unknown;
    details?: { exitCode?: unknown } | null;
  };
  if (typeof content === "string" && content.startsWith("unknown tool:"))
    return { "error.type": "unknown_tool" };
  const status = details?.exitCode;
  return typeof status === "number"
    ? { "error.type": "exit", "process.exit.code": status }
    : { "error.type": "tool_error" };
}

/** The model writes the name of the tool it calls, and may write anything. */
const toolOf = (name: string): string =>
  /^[\w.:/-]{1,128}$/.test(name) ? name : "unknown";

const runAttributes = (meta: SessionMeta): DiagnosticAttributes => ({
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.conversation.id": meta.id,
  ...(meta.agentId === undefined ? {} : { "gen_ai.agent.id": meta.agentId }),
  ...(meta.runtime === undefined ? {} : { "eta.runtime": meta.runtime }),
});

/** The session hook that times every run of the sessions this host holds. */
export function runTracer(
  store: DiagnosticsStore,
  now: () => number = Date.now,
): SessionHooks {
  return {
    sessionAttach: ({ meta, session }) => {
      const on = kernelOn(session.kernel.ctx);
      const runs = new Map<string, OpenRun>();
      /** Whose run it is, on an entry about one. */
      const about: DiagnosticAttributes = {
        session: meta.id,
        ...(meta.agentId === undefined ? {} : { agent: meta.agentId }),
      };

      const start = (runId: string, key: string, span: OpenSpan): void => {
        runs.get(runId)?.inside.set(key, span);
      };
      const end = (
        runId: string,
        key: string,
        ok: boolean,
        attributes: DiagnosticAttributes = {},
      ): void => {
        const run = runs.get(runId);
        const span = run?.inside.get(key);
        if (run === undefined || span === undefined) return;
        run.inside.delete(key);
        store.span({
          ...span,
          traceId: run.traceId,
          parentId: run.root.spanId,
          endedAt: now(),
          ok,
          attributes: { ...span.attributes, ...attributes },
        });
      };

      on("turn:run-start", ({ runId, startedAt }) => {
        const traceId = hex(16);
        runs.set(runId, {
          traceId,
          root: spanOf("run", "invoke_agent", startedAt, runAttributes(meta)),
          inside: new Map(),
        });
        store.runStarted({ traceId, startedAt, attributes: about });
      });
      // From the request, not `message:start`: that is when an answer begins, and a refused
      // request never has one.
      const ask = (runId: string, turnId: string): void =>
        start(
          runId,
          `model:${turnId}`,
          spanOf("model", "chat", now(), { "gen_ai.operation.name": "chat" }),
        );
      on("turn:start", ({ runId, turnId }) => ask(runId, turnId));
      // Each attempt is a span of its own; the wait between two is neither's.
      on("retry:scheduled", ({ runId, step }) =>
        end(runId, `model:${step}`, false),
      );
      on("retry:start", ({ runId, step }) => ask(runId, step));
      on("generation:interrupted", ({ runId, turnId }) => {
        end(runId, `model:${turnId}`, false);
        ask(runId, turnId);
      });
      on("turn:end", ({ runId, turnId, message, usage }) => {
        const key = `model:${turnId}`;
        const span = runs.get(runId)?.inside.get(key);
        if (span !== undefined) span.name = `chat ${message.model}`;
        const ok =
          message.stopReason !== "error" && message.stopReason !== "aborted";
        end(runId, key, ok, {
          "gen_ai.provider.name": message.provider,
          "gen_ai.request.model": message.model,
          "gen_ai.usage.input_tokens": usage.input,
          "gen_ai.usage.output_tokens": usage.output,
          "gen_ai.usage.cache_read.input_tokens": usage.cacheRead,
          "gen_ai.usage.cache_creation.input_tokens": usage.cacheWrite,
          "eta.stop_reason": message.stopReason,
          ...(ok ? {} : { "error.type": message.stopReason }),
        });
      });
      on("tool:start", ({ runId, toolCallId, toolName }) =>
        start(
          runId,
          `tool:${toolCallId}`,
          spanOf("tool", `execute_tool ${toolOf(toolName)}`, now(), {
            "gen_ai.operation.name": "execute_tool",
            "gen_ai.tool.name": toolOf(toolName),
            "gen_ai.tool.call.id": toolCallId,
          }),
        ),
      );
      on("tool:end", ({ runId, toolCallId, isError, result }) =>
        end(
          runId,
          `tool:${toolCallId}`,
          !isError,
          isError ? toolFailure(result) : {},
        ),
      );
      on("compaction:start", ({ runId, reason, startedAt }) =>
        start(
          runId,
          "compaction",
          spanOf("compaction", "compaction", startedAt, {
            "eta.compaction.reason": reason,
          }),
        ),
      );
      on("compaction:end", ({ runId, status }) =>
        end(runId, "compaction", status !== "failed", {
          "eta.compaction.status": status,
        }),
      );
      on("turn:run-failed", ({ runId, error, failure }) => {
        const run = runs.get(runId);
        if (run === undefined) return;
        run.failure = failure?.code ?? "failed";
        store.log({
          level: "error",
          source: "run",
          message: error,
          traceId: run.traceId,
          spanId: run.root.spanId,
          attributes: {
            ...about,
            ...(failure === undefined ? {} : { failure: failure.code }),
          },
        });
      });
      on("turn:run-end", ({ runId, turns, endedAt, status }) => {
        const run = runs.get(runId);
        if (run === undefined) return;
        for (const key of [...run.inside.keys()]) end(runId, key, false);
        runs.delete(runId);
        store.span({
          ...run.root,
          traceId: run.traceId,
          parentId: null,
          endedAt,
          ok: status !== "failed",
          attributes: {
            ...run.root.attributes,
            "eta.run.status": status,
            "eta.run.turns": turns,
            ...(run.failure === undefined ? {} : { "error.type": run.failure }),
          },
        });
      });
      return Promise.resolve();
    },
  };
}
