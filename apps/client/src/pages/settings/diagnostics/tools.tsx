import { View } from "nsh";
import { colors, Label, row } from "../../../components";
import { ElementPicking } from "../../../components/element-picker";
import { ToggleSwitch } from "../../../components/toggle-switch";
import { space } from "../../../components/tokens";
import { uiText } from "../../../i18n";

/** What looks at the app itself, on this device and whatever the host. */
export function ToolsPage(props: { phone: boolean }) {
  const c = colors();
  const picker = ElementPicking();
  return (
    <If when={picker}>
      {(setting) => (
        <View
          style={{
            ...row,
            flexShrink: 0,
            minHeight: props.phone ? space[48] : space[40],
            gap: space[16],
            paddingHorizontal: space[16],
            paddingVertical: space[8],
            borderBottomWidth: 1,
            borderColor: c().border,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: space[2] }}>
            <Label>{uiText("elementPicker")}</Label>
            <Label variant="small" tone="muted">
              {uiText("elementPickerHint", { keys: setting().keys })}
            </Label>
          </View>
          <ToggleSwitch
            label={uiText("elementPicker")}
            checked={setting().enabled()}
            onChange={setting().set}
          />
        </View>
      )}
    </If>
  );
}
