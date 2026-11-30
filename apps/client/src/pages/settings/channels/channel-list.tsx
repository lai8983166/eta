import type { ChannelView } from "@eta/client-contracts";
import { signal, View } from "nsh";
import {
  ActionItem,
  ActionMenu,
  Button,
  colors,
  grow,
  Label,
  row,
  SmoothScroll,
} from "../../../components";
import { EmptyState } from "../../../components/empty-state";
import { ListSkeleton } from "../../../components/loading-skeleton";
import { StatusDot } from "../../../components/status-dot";
import { ToggleSwitch } from "../../../components/toggle-switch";
import { control, space, weight } from "../../../components/tokens";
import { formatLocale, uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { useLoadState } from "../../../services/load-status";
import { ConfirmDialog } from "../../../ui";
import { emptyStyle, LetterBox, WarningLine } from "../section";
import { ChannelForm } from "./channel-form";
import {
  canEnable,
  channelProblem,
  formatTime,
  hintFor,
  mentionsPrivateNetwork,
  platformLabel,
  statusLabel,
  statusTone,
} from "./model";

/**
 * Settings › Chat channels: the channels the host lists (`channels.list`), each with its switch
 * and menu. A switch, an edit and a delete are the host's calls (`channels.setEnabled`,
 * `update`, `remove`); the list changes when the host says it did.
 */
export function ChannelSettings(props: {
  phone: boolean;
  /** The add dialog is open: the section header's button, or the empty state's, opens it. */
  adding: boolean;
  onAdd: () => void;
  onAddClose: () => void;
  /** Jump to Settings › Network, where a private address is allowed. */
  onNetwork: () => void;
}) {
  const host = useHost();
  const c = colors();
  const list = () => host.list<ChannelView>("channels");
  const load = useLoadState({
    targets: () => ["channels"],
    op: "channels.add",
  });
  const editing = signal<string | undefined>(undefined);
  const deleting = signal<string | undefined>(undefined);
  const switching = signal<string | undefined>(undefined);
  const rowProblem = signal<{ id: string; text: string } | undefined>(
    undefined,
  );
  const deleteBusy = signal(false);
  const deleteProblem = signal("");
  const find = (id: string | undefined) =>
    list().find((item) => item.id === id);

  async function toggle(item: ChannelView, enabled: boolean) {
    if (switching()) return;
    switching.set(item.id);
    rowProblem.set(undefined);
    try {
      await host.call("channels", "setEnabled", {
        channelId: item.id,
        enabled,
      });
    } catch (failure) {
      rowProblem.set({ id: item.id, text: channelProblem(failure) });
    } finally {
      switching.set(undefined);
    }
  }
  async function remove(item: ChannelView) {
    if (deleteBusy()) return;
    deleteBusy.set(true);
    deleteProblem.set("");
    try {
      await host.call("channels", "remove", { channelId: item.id });
      deleting.set(undefined);
    } catch (failure) {
      deleteProblem.set(channelProblem(failure));
    } finally {
      deleteBusy.set(false);
    }
  }

  const time = (at: number) => formatTime(at, formatLocale());
  const meta = (item: ChannelView) =>
    [
      uiText(platformLabel[item.platform]),
      uiText("channelRowTarget", {
        target:
          item.target.kind === "group"
            ? item.target.name
            : uiText("channelTargetCaptain"),
      }),
      item.allowedSenders.length
        ? uiText("channelRowSenders", { count: item.allowedSenders.length })
        : uiText("channelRowNoSenders"),
      item.lastMessageAt
        ? uiText("channelLastMessage", { time: time(item.lastMessageAt) })
        : uiText("channelNoMessage"),
    ].join(" · ");

  return (
    <>
      <If
        when={list().length}
        else={
          <EmptyState
            size="page"
            width="narrow"
            style={emptyStyle}
            status={load.shown()}
            loading={<ListSkeleton label={uiText("channelsLoading")} />}
            error={{
              title: uiText("channelsDidNotLoad"),
              description: load.why(),
              retry: load.retry,
              retrying: load.retrying(),
            }}
            empty={{
              art: "plug",
              title: uiText("channelsEmptyTitle"),
              description: uiText("channelsEmptyHint"),
              actions: host.can("channels.add")
                ? [
                    {
                      label: uiText("channelsAdd"),
                      icon: "plus",
                      onPress: props.onAdd,
                    },
                  ]
                : undefined,
            }}
          />
        }
      >
        <SmoothScroll style={grow} scrollbar={false}>
          <Each of={list()} key={(item) => item.id}>
            {(item) => (
              <View
                style={{
                  ...row,
                  alignItems: "flex-start",
                  gap: space[8],
                  paddingHorizontal: space[16],
                  paddingVertical: space[8],
                  borderBottomWidth: 1,
                  borderColor: c().border,
                }}
              >
                <LetterBox name={item().name} />
                <View style={{ flex: 1, minWidth: 0, gap: space[2] }}>
                  <Label weight={weight.regular} lines={1}>
                    {item().name}
                  </Label>
                  <View style={{ ...row, gap: space[4], flexWrap: "wrap" }}>
                    <StatusDot color={c()[statusTone(item().status)]} />
                    <Label variant="small" tone="mutedInk">
                      {uiText(statusLabel[item().status])}
                    </Label>
                    <If when={item().retryAt}>
                      {(at) => (
                        <Label variant="small" tone="muted">
                          {`· ${uiText("channelRetryAt", { time: time(at()) })}`}
                        </Label>
                      )}
                    </If>
                  </View>
                  <Label variant="small" tone="muted">
                    {meta(item())}
                  </Label>
                  <If when={item().droppedCount > 0}>
                    <Label variant="small" tone="muted">
                      {uiText("channelDropped", { count: item().droppedCount })}
                    </Label>
                  </If>
                  <If when={hintFor(item().status)}>
                    {(hint) => <WarningLine outline text={uiText(hint())} />}
                  </If>
                  <If when={item().lastError}>
                    {(error) => (
                      <>
                        <Label variant="small" tone="red">
                          {uiText("channelLastError", { error: error() })}
                        </Label>
                        <If when={mentionsPrivateNetwork(error())}>
                          <View
                            style={{ ...row, justifyContent: "flex-start" }}
                          >
                            <Button
                              label={uiText("channelPrivateNetworkLink")}
                              tone="ghost"
                              size={control.sm}
                              onPress={props.onNetwork}
                            />
                          </View>
                        </If>
                      </>
                    )}
                  </If>
                  <If when={rowProblem()?.id === item().id}>
                    <Label variant="small" tone="red">
                      {rowProblem()?.text}
                    </Label>
                  </If>
                </View>
                <ToggleSwitch
                  label={uiText("channelSwitch", { name: item().name })}
                  checked={item().enabled}
                  disabled={
                    !host.can("channels.setEnabled") ||
                    switching() !== undefined ||
                    (!item().enabled && !canEnable(item().allowedSenders))
                  }
                  onChange={(enabled) => void toggle(item(), enabled)}
                />
                <ActionMenu
                  label={item().name}
                  triggerStyle={{
                    minWidth: space[24],
                    width: space[24],
                    height: space[24],
                    paddingHorizontal: 0,
                  }}
                >
                  <If when={host.can("channels.update")}>
                    <ActionItem
                      label={uiText("channelMenuEdit")}
                      onSelect={() => editing.set(item().id)}
                    />
                  </If>
                  <If when={host.can("channels.remove")}>
                    <ActionItem
                      label={uiText("channelMenuDelete")}
                      onSelect={() => {
                        deleteProblem.set("");
                        deleting.set(item().id);
                      }}
                    />
                  </If>
                </ActionMenu>
              </View>
            )}
          </Each>
        </SmoothScroll>
      </If>
      <If when={props.adding}>
        <ChannelForm phone={props.phone} onClose={props.onAddClose} />
      </If>
      <If when={find(editing())}>
        {(item) => (
          <ChannelForm
            channel={item()}
            phone={props.phone}
            onClose={() => editing.set(undefined)}
          />
        )}
      </If>
      <If when={find(deleting())}>
        {(item) => (
          <ConfirmDialog
            title={uiText("channelDeleteTitle", { name: item().name })}
            description={uiText("channelDeleteBody")}
            confirmLabel={uiText("channelDeleteConfirm")}
            tone="danger"
            phone={props.phone}
            busy={deleteBusy()}
            error={deleteProblem() || undefined}
            modalFocus
            onConfirm={() => void remove(item())}
            onClose={() => deleting.set(undefined)}
          />
        )}
      </If>
    </>
  );
}
