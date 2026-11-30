import type {
  AttachmentView,
  ChannelMessageMark,
  ChannelView,
  MessageView,
} from "@eta/client-contracts";
import { View } from "nsh";
import { colors, Label, row } from "../../components";
import { chatText, shownFiles } from "../../components/eta-editor";
import { avatar, border, space, weight } from "../../components/tokens";
import { useHost } from "../../services/host";
import { replyBlockGap } from "./message";
import { accountName, senderName, SocialFace } from "./social-face";

/**
 * What a channel wrote: a row the host authored (`author` is "system"; its `kind` is "message" as
 * written today, "system" is read the same) whose `data.channel` only the host sets. Other rows the
 * host authors have no `data.channel`, which is what tells them apart.
 */
export function channelMarkOf(
  message: MessageView,
): ChannelMessageMark | undefined {
  if (message.author !== "system") return undefined;
  const mark = message.data.channel as Partial<ChannelMessageMark> | undefined;
  return typeof mark?.channelId === "string" &&
    typeof mark.platform === "string" &&
    typeof mark.senderId === "string" &&
    typeof mark.senderName === "string"
    ? (mark as ChannelMessageMark)
    : undefined;
}

/**
 * The host writes the text as a quoted header line (platform, channel, sender, a note that it is
 * external), an empty line, then the sender's words. The header is the host's, the body is not:
 * they are drawn apart. A text without that header gets a header from `data.channel`. The sender's id
 * is not drawn: the header's closing ` (id …)`, or the id that stands as the name when the platform
 * gave nothing else, is cut from its end, and only there, so the body is left as written.
 */
function partsOf(text: string, mark: ChannelMessageMark) {
  const end = text.indexOf("\n\n");
  if (text.startsWith("> ") && end !== -1)
    return {
      source: withoutId(text.slice(2, end), mark),
      body: text.slice(end + 2),
    };
  return {
    source:
      mark.senderName === mark.senderId
        ? mark.platform
        : `${mark.platform} · ${mark.senderName}`,
    body: text,
  };
}

function withoutId(source: string, mark: ChannelMessageMark): string {
  for (const tail of [` (id ${mark.senderId})`, ` · from ${mark.senderId}`])
    if (source.endsWith(tail)) return source.slice(0, -tail.length);
  return source;
}

/**
 * A message from a chat platform, in the conversation it was written into, laid out as an agent's
 * reply is: the sender's picture (their platform's logo when there is none) and name, then the
 * source line, muted and strong, behind a rule so it does not read as a system notice, then the
 * sender's words as they were written, line breaks kept, and their files. Only the source line
 * has the rule and its indent. The name is the one the social-accounts list shows: the user's own name
 * for the sender, else the platform's, else the one in the message, else the platform and "account".
 * The id is not shown, and a name that is the id (what WeChat gives) is not taken as a name.
 */
export function ChannelMessage(props: {
  item: MessageView;
  mark: ChannelMessageMark;
  phone: boolean;
  /** Set where a phone's width is not what the layout is (a tablet's): the sides are not padded either. */
  compact?: boolean;
}) {
  const c = colors();
  const host = useHost();
  const parts = () => partsOf(props.item.text, props.mark);
  const name = () => {
    const { channelId, platform, senderId } = props.mark;
    const written = props.mark.senderName;
    return senderName(
      host,
      channelId,
      platform,
      senderId,
      written === "" || written === senderId ? undefined : written,
      host.list<ChannelView>("channels").find((item) => item.id === channelId)
        ?.senderNames[senderId],
      accountName(platform),
    );
  };
  /** The pictures and files the sender sent with the text, kept in `data.attachments`. */
  const files = () =>
    Array.isArray(props.item.data.attachments)
      ? (props.item.data.attachments as AttachmentView[])
      : [];
  return (
    <View
      testID="channel-message"
      style={{
        alignSelf: "stretch",
        paddingVertical: space[8],
        // As an agent's reply: none on a phone, nor where the layout is compact.
        paddingHorizontal: props.phone || props.compact ? 0 : space[16],
      }}
    >
      <View
        testID="channel-message-content"
        selectable
        style={{ gap: replyBlockGap }}
      >
        <View
          testID="channel-message-sender"
          style={{
            ...row,
            gap: props.phone ? space[4] : space[8],
            // The name sits 10 from the first block on wider screens, as an agent's does.
            marginBottom: props.phone ? 0 : 10 - replyBlockGap,
          }}
        >
          <SocialFace
            channelId={props.mark.channelId}
            platform={props.mark.platform}
            senderId={props.mark.senderId}
            size={avatar.sm}
          />
          <Label variant="small" weight={weight.strong}>
            {name()}
          </Label>
        </View>
        <View
          testID="channel-message-marker"
          style={{
            paddingLeft: space[12],
            borderLeftWidth: border.thick,
            borderLeftColor: c().border,
          }}
        >
          <Label
            variant="caption"
            tone="muted"
            weight={weight.strong}
            style={{ flexShrink: 1, minWidth: 0 }}
          >
            {parts().source}
          </Label>
        </View>
        <If when={parts().body !== ""}>
          <Label>{parts().body}</Label>
        </If>
        <If when={files().length > 0}>
          <chatText.View
            text={{ text: "", files: files() }}
            plugins={[shownFiles()]}
            label={parts().source}
          />
        </If>
      </View>
    </View>
  );
}
