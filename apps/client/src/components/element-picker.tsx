import type { ViewRef } from "nsh";
import {
  appInfo,
  cleanup,
  Clipboard,
  context,
  effect,
  keymap,
  Overlay,
  platform,
  signal,
  Storage,
  Text,
  View,
  windowSize,
} from "nsh";
import { useText } from "../i18n";
import { textFaces } from "./theme";
import { layer, space } from "./tokens";

const storageKey = "eta.appearance.element-picker";

/** Copies what the mouse is over. Not the copy key: that one is a text field's while it has the
 * focus, as the message box nearly always does. */
const copyKeys = "mod+shift+e";

interface Target {
  component: string;
  source: string;
  /** The layer it is drawn in; undefined for the app's own window. */
  layer: object | undefined;
  measure: () => ReturnType<ViewRef["measure"]> | undefined;
}

export const ElementPicking = context<
  ReturnType<typeof createElementPicker> | undefined
>(undefined);

/** The native dialog what is inside is drawn in: positions are in it, and only it draws over them. */
export const PickerLayer = context<object | undefined>(undefined);

export function createElementPicker() {
  const enabled = signal(platform.os === "web" && appInfo().development);
  /** What the mouse is over, outermost first. */
  const under = signal<readonly Target[]>([]);
  const hovered = () => under().at(-1);
  const bounds = signal<Awaited<ReturnType<ViewRef["measure"]>>>(null);
  const notice = signal<
    | { text: "pickerCopied" | "pickerCopyFailed"; layer: object | undefined }
    | undefined
  >(undefined);
  let timeout: number | undefined;
  let changed = false;

  void Storage.getItem(storageKey)
    .then((value) => {
      if (!changed && value !== null) enabled.set(value === "true");
    })
    .catch(() => {});

  async function copy(target: Target) {
    try {
      await Clipboard.writeText(
        `<${target.component}>\n${target.source}#${target.component}`,
      );
      notice.set({ text: "pickerCopied", layer: target.layer });
    } catch {
      notice.set({ text: "pickerCopyFailed", layer: target.layer });
    }
    clearTimeout(timeout);
    timeout = setTimeout(() => notice.set(undefined), 1400);
  }

  effect(() => {
    const target = enabled() ? hovered() : undefined;
    bounds.set(null);
    if (!target) return;
    let stale = false;
    void target
      .measure()
      ?.then((value) => {
        if (!stale) bounds.set(value);
      })
      .catch(() => {});
    const unbind = keymap.bind(
      copyKeys,
      () => void copy(target),
      // In a text field too, and from the window a dialog is in.
      { when: "always", scope: "app" },
    );
    return () => {
      stale = true;
      unbind();
    };
  });
  cleanup(() => clearTimeout(timeout));

  return {
    enabled,
    hovered,
    bounds,
    notice,
    copy,
    /** The shortcut as the platform writes it. */
    keys: keymap.label(copyKeys),
    enter(target: Target) {
      if (enabled())
        under.update((all) => [...all.filter((one) => one !== target), target]);
    },
    leave(target: Target) {
      if (under().includes(target))
        under.update((all) => all.filter((one) => one !== target));
    },
    set(value: boolean) {
      changed = true;
      enabled.set(value);
      under.set([]);
      notice.set(undefined);
      void Storage.setItem(storageKey, String(value)).catch(() => {});
    },
  };
}

/**
 * Names the TSX definition so copied source stays valid after formatting. `own` is what the view
 * hears the same events for; spread over them, either would take the other's place.
 */
export function pickerTarget(
  component: string,
  source: string,
  own: {
    /** False when a long press is the view's own. */
    touch?: boolean;
    ref?: ((ref: ViewRef) => void) | undefined;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
  } = {},
) {
  const picker = ElementPicking();
  let view: ViewRef | undefined;
  const target = {
    component,
    source,
    layer: PickerLayer(),
    measure: () => view?.measure(),
  };
  if (picker) cleanup(() => picker.leave(target));
  return {
    ref: (ref: ViewRef) => {
      view = ref;
      own.ref?.(ref);
    },
    onMouseEnter: () => {
      picker?.enter(target);
      own.onMouseEnter?.();
    },
    onMouseLeave: () => {
      picker?.leave(target);
      own.onMouseLeave?.();
    },
    get onLongPress() {
      if (own.touch !== false && picker?.enabled() && windowSize().width < 600)
        return () => void picker.copy(target);
      return undefined;
    },
  };
}

/** The outline, drawn over the window or the dialog the element is in. */
export function ElementPickerOverlay(props: { layer?: object }) {
  const picker = ElementPicking();
  const type = textFaces();
  const text = useText();
  if (!picker) return null;
  const target = () => {
    const over = picker.enabled() ? picker.hovered() : undefined;
    return over?.layer === props.layer ? over : undefined;
  };
  const outline = () => (target() && picker.bounds()) || undefined;
  const notice = () => {
    const said = picker.enabled() ? picker.notice() : undefined;
    return said?.layer === props.layer ? said : undefined;
  };
  return (
    <If when={outline() || notice()}>
      <Overlay
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          // Over an overlay dialog, which is in the same window.
          zIndex: layer.toast,
          pointerEvents: "none",
        }}
      >
        <If when={outline()}>
          {(at) => (
            <>
              <View
                testID="element-picker-outline"
                style={{
                  position: "absolute",
                  pointerEvents: "none",
                  top: at().pagePosition.y,
                  left: at().pagePosition.x,
                  width: at().bounds.size.width,
                  height: at().bounds.size.height,
                  borderWidth: 1,
                  borderColor: "#638eff", // design-value: the element picker is a developer tool, drawn the same over any theme
                }}
              />
              <View
                style={{
                  position: "absolute",
                  pointerEvents: "none",
                  // Over the element, or under its top edge where there is no room over it.
                  top: Math.max(0, at().pagePosition.y - space[20]),
                  left: Math.max(0, at().pagePosition.x),
                  height: space[20],
                  justifyContent: "center",
                  paddingHorizontal: space[4],
                  backgroundColor: "#24417f", // design-value: the element picker's label, a developer tool
                }}
              >
                <Text
                  style={{
                    color: "#ffffff", // design-value: the element picker's label, a developer tool
                    fontSize: type("small").size,
                  }}
                >
                  {`<${target()?.component ?? ""}> ${picker.keys}`}
                </Text>
              </View>
            </>
          )}
        </If>
        <If when={notice()}>
          {(message) => (
            <View
              role="alert"
              style={{
                position: "absolute",
                pointerEvents: "none",
                bottom: 76,
                right: 16,
                padding: space[8],
                backgroundColor: "#24417f", // design-value: the element picker's notice, a developer tool
              }}
            >
              {/* design-value: the element picker's notice, a developer tool */}
              <Text style={{ color: "#ffffff", fontSize: type("small").size }}>
                {text(message().text)}
              </Text>
            </View>
          )}
        </If>
      </Overlay>
    </If>
  );
}
