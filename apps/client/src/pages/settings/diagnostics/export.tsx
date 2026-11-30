import type {
  DiagnosticsSettings,
  DiagnosticsStatus,
  ExportSettings,
  ExportTest,
} from "@eta/client-contracts";
import type { JSX } from "nsh";
import { signal, View } from "nsh";
import {
  Button,
  colors,
  Field,
  grow,
  Label,
  row,
  SmoothScroll,
} from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import { ListSkeleton } from "../../../components/loading-skeleton";
import { ToggleSwitch } from "../../../components/toggle-switch";
import { control, space } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { useLoadState } from "../../../services/load-status";
import { logProblem, problemText } from "../../../services/problem-text";
import { FormField } from "../../../ui";
import { emptyStyle, SectionHeader } from "../section";
import { leavesOrigin, settingProblem, stamp } from "./format";

const statusNameWidth = 160;

const testText = (result: ExportTest) =>
  result.ok ? uiText("diagnosticsTestOk") : result.error;

/** Where the log and the runs' timings are sent. Each change is saved by itself. */
export function ExportPage(props: {
  phone: boolean;
  status: DiagnosticsStatus | undefined;
}) {
  const host = useHost();
  const settings = () =>
    host.section<DiagnosticsSettings>("diagnostics", "settings");
  const load = useLoadState({
    targets: () => ["diagnostics"],
    ready: () => settings() !== undefined,
  });
  return (
    <If
      when={settings()}
      else={
        <EmptyState
          size="page"
          width="narrow"
          style={emptyStyle}
          status={load.shown()}
          loading={<ListSkeleton label={uiText("diagnosticsLoadingExport")} />}
          error={{
            title: uiText("diagnosticsExportDidNotLoad"),
            description: load.why(),
            retry: load.retry,
            retrying: load.retrying(),
          }}
          empty={{ title: uiText("diagnosticsExportDidNotLoad") }}
        />
      }
    >
      {(current) => (
        <ExportForm
          settings={current()}
          status={props.status}
          phone={props.phone}
        />
      )}
    </If>
  );
}

