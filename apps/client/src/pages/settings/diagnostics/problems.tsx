import type { ProblemGroup } from "@eta/client-contracts";
import { View } from "nsh";
import {
  colors,
  focusRing,
  grow,
  Label,
  row,
  SmoothScroll,
  textFaces,
} from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import { ListSkeleton } from "../../../components/loading-skeleton";
import { canHover } from "../../../components/menu";
import { StatusDot } from "../../../components/status-dot";
import { space } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { problemText } from "../../../services/problem-text";
import { emptyStyle } from "../section";
import { createReading } from "./feed";
import { levelName, levelTone, stamp } from "./format";

/** Warnings and errors, those that say the same thing as one. */
export function ProblemsPage(props: {
  moved: () => number | undefined;
  cleared: () => number;
  onProblem: (problem: ProblemGroup) => void;
}) {
  const host = useHost();
  const reading = createReading({
    key: () => String(props.cleared()),
    moved: () => props.moved(),
    read: () => host.call<ProblemGroup[]>("diagnostics", "problems", {}),
  });
  const problems = () => reading.value() ?? [];
  return (
    <If
      when={problems().length}
      else={
        <EmptyState
          size="page"
          width="narrow"
          style={emptyStyle}
          status={reading.status()}
          loading={
            <ListSkeleton label={uiText("diagnosticsLoadingProblems")} />
          }
          error={{
            title: uiText("diagnosticsProblemsDidNotLoad"),
            description: problemText(reading.problem()),
            retry: reading.retry,
            retrying: reading.retrying(),
          }}
          empty={{ art: "done", title: uiText("diagnosticsNoProblems") }}
        />
      }
    >
      <SmoothScroll style={grow} scrollbar={false}>
        <Each of={problems()} key={(problem) => problem.fingerprint}>
          {(problem) => (
            <ProblemRow
              problem={problem()}
              onPress={() => props.onProblem(problem())}
            />
          )}
        </Each>
      </SmoothScroll>
    </If>
  );
}

function ProblemRow(props: { problem: ProblemGroup; onPress: () => void }) {
  const c = colors();
  const type = textFaces();
  const count = () =>
    props.problem.count === 1
      ? uiText("diagnosticsOnce")
      : uiText("diagnosticsTimes", { count: props.problem.count });
  const meta = () =>
    [
      props.problem.source,
      uiText("diagnosticsLastSeen", { at: stamp(props.problem.lastAt) }),
      ...(props.problem.count > 1
        ? [uiText("diagnosticsFirstSeen", { at: stamp(props.problem.firstAt) })]
        : []),
    ].join(" · ");
  return (
    <View
      role="button"
      accessibilityLabel={[
        levelName(props.problem.level),
        props.problem.message,
        count(),
        meta(),
      ].join(", ")}
      onPress={props.onPress}
      hoverStyle={canHover ? { backgroundColor: c().selected } : undefined}
      focusVisibleStyle={focusRing(c(), "inset")}
      style={{
        ...row,
        alignItems: "flex-start",
        flexShrink: 0,
        gap: space[8],
        paddingHorizontal: space[16],
        paddingVertical: space[8],
        borderBottomWidth: 1,
        borderColor: c().border,
        cursor: "pointer",
      }}
    >
      <View style={{ height: type("small").line, justifyContent: "center" }}>
        <StatusDot color={c()[levelTone(props.problem.level)]} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: space[2] }}>
        <Label variant="small" mono lines={2}>
          {props.problem.message}
        </Label>
        <Label variant="small" tone="muted">
          {meta()}
        </Label>
      </View>
      <Label
        variant="small"
        tone="mutedInk"
        style={{ fontVariant: ["tabular-nums"], flexShrink: 0 }}
      >
        {count()}
      </Label>
    </View>
  );
}
