import type { ChannelPlatform, ChannelResults } from "@eta/client-contracts";
import { Image, signal, untracked, View } from "nsh";
import { PlatformLogo } from "../../components/platform-logo";
import { uiText } from "../../i18n";
import { useHost } from "../../services/host";
import { platformLabel } from "../settings/channels/model";

type Profile = ChannelResults["senderAvatar"];
type Host = ReturnType<typeof useHost>;

const fresh = () => signal<Profile | null>(null);

/** What each host was asked about each sender, by channel and sender: one ask however many places show them. */
const kept = new WeakMap<Host, Map<string, ReturnType<typeof fresh>>>();

/**
 * A sender's picture and name on the platform, which the host fetches and keeps (the client never
 * sees the bot token or Telegram's file address). Null until it comes, and for good when the ask
 * fails: the host remembers a failure for a minute, and a message list must not ask again for
 * every message. WeChat gives neither, so it is not asked.
 */
function senderProfile(
  host: Host,
  channelId: string,
  platform: ChannelPlatform,
  senderId: string,
): () => Profile | null {
  let byKey = kept.get(host);
  if (byKey === undefined) {
    byKey = new Map();
    kept.set(host, byKey);
  }
  const key = `${channelId}\n${senderId}`;
  let profile = byKey.get(key);
  if (profile === undefined) {
    const slot = fresh();
    profile = slot;
    byKey.set(key, slot);
    if (platform === "telegram")
      untracked(() => {
        host
          .call<Profile>("channels", "senderAvatar", { channelId, senderId })
          .then((result) => slot.set(result))
          // The host answers nulls for what the platform did wrong; a refusal here is the host
          // being away, or the sender gone from the list. Either way the logo stays.
          .catch(() => undefined);
      });
  }
  return profile;
}

/**
 * The name to show for a sender: the one the user gave (`given`, in the channel's settings), else the
 * one the platform gives, else `written` (the name in a message they sent), else `fallback`, the id
 * unless the caller would rather not show it.
 */
export function senderName(
  host: Host,
  channelId: string,
  platform: ChannelPlatform,
  senderId: string,
  written: string | undefined,
  given?: string,
  fallback: string = senderId,
): string {
  const name = senderProfile(host, channelId, platform, senderId)()?.name;
  return given ?? name ?? written ?? fallback;
}

/** What a sender with no name at all is called: the platform's name and "account", never the id. */
export function accountName(platform: ChannelPlatform): string {
  return uiText("socialAccountName", {
    platform: uiText(platformLabel[platform]),
  });
}

/**
 * The sender's picture, the platform's logo until it comes, and when there is none, it is hidden,
 * or the ask fails. `size` is the picture and the logo; `box` the room they are centred in.
 */
export function SocialFace(props: {
  channelId: string;
  platform: ChannelPlatform;
  senderId: string;
  size: number;
  box?: number;
}) {
  const host = useHost();
  const photo = () =>
    senderProfile(host, props.channelId, props.platform, props.senderId)()
      ?.image ?? null;
  const box = () => props.box ?? props.size;
  return (
    <View
      style={{
        width: box(),
        height: box(),
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <If
        when={photo()}
        else={
          <View testID="social-face:logo">
            <PlatformLogo platform={props.platform} size={props.size} />
          </View>
        }
      >
        {(src) => (
          <View testID="social-face:photo">
            <Image
              src={src()}
              fadeDuration={0}
              style={{
                width: props.size,
                height: props.size,
                borderRadius: props.size / 2,
              }}
            />
          </View>
        )}
      </If>
    </View>
  );
}