function ExportForm(props: {
  settings: DiagnosticsSettings;
  status: DiagnosticsStatus | undefined;
  phone: boolean;
}) {
  const host = useHost();
  const c = colors();
  /** What is typed over the saved address; undefined while it shows the saved one. */
  const draft = signal<string | undefined>(undefined);
  const addressProblem = signal("");
  const switchProblem = signal("");
  const name = signal("");
  const value = signal("");
  const headerProblem = signal("");
  const saving = signal(false);
  const testing = signal(false);
  const answer = signal<ExportTest | undefined>(undefined);
  const saved = () => props.settings.export;
  const headers = () => props.settings.headers;
  const address = () => draft() ?? saved().endpoint;
  const typed = () => address().trim();
  const dirty = () => typed() !== saved().endpoint;
  const addressed = () => saved().endpoint !== "";
  /** The address shown is the one the host uses: what is done now is done to it. */
  const settledAddress = () => addressed() && !dirty();
  const dropsHeaders = () =>
    headers().length > 0 && dirty() && leavesOrigin(saved().endpoint, typed());
  const size = () => (props.phone ? control.touch : control.md);
  const fieldStyle = () => ({ height: size() });

  /** Runs a change; what it was refused for goes to `problem`. */
  async function change(
    problem: { set: (text: string) => void },
    work: () => Promise<unknown>,
  ): Promise<boolean> {
    if (saving()) return false;
    saving.set(true);
    problem.set("");
    answer.set(undefined);
    try {
      await work();
      return true;
    } catch (error) {
      logProblem(error);
      problem.set(settingProblem(error) ?? problemText(error));
      return false;
    } finally {
      saving.set(false);
    }
  }
  const setExport = (next: Partial<ExportSettings>) =>
    host.call<ExportSettings>("diagnostics", "setExport", next);
  async function saveAddress() {
    if (!dirty()) {
      draft.set(undefined);
      addressProblem.set("");
      return true;
    }
    const endpoint = typed();
    const ok = await change(addressProblem, () =>
      // Nowhere to send to is not sending.
      setExport(endpoint === "" ? { endpoint, enabled: false } : { endpoint }),
    );
    if (ok) draft.set(undefined);
    return ok;
  }
  async function addHeader() {
    const header = { name: name().trim(), value: value() };
    if (!settledAddress() || !header.name || !header.value.trim()) return;
    const ok = await change(headerProblem, () =>
      host.call("diagnostics", "setHeader", header),
    );
    if (!ok) return;
    name.set("");
    value.set("");
  }
  async function test() {
    if (testing()) return;
    testing.set(true);
    answer.set(undefined);
    try {
      answer.set(await host.call<ExportTest>("diagnostics", "testExport", {}));
    } catch (error) {
      logProblem(error);
      answer.set({
        ok: false,
        error: settingProblem(error) ?? problemText(error),
      });
    } finally {
      testing.set(false);
    }
  }

  const block = (children: JSX.Element) => (
    <View
      style={{
        gap: space[8],
        paddingHorizontal: space[16],
        paddingVertical: space[12],
        borderBottomWidth: 1,
        borderColor: c().border,
      }}
    >
      {children}
    </View>
  );
  const toggle = (
    label: string,
    key: "enabled" | "logs" | "traces",
    hint?: () => string | undefined,
  ) => (
    <View
      style={{
        ...row,
        minHeight: props.phone ? space[48] : space[40],
        gap: space[16],
        paddingHorizontal: space[16],
        paddingVertical: space[8],
        borderBottomWidth: 1,
        borderColor: c().border,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: space[2] }}>
        <Label>{label}</Label>
        <If when={hint?.()}>
          <Label variant="small" tone="muted">
            {hint?.()}
          </Label>
        </If>
      </View>
      <ToggleSwitch
        label={label}
        checked={saved()[key]}
        disabled={saving() || (key === "enabled" && !addressed())}
        onChange={(checked) =>
          void change(switchProblem, () => setExport({ [key]: checked }))
        }
      />
    </View>
  );
  const fact = (label: string, text: string, tone?: "red") => (
    <View style={{ ...row, alignItems: "flex-start", gap: space[16] }}>
      <Label
        variant="small"
        tone="muted"
        style={{ width: statusNameWidth, flexShrink: 0 }}
      >
        {label}
      </Label>
      <Label
        variant="small"
        tone={tone}
        style={{ flex: 1, minWidth: 0, userSelect: "text" }}
      >
        {text}
      </Label>
    </View>
  );

  return (
    <SmoothScroll style={grow} scrollbar={false}>
      {block(
        <>
          <Label variant="small" tone="muted">
            {uiText("diagnosticsExportWhat")}
          </Label>
          <FormField
            label={uiText("diagnosticsEndpoint")}
            hint={uiText("diagnosticsEndpointHint")}
            error={addressProblem() || undefined}
          >
            <View style={{ ...row, gap: space[8] }}>
              <Field
                label={uiText("diagnosticsEndpoint")}
                placeholder="http://localhost:4318"
                value={address()}
                compact
                invalid={!!addressProblem()}
                style={{ flex: 1, minWidth: 0, ...fieldStyle() }}
                onChange={(next) => {
                  draft.set(next);
                  addressProblem.set("");
                }}
                onSubmit={() => void saveAddress()}
              />
              <Button
                label={uiText("save")}
                size={size()}
                disabled={!dirty()}
                busy={saving()}
                onPress={() => void saveAddress()}
              />
            </View>
          </FormField>
          <If when={dropsHeaders()}>
            <Label variant="small" tone="warningInk">
              {uiText("diagnosticsEndpointDropsHeaders")}
            </Label>
          </If>
        </>,
      )}
      {toggle(uiText("diagnosticsEnabled"), "enabled", () =>
        addressed() ? undefined : uiText("diagnosticsEnabledHint"),
      )}
      {toggle(uiText("diagnosticsLogs"), "logs")}
      {toggle(uiText("diagnosticsRuns"), "traces")}
      <If when={switchProblem()}>
        {block(
          <Label variant="small" tone="red">
            {switchProblem()}
          </Label>,
        )}
      </If>
      <SectionHeader title={uiText("diagnosticsStatus")} phone={props.phone}>
        <Button
          label={uiText("diagnosticsTest")}
          size={props.phone ? control.md : control.sm}
          disabled={!settledAddress()}
          busy={testing()}
          onPress={() => void test()}
        />
      </SectionHeader>
      <View
        style={{
          gap: space[8],
          paddingHorizontal: space[16],
          paddingVertical: space[12],
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <If when={answer()}>
          {(result) => (
            <View accessibilityLiveRegion="polite">
              <Label
                variant="small"
                tone={result().ok ? "green" : "red"}
                style={{ userSelect: "text" }}
              >
                {testText(result())}
              </Label>
            </View>
          )}
        </If>
        <If when={props.status?.export}>
          {(sent) => (
            <>
              {fact(
                uiText("diagnosticsSentAt"),
                sent().sentAt === null
                  ? uiText("diagnosticsNeverSent")
                  : stamp(sent().sentAt!),
              )}
              {fact(uiText("diagnosticsPending"), String(sent().pending))}
              <If when={sent().error}>
                {(error) =>
                  fact(uiText("diagnosticsExportError"), error(), "red")
                }
              </If>
            </>
          )}
        </If>
      </View>
      <SectionHeader
        title={uiText("diagnosticsHeaders")}
        description={uiText("diagnosticsHeadersHint")}
        phone={props.phone}
      />
      <Each of={headers()} key={(header) => header}>
        {(header) => (
          <View
            style={{
              ...row,
              minHeight: space[40],
              gap: space[8],
              paddingHorizontal: space[16],
              borderBottomWidth: 1,
              borderColor: c().border,
            }}
          >
            <Label variant="small" mono lines={1} style={{ flex: 1 }}>
              {header()}
            </Label>
            <Button
              label={uiText("diagnosticsHeaderRemove", { name: header() })}
              icon="close"
              iconOnly
              tone="ghost"
              size={props.phone ? control.touch : control.sm}
              disabled={saving()}
              onPress={() =>
                void change(headerProblem, () =>
                  host.call("diagnostics", "setHeader", {
                    name: header(),
                    value: null,
                  }),
                )
              }
            />
          </View>
        )}
      </Each>
      {block(
        <>
          <View
            style={props.phone ? { gap: space[8] } : { ...row, gap: space[8] }}
          >
            <Field
              label={uiText("diagnosticsHeaderNameField")}
              placeholder={uiText("diagnosticsHeaderNameField")}
              value={name()}
              compact
              readonly={!settledAddress()}
              accessibilityState={{ disabled: !settledAddress() }}
              style={{
                ...(props.phone ? {} : { flex: 1, minWidth: 0 }),
                ...fieldStyle(),
              }}
              onChange={(next) => {
                name.set(next);
                headerProblem.set("");
              }}
            />
            <Field
              label={uiText("diagnosticsHeaderValueField")}
              placeholder={uiText("diagnosticsHeaderValueField")}
              value={value()}
              masked
              compact
              readonly={!settledAddress()}
              accessibilityState={{ disabled: !settledAddress() }}
              style={{
                ...(props.phone ? {} : { flex: 1, minWidth: 0 }),
                ...fieldStyle(),
              }}
              onChange={(next) => {
                value.set(next);
                headerProblem.set("");
              }}
              onSubmit={() => void addHeader()}
            />
            <Button
              label={uiText("diagnosticsHeaderAdd")}
              icon="plus"
              size={size()}
              disabled={
                !settledAddress() ||
                !name().trim() ||
                !value().trim() ||
                saving()
              }
              onPress={() => void addHeader()}
            />
          </View>
          <If when={headerProblem()}>
            <Label variant="small" tone="red">
              {headerProblem()}
            </Label>
          </If>
        </>,
      )}
    </SmoothScroll>
  );
}
