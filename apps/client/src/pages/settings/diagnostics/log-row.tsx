import type { LogEntry } from "@eta/client-contracts";
import { View } from "nsh";
import { Button, colors, focusRing, Label, row } from "../../../components";
import { canHover } from "../../../components/menu";
import { StatusDot } from "../../../components/status-dot";
import { control, space } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { CopyButton } from "../../../ui";
import { levelName, levelTone, stamp } from "./format";

/** A line of the log, and the same on a phone, where the message has a line of its own. */
export const logRowHeight = 28;
export const phoneLogRowHeight = 56;
/** The part of the host a line came from, and an attribute's name. */
const sourceWidth = 72;
const attributeWidth = 160;

/** One entry: a line that opens in place to all there is to it. */
export function LogRow(props: {
  entry: LogEntry;
  open: boolean;
  phone: boolean;
  onToggle: () => void;
  /** Opens the run it was written about. */
  onRun?: (traceId: string) => void;
}) {
  const c = colors();
  const entry = () => props.entry;
  const time = () => (
    <Label
      variant="small"
      tone="muted"
      mono
      lines={1}
      style={{ fontVariant: ["tabular-nums"], flexShrink: 0 }}
    >
      {stamp(entry().at)}
    </Label>
  );
  const source = () => (
    <Label
      variant="small"
      tone="muted"
      lines={1}
      style={props.phone ? { flex: 1 } : { width: sourceWidth, flexShrink: 0 }}
    >
      {entry().source}
    </Label>
  );
  const message = () => (
    <Label
      variant="small"
      mono
      lines={1}
      style={props.phone ? undefined : { flex: 1, minWidth: 0 }}
    >
      {entry().message}
    </Label>
  );
  return (
    <View
      style={{
        flexShrink: 0,
        borderBottomWidth: 1,
        borderColor: c().border,
        backgroundColor: props.open ? c().surface : undefined,
      }}
    >
      <View
        role="button"
        accessibilityLabel={[
          levelName(entry().level),
          stamp(entry().at),
          entry().source,
          entry().message,
        ].join(", ")}
        accessibilityState={{ expanded: props.open }}
        onPress={props.onToggle}
        hoverStyle={canHover ? { backgroundColor: c().selected } : undefined}
        focusVisibleStyle={focusRing(c(), "inset")}
        style={{
          minHeight: props.phone ? phoneLogRowHeight : logRowHeight,
          justifyContent: "center",
          gap: space[2],
          paddingHorizontal: space[16],
          cursor: "pointer",
        }}
      >
        <View style={{ ...row, gap: space[8], minWidth: 0 }}>
          {time()}
          <StatusDot color={c()[levelTone(entry().level)]} />
          {source()}
          <If when={!props.phone}>{message()}</If>
        </View>
        <If when={props.phone}>{message()}</If>
      </View>
      <If when={props.open}>
        <View
          style={{
            gap: space[8],
            paddingHorizontal: space[16],
            paddingTop: space[4],
            paddingBottom: space[12],
          }}
        >
          <Label variant="small" mono style={{ userSelect: "text" }}>
            {entry().message}
          </Label>
          <If when={entry().detail}>
            <Label
              variant="small"
              tone="mutedInk"
              mono
              style={{ userSelect: "text" }}
            >
              {entry().detail ?? ""}
            </Label>
          </If>
          <If when={Object.keys(entry().attributes).length}>
            <View style={{ gap: space[4] }}>
              <Each
                of={Object.entries(entry().attributes)}
                key={([key]) => key}
              >
                {(pair) => (
                  <View
                    style={
                      props.phone
                        ? undefined
                        : { ...row, alignItems: "flex-start", gap: space[8] }
                    }
                  >
                    <Label
                      variant="small"
                      tone="muted"
                      mono
                      style={
                        props.phone
                          ? undefined
                          : { width: attributeWidth, flexShrink: 0 }
                      }
                    >
                      {pair()[0]}
                    </Label>
                    <Label
                      variant="small"
                      mono
                      style={{
                        ...(props.phone ? {} : { flex: 1, minWidth: 0 }),
                        userSelect: "text",
                      }}
                    >
                      {String(pair()[1])}
                    </Label>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <View style={{ ...row, gap: space[8] }}>
            <If when={props.onRun && entry().traceId}>
              {(traceId) => (
                <Button
                  label={uiText("diagnosticsOpenRun")}
                  size={props.phone ? control.touch : control.sm}
                  onPress={() => props.onRun?.(String(traceId()))}
                />
              )}
            </If>
            <CopyButton
              label={uiText("diagnosticsCopyJson")}
              size={props.phone ? control.touch : control.sm}
              value={() => JSON.stringify(entry(), null, 2)}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
