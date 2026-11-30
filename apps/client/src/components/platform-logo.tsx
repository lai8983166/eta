import type { ChannelPlatform } from "@eta/client-contracts";
import { Image } from "nsh";
import { avatar } from "./tokens";

// The two platforms' marks, drawn on a 24 box: a disc in the platform's own colour with its symbol
// in white. Brand colours are the same in both themes.
const logos = {
  telegram: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#29a9eb"/><path fill="#fff" d="M5.4 11.8l11.9-4.6c.55-.2 1 .13.83.95l-2.03 9.55c-.15.68-.55.84-1.1.52l-3.1-2.28-1.5 1.44c-.17.17-.3.3-.62.3l.22-3.15 5.73-5.18c.25-.22-.05-.34-.39-.13l-7.08 4.46-3.05-.95c-.66-.2-.67-.66.14-.98z"/></svg>`,
  weixin: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#07c160"/><ellipse cx="10" cy="10.2" rx="5.6" ry="4.6" fill="#fff"/><ellipse cx="15" cy="14.2" rx="4.6" ry="3.8" fill="#fff" stroke="#07c160" stroke-width="1"/><circle cx="8.2" cy="9" r=".8" fill="#07c160"/><circle cx="11.8" cy="9" r=".8" fill="#07c160"/></svg>`,
} as const satisfies Record<ChannelPlatform, string>;

const sources = {
  telegram: `data:image/svg+xml;utf8,${encodeURIComponent(logos.telegram)}`,
  weixin: `data:image/svg+xml;utf8,${encodeURIComponent(logos.weixin)}`,
} as const satisfies Record<ChannelPlatform, string>;

/** A chat platform's logo, at an avatar's size. */
export function PlatformLogo(props: {
  platform: ChannelPlatform;
  size?: number;
}) {
  const size = () => props.size ?? avatar.md;
  return (
    <Image
      src={sources[props.platform]}
      fadeDuration={0}
      style={{ width: size(), height: size(), flexShrink: 0 }}
    />
  );
}
