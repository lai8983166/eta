import type { DiagnosticsStatus, ProblemGroup } from "@eta/client-contracts";
import type { ViewStyle } from "nsh";
import type { Layout } from "../../../components";
import { Clipboard, signal, View } from "nsh";
import { ActionItem, ActionMenu, grow, Header } from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import { showToast } from "../../../components/toast";
import { control, icon } from "../../../components/tokens";
import { uiText, useText } from "../../../i18n";
import { follow, useHost } from "../../../services/host";
import { logProblem, problemText } from "../../../services/problem-text";
import { ConfirmDialog, Tabs } from "../../../ui";
import { emptyStyle, SectionHeader } from "../section";
import { ExportPage } from "./export";
import { LogsPage, useLogs } from "./logs";
import { ProblemsPage } from "./problems";
import { RunsPage, RunTimeline, useRuns } from "./runs";
import { ToolsPage } from "./tools";

type Tab = "logs" | "problems" | "runs" | "export" | "tools";

/** A page that keeps what it shows while another is in its place. */
const shownIf = (shown: boolean): ViewStyle => ({
  ...grow,
  flexDirection: "column",
  display: shown ? "flex" : "none",
});

/** Settings › Logs & debugging. */
export function DiagnosticsSettings(props: {
  layout: Layout;
  onBack: () => void;
}) {
  const host = useHost();
  const text = useText();
  const phone = () => props.layout === "phone";
  const supported = () => host.can("diagnostics.logs");
  follow(() => (supported() ? "diagnostics" : undefined));
  return (
    <If
      when={supported()}
      else={
        <>
          <If when={phone()}>
            <Header
              title={text("settings")}
              layout="phone"
              onBack={props.onBack}
              backIconSize={icon.md}
            />
          </If>
          <SectionHeader title={text("diagnostics")} phone={phone()} />
          <ToolsPage phone={phone()} />
          <EmptyState
            size="page"
            width="narrow"
            style={emptyStyle}
            status={host.state().ops.length ? "error" : "loading"}
            loading={uiText("loadingEllipsis")}
            error={{
              art: "terminal",
              tone: "quiet",
              title: uiText("diagnosticsUnsupported"),
              description: uiText("diagnosticsUnsupportedHint"),
            }}
            empty={{ title: uiText("diagnosticsUnsupported") }}
          />
        </>
      }
    >
      <Diagnostics layout={props.layout} onBack={props.onBack} />
    </If>
  );
}

function Diagnostics(props: { layout: Layout; onBack: () => void }) {
  const host = useHost();
  const text = useText();
  const tab = signal<Tab>("logs");
  /** The run whose timeline is open, over whichever list it was opened from. */
  const run = signal<string | undefined>(undefined);
  const clearing = signal(false);
  const clearBusy = signal(false);
  const clearProblem = signal("");
  /** Counts what was cleared here: the host's newest ids stay as they were. */
  const cleared = signal(0);
  const phone = () => props.layout === "phone";
  const tall = () => props.layout !== "desktop";
  const status = () => host.section<DiagnosticsStatus>("diagnostics", "status");
  const logs = useLogs(() => status()?.lastLogId, cleared);
  const runs = useRuns(() => status()?.lastSpanId, cleared);

  async function copyReport() {
    try {
      const report = await host.call<{ text: string }>(
        "diagnostics",
        "report",
        {},
      );
      await Clipboard.writeText(report.text);
      showToast({ title: uiText("diagnosticsReportCopied") });
    } catch (error) {
      logProblem(error);
      showToast({ title: problemText(error), tone: "red" });
    }
  }
  async function clear() {
    if (clearBusy()) return;
    clearBusy.set(true);
    clearProblem.set("");
    try {
      await host.call("diagnostics", "clear", {});
      clearing.set(false);
      logs.showAll();
      cleared.update((count) => count + 1);
    } catch (error) {
      logProblem(error);
      clearProblem.set(problemText(error));
    } finally {
      clearBusy.set(false);
    }
  }
  function narrow(problem: ProblemGroup) {
    logs.narrow(problem);
    tab.set("logs");
  }

  return (
    <View style={grow}>
      {/* The lists stay made under an open run, so closing it finds them as they were. */}
      <View style={shownIf(!run())}>
        <If when={phone()}>
          <Header
            title={text("settings")}
            layout="phone"
            onBack={props.onBack}
            backIconSize={icon.md}
          />
        </If>
        <SectionHeader title={text("diagnostics")} phone={tall()}>
          <ActionMenu
            label={uiText("diagnosticsMenu")}
            triggerStyle={{
              minWidth: tall() ? control.md : control.sm,
              height: tall() ? control.md : control.sm,
              paddingHorizontal: 0,
            }}
          >
            <ActionItem
              label={uiText("diagnosticsCopyReport")}
              onSelect={() => void copyReport()}
            />
            <ActionItem
              label={uiText("diagnosticsClear")}
              tone="red"
              onSelect={() => {
                clearProblem.set("");
                clearing.set(true);
              }}
            />
          </ActionMenu>
        </SectionHeader>
        <Tabs<Tab>
          options={[
            { value: "logs", label: uiText("diagnosticsLogs") },
            { value: "problems", label: uiText("diagnosticsProblems") },
            { value: "runs", label: uiText("diagnosticsRuns") },
            { value: "export", label: uiText("diagnosticsExport") },
            { value: "tools", label: uiText("diagnosticsTools") },
          ]}
          value={tab()}
          stretch={phone()}
          onChange={(next) => tab.set(next)}
        />
        <View style={shownIf(tab() === "logs")}>
          <LogsPage
            logs={logs}
            status={status()}
            phone={phone()}
            onRun={(traceId) => run.set(traceId)}
          />
        </View>
        <If when={tab() === "problems"}>
          <ProblemsPage
            moved={() => status()?.lastLogId}
            cleared={cleared}
            onProblem={narrow}
          />
        </If>
        <View style={shownIf(tab() === "runs")}>
          <RunsPage
            runs={runs}
            phone={phone()}
            onRun={(traceId) => run.set(traceId)}
          />
        </View>
        <If when={tab() === "export"}>
          <ExportPage phone={phone()} status={status()} />
        </If>
        <If when={tab() === "tools"}>
          <ToolsPage phone={phone()} />
        </If>
      </View>
      <If when={run()}>
        {(traceId) => (
          <RunTimeline
            traceId={traceId()}
            moved={() => status()?.lastSpanId}
            phone={phone()}
            tall={tall()}
            onClose={() => run.set(undefined)}
          />
        )}
      </If>
      <If when={clearing()}>
        <ConfirmDialog
          title={uiText("diagnosticsClearTitle")}
          description={uiText("diagnosticsClearBody")}
          confirmLabel={uiText("diagnosticsClearConfirm")}
          tone="danger"
          phone={phone()}
          busy={clearBusy()}
          error={clearProblem() || undefined}
          onConfirm={() => void clear()}
          onClose={() => clearing.set(false)}
        />
      </If>
    </View>
  );
}
