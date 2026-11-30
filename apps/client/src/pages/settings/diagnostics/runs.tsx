import type {
  LogEntry,
  RunPage,
  RunTrace,
  SpanView,
  TraceDetail,
} from "@eta/client-contracts";
import type { ViewStyle } from "nsh";
import type { Reading } from "./feed";
import { signal, View } from "nsh";
import { colors, grow, Label, row } from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import {
  DetailSkeleton,
  ListSkeleton,
} from "../../../components/loading-skeleton";
import { space } from "../../../components/tokens";
import { formatLocale, uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { problemText } from "../../../services/problem-text";
import { emptyStyle, EntityRow, PaneBack, SectionHeader } from "../section";
import { createFeed, createReading } from "./feed";
import { FeedList, MoreButton } from "./feed-list";
import { duration, runTitle, spanName, stamp } from "./format";
import { LogRow } from "./log-row";

const PAGE = 50;
const runRowHeight = 52;
const spanRowHeight = 40;
const spanNameWidth = 200;
const spanDurationWidth = 64;
const barHeight = 8;
/** The least a part of a run is drawn, however short it was. */
const barMinWidth = 2;

const counted = (
  count: number,
  one: Parameters<typeof uiText>[0],
  many: Parameters<typeof uiText>[0],
) => (count === 1 ? uiText(one) : uiText(many, { count }));

export function useRuns(
  moved: () => number | undefined,
  cleared: () => number,
) {
  const host = useHost();
  return createFeed<RunTrace>({
    key: () => String(cleared()),
    moved,
    read: async (before) => {
      const page = await host.call<RunPage>("diagnostics", "runs", {
        limit: PAGE,
        ...(before === undefined ? {} : { before }),
      });
      return { items: page.runs, more: page.more };
    },
  });
}

/** What became of a run that did not simply finish. */
function useOutcome() {
  const c = colors();
  return (status: RunTrace["status"]) =>
    status === "failed"
      ? { label: uiText("diagnosticsRunFailed"), color: c().red }
      : status === "aborted"
        ? { label: uiText("diagnosticsRunAborted"), color: c().muted }
        : undefined;
}

export function RunsPage(props: {
  runs: ReturnType<typeof useRuns>;
  phone: boolean;
  onRun: (traceId: string) => void;
}) {
  const host = useHost();
  const outcome = useOutcome();
  const runs = props.runs;
  const meta = (run: RunTrace) =>
    [
      stamp(run.startedAt),
      duration(run.endedAt - run.startedAt),
      counted(run.modelCalls, "diagnosticsModelCall", "diagnosticsModelCalls"),
      counted(run.toolCalls, "diagnosticsToolCall", "diagnosticsToolCalls"),
      ...(run.toolErrors
        ? [
            counted(
              run.toolErrors,
              "diagnosticsToolError",
              "diagnosticsToolErrors",
            ),
          ]
        : []),
    ].join(" · ");
  const title = (run: RunTrace) =>
    runTitle(host.agent(run.agentId)?.name, run.sessionId);
  return (
    <If
      when={runs.items().length}
      else={
        <EmptyState
          size="page"
          width="narrow"
          style={emptyStyle}
          status={runs.status()}
          loading={<ListSkeleton label={uiText("diagnosticsLoadingRuns")} />}
          error={{
            title: uiText("diagnosticsRunsDidNotLoad"),
            description: problemText(runs.problem()),
            retry: runs.retry,
            retrying: runs.retrying(),
          }}
          empty={{ art: "agents", title: uiText("diagnosticsNoRuns") }}
        />
      }
    >
      <FeedList
        items={runs.items()}
        id={(run) => String(run.id)}
        rowHeight={runRowHeight}
        row={(run) => (
          <EntityRow
            title={title(run())}
            meta={meta(run())}
            status={outcome(run().status)}
            stacked={props.phone}
            caret
            accessibilityLabel={[
              title(run()),
              outcome(run().status)?.label,
              meta(run()),
            ]
              .filter(Boolean)
              .join(", ")}
            onPress={() => props.onRun(run().traceId)}
          />
        )}
        footer={() => (
          <MoreButton
            more={runs.more()}
            busy={runs.loadingMore()}
            problem={runs.problem()}
            phone={props.phone}
            onPress={() => void runs.loadMore()}
          />
        )}
      />
    </If>
  );
}

type TimelineItem =
  | { kind: "span"; span: SpanView }
  | { kind: "logs"; count: number }
  | { kind: "log"; entry: LogEntry };

const spanOf = (item: TimelineItem) =>
  item.kind === "span" ? item.span : undefined;
const entryOf = (item: TimelineItem) =>
  item.kind === "log" ? item.entry : undefined;

const rootOf = (trace: TraceDetail | undefined) =>
  trace?.spans.find((span) => span.kind === "run");

const itemId = (item: TimelineItem) =>
  item.kind === "span"
    ? `span:${item.span.spanId}`
    : item.kind === "log"
      ? `log:${item.entry.id}`
      : "logs";

/** One run: what it did, when and for how long, and what was logged about it. */
export function RunTimeline(props: {
  traceId: string;
  moved: () => number | undefined;
  phone: boolean;
  tall: boolean;
  onClose: () => void;
}) {
  const host = useHost();
  const outcome = useOutcome();
  const open = signal<ReadonlySet<number>>(new Set());
  const reading: Reading<TraceDetail> = createReading({
    key: () => props.traceId,
    // A run opened from the log before it ended: its parts come as they end.
    moved: () => (rootOf(reading.value()) ? undefined : props.moved()),
    read: () =>
      host.call<TraceDetail>("diagnostics", "trace", {
        traceId: props.traceId,
      }),
  });
  const spans = () => reading.value()?.spans ?? [];
  const entries = () => reading.value()?.logs ?? [];
  const root = () => rootOf(reading.value());
  const attribute = (key: string) => {
    const value = root()?.attributes[key];
    return typeof value === "string" ? value : undefined;
  };
  const title = () =>
    root()
      ? runTitle(
          host.agent(attribute("gen_ai.agent.id"))?.name,
          attribute("gen_ai.conversation.id") ?? props.traceId,
        )
      : uiText("diagnosticsRun");
  const description = () => {
    const run = root();
    if (!run) return undefined;
    const status =
      attribute("eta.run.status") === "aborted"
        ? "aborted"
        : run.ok
          ? "completed"
          : "failed";
    return [
      outcome(status)?.label,
      stamp(run.startedAt),
      duration(run.endedAt - run.startedAt),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const frame = () => {
    const all = spans();
    const start = all.reduce(
      (least, span) => Math.min(least, span.startedAt),
      Number.POSITIVE_INFINITY,
    );
    const end = all.reduce(
      (most, span) => Math.max(most, span.endedAt),
      Number.NEGATIVE_INFINITY,
    );
    return { start, length: Math.max(1, end - start) };
  };
  const items = (): TimelineItem[] => [
    ...spans().map((span) => ({ kind: "span" as const, span })),
    ...(entries().length
      ? [{ kind: "logs" as const, count: entries().length }]
      : []),
    ...entries().map((entry) => ({ kind: "log" as const, entry })),
  ];
  const toggle = (id: number) =>
    open.update((all) => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const noTimeline = () => (
    <EmptyState
      size="card"
      style={{ paddingHorizontal: space[16] }}
      status="empty"
      loading={null}
      error={null}
      empty={{
        title: uiText("diagnosticsNoTimeline"),
        description: uiText("diagnosticsNoTimelineHint"),
      }}
    />
  );
  return (
    <View style={grow}>
      <SectionHeader
        title={title()}
        description={description()}
        leading={<PaneBack onPress={props.onClose} />}
        phone={props.tall}
      />
      <If
        when={items().length}
        else={
          <EmptyState
            size="page"
            width="narrow"
            style={emptyStyle}
            status={reading.status()}
            loading={<DetailSkeleton label={uiText("diagnosticsLoadingRun")} />}
            error={{
              title: uiText("diagnosticsRunDidNotLoad"),
              description: problemText(reading.problem()),
              retry: reading.retry,
              retrying: reading.retrying(),
            }}
            empty={{
              art: "agents",
              title: uiText("diagnosticsNoTimeline"),
              description: uiText("diagnosticsNoTimelineHint"),
            }}
          />
        }
      >
        <FeedList
          items={items()}
          id={itemId}
          rowHeight={spanRowHeight}
          hold
          header={() => <If when={!spans().length}>{noTimeline()}</If>}
          row={(item) => (
            <>
              <If when={spanOf(item())}>
                {(span) => (
                  <SpanRow span={span()} frame={frame()} phone={props.phone} />
                )}
              </If>
              <If when={item().kind === "logs"}>
                <SectionHeader
                  title={uiText("diagnosticsLogs")}
                  count={entries().length}
                  phone={props.tall}
                />
              </If>
              <If when={entryOf(item())}>
                {(entry) => (
                  <LogRow
                    entry={entry()}
                    open={open().has(entry().id)}
                    phone={props.phone}
                    onToggle={() => toggle(entry().id)}
                  />
                )}
              </If>
            </>
          )}
        />
      </If>
    </View>
  );
}

/** A part of a run: where in it, for how long, and what the model read and wrote. */
function SpanRow(props: {
  span: SpanView;
  frame: { start: number; length: number };
  phone: boolean;
}) {
  const c = colors();
  const span = () => props.span;
  const took = () => duration(span().endedAt - span().startedAt);
  const percent = (at: number) =>
    Math.min(
      100,
      Math.max(0, (100 * (at - props.frame.start)) / props.frame.length),
    );
  const bar = (): ViewStyle => {
    const left = percent(span().startedAt);
    const right = percent(span().endedAt);
    return {
      position: "absolute",
      top: 0,
      left: `${left}%`,
      width: `${Math.max(0, right - left)}%`,
      minWidth: barMinWidth,
      height: barHeight,
      backgroundColor: !span().ok
        ? c().red
        : span().kind === "run"
          ? c().strong
          : c().blue,
    };
  };
  const tokens = () => {
    const input = span().attributes["gen_ai.usage.input_tokens"];
    const output = span().attributes["gen_ai.usage.output_tokens"];
    return typeof input === "number" && typeof output === "number"
      ? uiText("diagnosticsTokens", {
          input: input.toLocaleString(formatLocale()),
          output: output.toLocaleString(formatLocale()),
        })
      : "";
  };
  /** What kind of failure it was, where the host could tell. */
  const failure = () => {
    const kind = span().attributes["error.type"];
    if (kind === "unknown_tool") return uiText("diagnosticsUnknownTool");
    if (kind === "exit")
      return uiText("diagnosticsExit", {
        code: span().attributes["process.exit.code"],
      });
    return kind === undefined || kind === "tool_error" ? "" : String(kind);
  };
  const name = () => (
    <View
      style={
        props.phone
          ? { flex: 1, minWidth: 0 }
          : { width: spanNameWidth, flexShrink: 0 }
      }
    >
      <Label variant="small" tone={span().ok ? "ink" : "red"} lines={1}>
        {spanName(span())}
      </Label>
      <If when={tokens() || failure()}>
        <Label variant="caption" tone="muted" lines={1}>
          {[failure(), tokens()].filter(Boolean).join(" · ")}
        </Label>
      </If>
    </View>
  );
  const time = () => (
    <Label
      variant="small"
      tone={span().ok ? "muted" : "red"}
      lines={1}
      style={{
        width: spanDurationWidth,
        flexShrink: 0,
        textAlign: "right",
        fontVariant: ["tabular-nums"],
      }}
    >
      {took()}
    </Label>
  );
  // The bars' room ends short of the edge, so one at the very end is still drawn inside it.
  const track = (style: ViewStyle) => (
    <View
      style={{
        ...style,
        height: barHeight,
        paddingRight: barMinWidth,
        overflow: "hidden",
      }}
    >
      <View style={{ position: "relative", height: barHeight }}>
        <View style={bar()} />
      </View>
    </View>
  );
  return (
    <View
      accessibilityLabel={[
        spanName(span()),
        took(),
        span().ok ? "" : uiText("diagnosticsSpanFailed"),
        failure(),
        tokens(),
      ]
        .filter(Boolean)
        .join(", ")}
      style={{
        minHeight: spanRowHeight,
        justifyContent: "center",
        gap: space[4],
        paddingHorizontal: space[16],
        paddingVertical: space[4],
        borderBottomWidth: 1,
        borderColor: c().border,
      }}
    >
      <View style={{ ...row, gap: space[12] }}>
        {name()}
        <If when={!props.phone}>{track({ flex: 1, minWidth: 0 })}</If>
        {time()}
      </View>
      <If when={props.phone}>{track({ alignSelf: "stretch" })}</If>
    </View>
  );
}
