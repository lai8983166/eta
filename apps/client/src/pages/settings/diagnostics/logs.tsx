import type {
  DiagnosticsStatus,
  LogEntry,
  LogLevel,
  LogPage,
  LogQuery,
} from "@eta/client-contracts";
import { cleanup, signal, View } from "nsh";
import {
  ActionItem,
  ActionMenu,
  colors,
  grow,
  Label,
  row,
} from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import { ListSkeleton } from "../../../components/loading-skeleton";
import { control, space } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { problemText } from "../../../services/problem-text";
import { Chip, SearchField } from "../../../ui";
import { formatFileSize } from "../../chat/files/format";
import { emptyStyle } from "../section";
import { createFeed } from "./feed";
import { FeedList, MoreButton } from "./feed-list";
import { LogRow, logRowHeight, phoneLogRowHeight } from "./log-row";

const SEARCH_MS = 250;
/** The longest search the host takes. */
const MAX_SEARCH = 200;
const PAGE = 100;

const levelMenuWidth = 164;
const chipWidth = 200;

const levels = [
  ["debug", "diagnosticsLevelAll"],
  ["info", "diagnosticsLevelInfoUp"],
  ["warn", "diagnosticsLevelWarnUp"],
  ["error", "diagnosticsLevelErrors"],
] as const satisfies readonly (readonly [
  LogLevel,
  Parameters<typeof uiText>[0],
])[];

/** The log as it is filtered, with what is open in it. */
export function useLogs(
  moved: () => number | undefined,
  cleared: () => number,
) {
  const host = useHost();
  const level = signal<LogLevel>("debug");
  /** What is typed, and what the host was asked for. */
  const typed = signal("");
  const search = signal("");
  const problem = signal<{ fingerprint: string; message: string } | undefined>(
    undefined,
  );
  const open = signal<ReadonlySet<number>>(new Set());
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(timer));
  const filter = (): LogQuery => ({
    ...(level() === "debug" ? {} : { level: level() }),
    ...(search() ? { search: search() } : {}),
    ...(problem() ? { fingerprint: problem()!.fingerprint } : {}),
  });
  const feed = createFeed<LogEntry>({
    key: () => JSON.stringify([filter(), cleared()]),
    moved,
    read: async (before) => {
      const page = await host.call<LogPage>("diagnostics", "logs", {
        ...filter(),
        limit: PAGE,
        ...(before === undefined ? {} : { before }),
      } satisfies LogQuery);
      return { items: page.entries, more: page.more };
    },
  });
  function setSearch(value: string) {
    const next = value.slice(0, MAX_SEARCH);
    typed.set(next);
    clearTimeout(timer);
    timer = setTimeout(
      () => search.set(next.trim()),
      next.trim() === "" ? 0 : SEARCH_MS,
    );
  }
  function showAll() {
    clearTimeout(timer);
    typed.set("");
    search.set("");
    level.set("debug");
    problem.set(undefined);
  }
  return {
    feed,
    level,
    typed,
    problem,
    open,
    setSearch,
    showAll,
    filtered: () => Object.keys(filter()).length > 0,
    /** Only the entries that say the same as this problem. */
    narrow(next: { fingerprint: string; message: string }) {
      showAll();
      problem.set({ fingerprint: next.fingerprint, message: next.message });
    },
    toggle(id: number) {
      open.update((all) => {
        const next = new Set(all);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
  };
}

export function LogsPage(props: {
  logs: ReturnType<typeof useLogs>;
  status: DiagnosticsStatus | undefined;
  phone: boolean;
  onRun: (traceId: string) => void;
}) {
  const c = colors();
  const logs = props.logs;
  const feed = logs.feed;
  const levelText = (level: LogLevel) =>
    uiText(levels.find(([value]) => value === level)![1]);
  const height = () => (props.phone ? control.touch : control.md);
  return (
    <View style={grow}>
      <View
        style={{
          ...row,
          flexWrap: "wrap",
          flexShrink: 0,
          gap: space[8],
          paddingHorizontal: space[16],
          paddingVertical: space[8],
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <If when={logs.problem()}>
          {(problem) => (
            <Chip
              label={problem().message}
              removeLabel={uiText("diagnosticsSameProblem")}
              style={{
                ...(props.phone
                  ? { width: "100%", justifyContent: "space-between" }
                  : { maxWidth: chipWidth }),
              }}
              onRemove={() => logs.problem.set(undefined)}
            />
          )}
        </If>
        <SearchField
          label={uiText("diagnosticsSearch")}
          value={logs.typed()}
          compact
          style={{ flex: 1 }}
          inputStyle={{ height: height() }}
          onChange={logs.setSearch}
        />
        <ActionMenu
          label={uiText("diagnosticsLevel")}
          value={levelText(logs.level())}
          truncateValue
          triggerStyle={{ width: levelMenuWidth, height: height() }}
        >
          <Each of={levels}>
            {(choice) => (
              <ActionItem
                label={uiText(choice()[1])}
                checked={choice()[0] === logs.level()}
                onSelect={() => logs.level.set(choice()[0])}
              />
            )}
          </Each>
        </ActionMenu>
      </View>
      <If
        when={feed.items().length}
        else={
          <EmptyState
            size="page"
            width="narrow"
            style={emptyStyle}
            status={feed.status()}
            announce={logs.filtered()}
            loading={<ListSkeleton label={uiText("diagnosticsLoadingLogs")} />}
            error={{
              title: uiText("diagnosticsLogsDidNotLoad"),
              description: problemText(feed.problem()),
              retry: feed.retry,
              retrying: feed.retrying(),
            }}
            empty={
              logs.filtered()
                ? {
                    art: "search",
                    title: uiText("diagnosticsNoMatch"),
                    actions: [
                      {
                        label: uiText("diagnosticsShowAll"),
                        onPress: logs.showAll,
                      },
                    ],
                  }
                : { art: "terminal", title: uiText("diagnosticsNoLogs") }
            }
          />
        }
      >
        <FeedList
          items={feed.items()}
          id={(entry) => String(entry.id)}
          rowHeight={props.phone ? phoneLogRowHeight : logRowHeight}
          hold={feed.items().some((entry) => logs.open().has(entry.id))}
          row={(entry) => (
            <LogRow
              entry={entry()}
              open={logs.open().has(entry().id)}
              phone={props.phone}
              onToggle={() => logs.toggle(entry().id)}
              onRun={props.onRun}
            />
          )}
          footer={() => (
            <View>
              <MoreButton
                more={feed.more()}
                busy={feed.loadingMore()}
                problem={feed.problem()}
                phone={props.phone}
                onPress={() => void feed.loadMore()}
              />
              <If when={props.status}>
                {(status) => (
                  <Label
                    variant="small"
                    tone="muted"
                    style={{
                      textAlign: "center",
                      paddingHorizontal: space[16],
                      paddingVertical: space[12],
                    }}
                  >
                    {uiText("diagnosticsKept", {
                      size: formatFileSize(status().bytes),
                      days: status().keepDays,
                    })}
                  </Label>
                )}
              </If>
            </View>
          )}
        />
      </If>
    </View>
  );
}
