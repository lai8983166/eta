import type {
  ChannelLanguage,
  ChannelPlatform,
  ChannelResults,
  ChannelView,
} from "@eta/client-contracts";
import type { TargetChoice } from "./model";
import { signal, View } from "nsh";
import {
  ActionItem,
  ActionMenu,
  Button,
  dialogWidth,
  Field,
  Label,
  Modal,
  row,
  SmoothScroll,
} from "../../../components";
import { ToggleSwitch } from "../../../components/toggle-switch";
import { control, space, weight } from "../../../components/tokens";
import { formatLocale, uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { Callout, FormField } from "../../../ui";
import { senderName } from "../../chat/social-face";
import { WarningLine } from "../section";
import {
  addArgs,
  addProblem,
  addReady,
  addSenders,
  canEnable,
  channelProblem,
  choiceOf,
  DEFAULT_WEIXIN_BASE_URL,
  editProblem,
  groupOptions,
  groupPrefix,
  languageLabel,
  platformLabel,
  platforms,
  platformText,
  startLanguage,
  updateArgs,
  withSender,
} from "./model";
import { WeixinConnect } from "./weixin-connect";

/** The form scrolls inside the dialog when the window is shorter than it. */
const bodyMaxHeight = 480;

type Kind = TargetChoice["kind"];

const languages: ChannelLanguage[] = ["zh", "en"];

/**
 * Adding a channel (no `channel`) or editing one. Editing never offers a new group, and a token
 * left empty is a token left as it is: the host never says what it holds.
 */
export function ChannelForm(props: {
  channel?: ChannelView;
  phone: boolean;
  onClose: () => void;
}) {
  const host = useHost();
  const channel = props.channel;
  const live = () =>
    host
      .list<ChannelView>("channels")
      .find((item) => item.id === channel?.id) ?? channel;
  const name = signal(channel?.name ?? "");
  const platform = signal<ChannelPlatform>(channel?.platform ?? "telegram");
  const token = signal("");
  const baseUrl = signal(channel?.baseUrl ?? "");
  const senders = signal<string[]>([...(channel?.allowedSenders ?? [])]);
  const names = signal<Record<string, string>>({ ...channel?.senderNames });
  const draft = signal("");
  const senderProblem = signal<Parameters<typeof uiText>[0] | undefined>(
    undefined,
  );
  const target = signal<TargetChoice>(
    channel ? choiceOf(channel.target) : { kind: "captain" },
  );
  const language = signal<ChannelLanguage>(
    channel?.language ?? startLanguage(formatLocale()),
  );
  const mirror = signal(channel?.mirror ?? false);
  const wantsEnabled = signal(false);
  const busy = signal(false);
  const problem = signal("");

  const groups = () => groupOptions(host.conversations(), channel?.target);
  const enabled = () => wantsEnabled() && canEnable(senders());
  const reauth = () => live()?.status === "needs_reauth";
  const kinds = (): Kind[] =>
    channel ? ["group", "captain"] : ["new", "group", "captain"];
  const kindLabel = {
    new: "channelTargetNew",
    group: "channelTargetGroup",
    captain: "channelTargetCaptainOption",
  } as const satisfies Record<Kind, Parameters<typeof uiText>[0]>;

  /** Another platform's token and ids mean nothing here: the form starts over. */
  function pickPlatform(next: ChannelPlatform) {
    if (next === platform()) return;
    platform.set(next);
    token.set("");
    baseUrl.set("");
    senders.set([]);
    names.set({});
    draft.set("");
    senderProblem.set(undefined);
  }

  function pick(kind: Kind) {
    const now = target();
    if (kind === now.kind) return;
    target.set(kind === "group" ? { kind, id: "" } : { kind });
  }
  const groupId = () => {
    const now = target();
    return now.kind === "group" ? now.id : "";
  };

  /** What is typed in the sender field is part of the list: adding it is not another click. */
  function commitDraft(): string[] | undefined {
    if (draft().trim() === "") return senders();
    const next = addSenders(senders(), draft(), platform());
    senderProblem.set(next.problem);
    if (next.problem) return undefined;
    senders.set(next.senders);
    draft.set("");
    return next.senders;
  }
  function addDraft() {
    commitDraft();
  }

  const edit = () => ({
    platform: platform(),
    baseUrl: baseUrl(),
    name: name(),
    token: token(),
    senders: senders(),
    senderNames: names(),
    target: target(),
    language: language(),
    mirror: mirror(),
  });
  const blocked = () => {
    const found = channel
      ? editProblem(live()!, edit())
      : addProblem({ ...edit(), enabled: enabled() });
    return found ? uiText(found) : undefined;
  };
  const ready = () =>
    name().trim() !== "" &&
    (channel
      ? editProblem(live()!, edit()) === undefined
      : addReady({ ...edit(), enabled: enabled() }));

  async function save() {
    if (busy() || !ready()) return;
    const list = commitDraft();
    if (!list) return;
    busy.set(true);
    problem.set("");
    try {
      if (channel) {
        const args = updateArgs(live()!, { ...edit(), senders: list });
        if (args)
          await host.call<ChannelResults["update"]>("channels", "update", args);
      } else {
        await host.call<ChannelResults["add"]>(
          "channels",
          "add",
          addArgs({
            ...edit(),
            senders: list,
            enabled: enabled() && canEnable(list),
          }),
        );
      }
      props.onClose();
    } catch (failure) {
      problem.set(channelProblem(failure));
    } finally {
      busy.set(false);
    }
  }

  const fieldStyle = () =>
    props.phone
      ? { height: control.touch, paddingHorizontal: space[12] }
      : undefined;

  return (
    <Modal
      title={
        channel
          ? uiText("channelEditTitle", { name: channel.name })
          : uiText("channelAddTitle")
      }
      phone={props.phone}
      sheet={props.phone}
      width={props.phone ? undefined : dialogWidth.md}
      modalFocus
      overPhoneNavigation
      dismissible={!busy()}
      onClose={props.onClose}
    >
      <SmoothScroll
        style={props.phone ? undefined : { maxHeight: bodyMaxHeight }}
      >
        <View style={{ padding: space[16], gap: space[16] }}>
          <View style={{ gap: space[4] }}>
            <Label variant="small" weight={weight.strong}>
              {uiText("channelPlatform")}
            </Label>
            <If
              when={!channel}
              else={<Label>{uiText(platformLabel[platform()])}</Label>}
            >
              <ActionMenu
                label={uiText("channelPlatform")}
                value={uiText(platformLabel[platform()])}
                triggerStyle={{
                  height: props.phone ? control.touch : control.md,
                }}
              >
                <Each of={platforms} key={(item) => item}>
                  {(item) => (
                    <ActionItem
                      label={uiText(platformLabel[item()])}
                      checked={platform() === item()}
                      onSelect={() => pickPlatform(item())}
                    />
                  )}
                </Each>
              </ActionMenu>
            </If>
          </View>
          <If when={platform() === "weixin"}>
            <WeixinConnect
              phone={props.phone}
              onConnected={(found) => {
                token.set(found.token);
                baseUrl.set(found.baseUrl);
                senders.set(withSender(senders(), found.userId));
                senderProblem.set(undefined);
              }}
            />
          </If>
          <FormField label={uiText("channelName")}>
            <Field
              label={uiText("channelName")}
              placeholder={uiText(platformText.namePlaceholder[platform()])}
              value={name()}
              compact
              autoFocus={!channel}
              style={fieldStyle()}
              onChange={name.set}
              onSubmit={() => void save()}
            />
          </FormField>
          <FormField
            label={uiText("channelToken")}
            hint={
              channel?.tokenSet
                ? uiText("channelTokenSaved")
                : uiText(platformText.tokenHint[platform()])
            }
          >
            <If when={reauth()}>
              <WarningLine
                text={uiText("channelTokenReauth", {
                  platform: groupPrefix[platform()],
                })}
              />
            </If>
            <Field
              label={uiText("channelToken")}
              value={token()}
              masked
              compact
              autoFocus={reauth()}
              style={fieldStyle()}
              onChange={token.set}
              onSubmit={() => void save()}
            />
          </FormField>
          <If when={platform() === "weixin"}>
            <FormField
              label={uiText("channelBaseUrl")}
              hint={uiText("channelBaseUrlHint")}
            >
              <Field
                label={uiText("channelBaseUrl")}
                placeholder={DEFAULT_WEIXIN_BASE_URL}
                value={baseUrl()}
                compact
                style={fieldStyle()}
                onChange={baseUrl.set}
                onSubmit={() => void save()}
              />
            </FormField>
          </If>
          <FormField
            label={uiText("channelSenders")}
            hint={uiText(platformText.sendersHint[platform()])}
            error={senderProblem() ? uiText(senderProblem()!) : undefined}
          >
            <Each of={senders()} key={(id) => id}>
              {(id) => (
                <View style={{ gap: space[4] }}>
                  <View
                    style={{ ...row, gap: space[8], minHeight: control.md }}
                  >
                    <Label
                      variant="small"
                      lines={1}
                      style={{ flex: 1, minWidth: 0 }}
                    >
                      {id()}
                    </Label>
                    <Button
                      label={uiText("channelSenderRemove", { id: id() })}
                      icon="close"
                      iconOnly
                      tone="ghost"
                      onPress={() =>
                        senders.set(senders().filter((item) => item !== id()))
                      }
                    />
                  </View>
                  <Field
                    label={uiText("channelSenderName", { id: id() })}
                    placeholder={
                      channel
                        ? senderName(
                            host,
                            channel.id,
                            platform(),
                            id(),
                            undefined,
                          )
                        : id()
                    }
                    value={names()[id()] ?? ""}
                    compact
                    style={fieldStyle()}
                    onChange={(value) =>
                      names.set({ ...names(), [id()]: value })
                    }
                    onSubmit={() => void save()}
                  />
                </View>
              )}
            </Each>
            <Label variant="small" tone="muted">
              {uiText("channelSenderNameHint")}
            </Label>
            <View style={{ ...row, gap: space[8] }}>
              <Field
                label={uiText("channelSenders")}
                placeholder={uiText(platformText.senderPlaceholder[platform()])}
                value={draft()}
                compact
                style={{ flex: 1, minWidth: 0, ...fieldStyle() }}
                onChange={(value) => {
                  draft.set(value);
                  senderProblem.set(undefined);
                }}
                onSubmit={addDraft}
              />
              <Button
                label={uiText("channelSenderAdd")}
                icon="plus"
                size={props.phone ? control.touch : control.md}
                disabled={draft().trim() === ""}
                onPress={addDraft}
              />
            </View>
          </FormField>
          <View style={{ gap: space[4] }}>
            <View style={{ ...row, gap: space[16] }}>
              <Label style={{ flex: 1, minWidth: 0 }}>
                {uiText("channelMirror")}
              </Label>
              <ToggleSwitch
                label={uiText("channelMirror")}
                checked={mirror()}
                onChange={mirror.set}
              />
            </View>
            <Label variant="small" tone="muted">
              {uiText("channelMirrorHint")}
            </Label>
          </View>
          <View style={{ gap: space[4] }}>
            <Label variant="small" weight={weight.strong}>
              {uiText("channelTarget")}
            </Label>
            <ActionMenu
              label={uiText("channelTarget")}
              value={uiText(kindLabel[target().kind])}
              triggerStyle={{
                height: props.phone ? control.touch : control.md,
              }}
            >
              <Each of={kinds()} key={(kind) => kind}>
                {(kind) => (
                  <ActionItem
                    label={uiText(kindLabel[kind()])}
                    checked={target().kind === kind()}
                    onSelect={() => pick(kind())}
                  />
                )}
              </Each>
            </ActionMenu>
            <If when={target().kind === "new"}>
              <Label variant="small" tone="muted">
                {uiText("channelTargetNewHint", {
                  platform: groupPrefix[platform()],
                  name: name().trim() || "…",
                })}
              </Label>
            </If>
            <If when={target().kind === "group"}>
              <If
                when={groups().length}
                else={
                  <Label variant="small" tone="muted">
                    {uiText("channelTargetGroupNone")}
                  </Label>
                }
              >
                <ActionMenu
                  label={uiText("channelTargetGroupPick")}
                  value={
                    groups().find((item) => item.id === groupId())?.name ??
                    uiText("channelTargetGroupPick")
                  }
                  triggerStyle={{
                    height: props.phone ? control.touch : control.md,
                  }}
                >
                  <Each of={groups()} key={(item) => item.id}>
                    {(item) => (
                      <ActionItem
                        label={item().name}
                        checked={groupId() === item().id}
                        onSelect={() =>
                          target.set({ kind: "group", id: item().id })
                        }
                      />
                    )}
                  </Each>
                </ActionMenu>
              </If>
            </If>
            <If when={target().kind === "captain"}>
              <Callout
                tone="warning"
                icon="warning"
                title={uiText("channelCaptainWarningTitle")}
                description={uiText("channelCaptainWarning")}
              />
            </If>
          </View>
          <View style={{ gap: space[4] }}>
            <Label variant="small" weight={weight.strong}>
              {uiText("channelLanguage")}
            </Label>
            <ActionMenu
              label={uiText("channelLanguage")}
              value={uiText(languageLabel[language()])}
              triggerStyle={{
                height: props.phone ? control.touch : control.md,
              }}
            >
              <Each of={languages} key={(item) => item}>
                {(item) => (
                  <ActionItem
                    label={uiText(languageLabel[item()])}
                    checked={language() === item()}
                    onSelect={() => language.set(item())}
                  />
                )}
              </Each>
            </ActionMenu>
            <Label variant="small" tone="muted">
              {uiText("channelLanguageHint")}
            </Label>
          </View>
          <If when={!channel}>
            <View style={{ gap: space[4] }}>
              <View style={{ ...row, gap: space[16] }}>
                <Label style={{ flex: 1, minWidth: 0 }}>
                  {uiText("channelEnableNow")}
                </Label>
                <ToggleSwitch
                  label={uiText("channelEnableNow")}
                  checked={enabled()}
                  disabled={!canEnable(senders())}
                  onChange={wantsEnabled.set}
                />
              </View>
              <If when={!canEnable(senders())}>
                <Label variant="small" tone="muted">
                  {uiText("channelEnableNeedsSenders")}
                </Label>
              </If>
            </View>
          </If>
          <If when={blocked()}>
            {(text) => (
              <Label variant="small" tone="red">
                {text()}
              </Label>
            )}
          </If>
          <If when={problem()}>
            <Label variant="small" tone="red">
              {problem()}
            </Label>
          </If>
          <View style={{ ...row, justifyContent: "flex-end", gap: space[8] }}>
            <Button
              label={uiText("cancel")}
              size={props.phone ? control.touch : control.md}
              disabled={busy()}
              onPress={props.onClose}
            />
            <Button
              label={channel ? uiText("save") : uiText("channelCreate")}
              tone="primary"
              size={props.phone ? control.touch : control.md}
              busy={busy()}
              disabled={!ready()}
              onPress={() => void save()}
            />
          </View>
        </View>
      </SmoothScroll>
    </Modal>
  );
}
