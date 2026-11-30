/**
 * The `channels` plugin: the register of chat-platform accounts whose direct messages are written
 * into a conversation, and what to do with them.
 *
 * The list is eager (a client draws its channels from `hello`). The rules and the readers are not
 * here (`service.ts`): this file is the surface in front of them.
 */
import type {
  ChannelPlatform,
  ChannelTargetInput,
} from "@eta/client-contracts";
import type { CallFrame } from "@eta/client-wire-proto";
import type { ChannelService } from "./service";
import { Args, productPlugin, publish } from "../wire";

export interface ChannelsDeps {
  service: ChannelService;
}

/** `args.target`, read from untrusted JSON: absent, `{ kind: "captain" }`, or `{ kind: "group", id }`. */
function targetOf(call: CallFrame): ChannelTargetInput | undefined {
  const raw = (call.args as Record<string, unknown> | undefined)?.target;
  if (raw === undefined) return undefined;
  const target = raw as { kind?: unknown; id?: unknown } | null;
  if (typeof target !== "object" || target === null)
    throw new TypeError(`channels.${call.action}: target must be an object`);
  if (target.kind === "captain") return { kind: "captain" };
  if (target.kind === "group") {
    if (typeof target.id !== "string" || target.id.trim() === "")
      throw new Error(`channels.${call.action}: a group target needs an id`);
    return { kind: "group", id: target.id };
  }
  throw new Error(
    `channels.${call.action}: target.kind must be "group" or "captain"`,
  );
}

export function channelsPlugin(deps: ChannelsDeps, applied: () => void) {
  const { service } = deps;
  return productPlugin(
    "channels",
    (ctx) => {
      const { wire } = ctx;
      service.start();

      const offs = [
        publish(
          wire,
          "channels",
          { list: () => service.list() },
          { eager: true },
        ),

        wire.handle("channels", "add", async (call) => {
          const args = new Args(call);
          return {
            result: {
              channel: await service.add({
                platform: args.string("platform") as ChannelPlatform,
                name: args.string("name"),
                token: args.string("token"),
                allowedSenders: args.strings("allowedSenders"),
                senderNames: args.optionalStringMap("senderNames"),
                target: targetOf(call),
                language: args.optionalString("language"),
                baseUrl: args.optionalString("baseUrl"),
                mirror: args.optionalBoolean("mirror"),
                enabled: args.optionalBoolean("enabled") ?? false,
              }),
            },
          };
        }),

        wire.handle("channels", "update", async (call) => {
          const args = new Args(call);
          const name = args.optionalString("name");
          const token = args.optionalString("token");
          const allowedSenders = args.optionalStrings("allowedSenders");
          return {
            result: {
              channel: await service.update(args.string("channelId"), {
                name,
                token,
                allowedSenders,
                senderNames: args.optionalStringMap("senderNames"),
                target: targetOf(call),
                language: args.optionalString("language"),
                baseUrl: args.optionalString("baseUrl"),
                mirror: args.optionalBoolean("mirror"),
              }),
            },
          };
        }),

        wire.handle("channels", "remove", (call) => {
          const id = new Args(call).string("channelId");
          service.remove(id);
          return { result: { channelId: id } };
        }),

        wire.handle("channels", "setEnabled", async (call) => {
          const args = new Args(call);
          const enabled = args.optionalBoolean("enabled");
          if (enabled === undefined)
            throw new Error("channels.setEnabled needs enabled");
          return {
            result: {
              channel: await service.setEnabled(
                args.string("channelId"),
                enabled,
              ),
            },
          };
        }),

        // The QR login of a WeChat channel: the form follows it one status call at a time. A status
        // call waits on the gateway for up to 35 s, so it does not hold the ordered calls back.
        wire.handle("channels", "weixinLoginStart", async () => ({
          result: await service.weixinLogin.start(),
        })),

        wire.handle(
          "channels",
          "weixinLoginStatus",
          async (call) => {
            const args = new Args(call);
            return {
              result: await service.weixinLogin.status(
                args.string("sessionId"),
                args.optionalString("verifyCode"),
              ),
            };
          },
          { unordered: true },
        ),

        // The platform is asked for the picture, so a slow answer does not hold the ordered calls back.
        wire.handle(
          "channels",
          "senderAvatar",
          async (call) => {
            const args = new Args(call);
            return {
              result: await service.senderAvatar(
                args.string("channelId"),
                args.string("senderId"),
              ),
            };
          },
          { unordered: true },
        ),

        wire.handle("channels", "weixinLoginCancel", (call) => {
          service.weixinLogin.cancel(new Args(call).string("sessionId"));
          return { result: {} };
        }),
      ];
      return async () => {
        for (const off of offs.splice(0)) off();
        await service.stop();
      };
    },
    applied,
  );
}
