import type {
  ChannelView,
  ConversationSummary,
  WeixinLoginView,
} from "@eta/client-contracts";
import { mount, signal, Text, UrlScheme, View, windowSize } from "nsh";
import { ChannelForm } from "../../src/pages/settings/channels/channel-form";
import { createHost, Host } from "../../src/services/host";

// The add-channel form over a scripted host. The fixture's address ends in what the WeChat login
// does: `happy` (scanned, asks for a code, then confirms: `123456` is the code that is taken, any
// other is turned back), `binded` (WeChat says the account is bound already), `hold` (the first
// status request never answers, so the login stays at the QR code).
// `edit` opens a saved Chinese-language Telegram channel instead of the add form.
// Every channels call is listed under the form as `channels.action args`, newest last. The token is
// never listed.

const CODE = "123456";

const saved: ChannelView = {
  id: "c1",
  platform: "telegram",
  name: "Ops bot",
  target: { kind: "captain" },
  language: "zh",
  allowedSenders: ["42"],
  senderNames: { "42": "Ann Lee" },
  mirror: false,
  enabled: false,
  tokenSet: true,
  status: "disabled",
  lastMessageAt: null,
  lastError: null,
  retryAt: null,
  droppedCount: 0,
  createdAt: 0,
  updatedAt: 0,
};

// The one group the target menu can offer: "Launch".
const launch: ConversationSummary = {
  id: "g1",
  projectId: "p1",
  kind: "group",
  name: "Launch",
  archived: false,
  stewardId: null,
  participants: [],
  lastSeq: 0,
  readSeq: 0,
  unread: 0,
  preview: "",
  lastMessageAt: null,
  createdAt: 0,
  updatedAt: 0,
};

function Fixture() {
  const host = createHost();
  const calls = signal<string[]>([]);
  const scenario = UrlScheme.url()?.split("/").at(-1) ?? "happy";
  let asked = 0;
  const record = (action: string, args: Record<string, unknown>) => {
    const { token: _token, ...rest } = args;
    calls.update((all) => [
      ...all,
      `channels.${action} ${JSON.stringify(rest)}`,
    ]);
  };
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  host.state.update((prev) => ({
    ...prev,
    status: "open",
    targets: {
      ...prev.targets,
      conversations: {
        sections: { list: [launch] },
        revisions: {},
        version: 0,
      },
    },
  }));
  const stub = Object.assign(host, {
    call: async (
      _target: string,
      action: string,
      args: { sessionId?: string; verifyCode?: string },
    ) => {
      record(action, args);
      if (action === "weixinLoginStart")
        return {
          sessionId: "s1",
          state: "wait",
          qrUrl: "https://liteapp.weixin.qq.com/q/fixture",
        } satisfies WeixinLoginView;
      if (action === "weixinLoginCancel") return {};
      if (action !== "weixinLoginStatus") return {};
      asked += 1;
      if (scenario === "hold") return await new Promise(() => {});
      if (scenario === "binded")
        return {
          sessionId: "s1",
          state: "failed",
          reason: "binded",
          message: "bound",
        } satisfies WeixinLoginView;
      if (asked === 1)
        return {
          sessionId: "s1",
          state: "scanned",
          qrUrl: "https://liteapp.weixin.qq.com/q/fixture",
        } satisfies WeixinLoginView;
      if (args.verifyCode === undefined) {
        await pause(1200);
        return {
          sessionId: "s1",
          state: "verify",
          qrUrl: "https://liteapp.weixin.qq.com/q/fixture",
        } satisfies WeixinLoginView;
      }
      if (args.verifyCode !== CODE)
        return {
          sessionId: "s1",
          state: "verify",
          wrongCode: true,
          qrUrl: "https://liteapp.weixin.qq.com/q/fixture",
        } satisfies WeixinLoginView;
      return {
        sessionId: "s1",
        state: "confirmed",
        botToken: "bot-secret-token",
        baseUrl: "https://ilinkbot.weixin.qq.com",
        userId: "ann@im.wechat",
      } satisfies WeixinLoginView;
    },
  });
  return (
    <Host.Provider value={stub}>
      <View style={{ width: windowSize().width, height: windowSize().height }}>
        <ChannelForm
          phone={false}
          channel={scenario === "edit" ? saved : undefined}
          onClose={() => {}}
        />
        <View>
          <Each of={calls()} key={(_, index) => index}>
            {(call) => <Text>{call()}</Text>}
          </Each>
        </View>
      </View>
    </Host.Provider>
  );
}
mount(() => <Fixture />);
