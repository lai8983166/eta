/**
 * OpenTelemetry's wire format: the host's log entries and spans as OTLP/HTTP requests in JSON.
 *
 * https://opentelemetry.io/docs/specs/otlp/ — ids are hex, 64-bit numbers are strings.
 */
import type { DiagnosticAttributes, LogLevel } from "@eta/client-contracts";
import type { StoredLog, StoredSpan } from "./store";

interface AnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string;
  doubleValue?: number;
}

interface KeyValue {
  key: string;
  value: AnyValue;
}

const SEVERITY = {
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
} as const satisfies Record<LogLevel, number>;

const SPAN_KIND_INTERNAL = 1;
const SPAN_KIND_CLIENT = 3;
const STATUS_OK = 1;
const STATUS_ERROR = 2;

const nanos = (ms: number): string => `${Math.round(ms)}000000`;

function anyValue(value: string | number | boolean): AnyValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  return Number.isInteger(value)
    ? { intValue: String(value) }
    : { doubleValue: value };
}

const keyValues = (attributes: DiagnosticAttributes): KeyValue[] =>
  Object.entries(attributes).map(([key, value]) => ({
    key,
    value: anyValue(value),
  }));

/** What every request says about the host it comes from. */
export interface Resource {
  version: string;
  instanceId: string;
  os: string;
}

const resourceOf = (resource: Resource) => ({
  attributes: keyValues({
    "service.name": "eta-host",
    "service.version": resource.version,
    "service.instance.id": resource.instanceId,
    "os.type": resource.os === "win32" ? "windows" : resource.os,
  }),
});

export function logsRequest(resource: Resource, logs: readonly StoredLog[]) {
  return {
    resourceLogs: [
      {
        resource: resourceOf(resource),
        scopeLogs: [
          {
            scope: { name: "eta" },
            logRecords: logs.map((log) => ({
              timeUnixNano: nanos(log.at),
              observedTimeUnixNano: nanos(log.at),
              severityNumber: SEVERITY[log.level],
              severityText: log.level.toUpperCase(),
              body: {
                stringValue:
                  log.detail === null
                    ? log.message
                    : `${log.message}\n${log.detail}`,
              },
              attributes: keyValues({
                ...log.attributes,
                "eta.source": log.source,
                "eta.fingerprint": log.fingerprint,
              }),
              ...(log.traceId === null ? {} : { traceId: log.traceId }),
              ...(log.spanId === null ? {} : { spanId: log.spanId }),
            })),
          },
        ],
      },
    ],
  };
}

export function tracesRequest(
  resource: Resource,
  spans: readonly StoredSpan[],
) {
  return {
    resourceSpans: [
      {
        resource: resourceOf(resource),
        scopeSpans: [
          {
            scope: { name: "eta" },
            spans: spans.map((span) => ({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(span.parentId === null
                ? {}
                : { parentSpanId: span.parentId }),
              name: span.name,
              kind:
                span.kind === "model" ? SPAN_KIND_CLIENT : SPAN_KIND_INTERNAL,
              startTimeUnixNano: nanos(span.startedAt),
              endTimeUnixNano: nanos(span.endedAt),
              attributes: keyValues(span.attributes),
              status: { code: span.ok ? STATUS_OK : STATUS_ERROR },
            })),
          },
        ],
      },
    ],
  };
}
