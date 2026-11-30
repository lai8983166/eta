import type { ChannelView, TimelineSection } from "@eta/client-contracts";
import { View } from "nsh";
import { colors, Label, row } from "../../components";
import { avatar, sizes, space } from "../../components/tokens";
import { uiText } from "../../i18n";
import { useHost } from "../../services/host";
import { channelMarkOf } from "./channel-message";
import { accountName, senderName, SocialFace } from "./social-face";

/** One white-listed account of a channel bound to the conversation. */
interface Account {
  channel: ChannelView;
  senderId: string;
}

/**
 * The accounts of chat platforms that write into this conversation: each sender on the list of each
 * channel bound to it, one row each, whether or not they have written. A group's are the channels
 * bound to that group; Captain's (`captain`) are the channels bound to Captain, and the two do not
 * mix. Nothing when no channel is bound. The list holds ids: a name is the one the user gave in the
 * channel's settings, else the one the platform gives (the host looks it up), else what the sender
 * called themselves in a message already in the conversation (the newest), else the platform's name
 * and "account". The id is not shown: a platform that gives only the id (WeChat) writes it as the
 * name in a message, and that is not taken as a name.
 */
export function SocialAccounts(props: {
  conversationId: string;
  captain?: boolean;
}) {
  const host = useHost();
  const c = colors();
  const accounts = (): Account[] =>
    host
      .list<ChannelView>("channels")
      .filter((channel) =>
        props.captain
          ? channel.target.kind === "captain"
          : channel.target.kind === "group" &&
            channel.target.id === props.conversationId,
      )
      .flatMap((channel) =>
        channel.allowedSenders.map((senderId) => ({ channel, senderId })),
      );
  const names = () => {
    const found = new Map<string, string>();
    const timeline = host.section<TimelineSection>(
      `conversations.${props.conversationId}`,
      "timeline",
    );
    for (const message of timeline?.messages ?? []) {
      const mark = channelMarkOf(message);
      if (
        mark !== undefined &&
        mark.senderName !== "" &&
        mark.senderName !== mark.senderId
      )
        found.set(`${mark.channelId}\n${mark.senderId}`, mark.senderName);
    }
    return found;
  };
  return (
    <If when={accounts().length}>
      <View
        style={{
          ...row,
          height: sizes.sectionHeader,
          paddingHorizontal: space[12],
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <Label variant="small" tone="muted">
          {uiText("socialAccounts")}
        </Label>
      </View>
      <Each
        of={accounts()}
        key={(item) => `${item.channel.id}\n${item.senderId}`}
      >
        {(item) => (
          <View
            testID={`social-account:${item().senderId}`}
            style={{
              ...row,
              paddingVertical: space[8],
              paddingHorizontal: space[12],
              gap: space[8],
              borderBottomWidth: 1,
              borderColor: c().border,
            }}
          >
            <SocialFace
              channelId={item().channel.id}
              platform={item().channel.platform}
              senderId={item().senderId}
              size={avatar.md}
              box={avatar.xl}
            />
            <Label lines={1} style={{ flex: 1, minWidth: 0 }}>
              {senderName(
                host,
                item().channel.id,
                item().channel.platform,
                item().senderId,
                names().get(`${item().channel.id}\n${item().senderId}`),
                item().channel.senderNames[item().senderId],
                accountName(item().channel.platform),
              )}
            </Label>
          </View>
        )}
      </Each>
    </If>
  );
}
