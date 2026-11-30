import type {
  AgentView,
  ChannelView,
  ConversationInfo,
  MemberView,
  MessageView,
} from "@eta/client-contracts";
import { mount, signal, Text, UrlScheme, View } from "nsh";
import { ConversationMembers } from "../../src/pages/chat/member-list";
import { createHost, Host } from "../../src/services/host";

// The member list of a group with chat-platform channels bound to it, over a scripted host. The
// fixture's address ends in the scenario: `bound` (a Telegram channel with senders 42 and 43, a
// WeChat channel with one, and a channel of another group that must not show), `named` (the same, and
// the user has named 43 "Bo Pinned" in the channel's settings), `none` (only that
// other group's channel), `captain` (Captain's page: a Telegram channel bound to Captain with senders
// 51 and 52, beside the groups' channels, which must not show), `captain-none` (Captain's page, only
// the groups' channels), `group-with-captain` (the group's page, with that Captain channel beside,
// which must not show), `fail` (the host cannot get 42's picture and name). Sender 51 has written to
// Captain once, as "Cy Lee", and the host knows nothing of 51 and 52. Sender 42 has a picture
// and the name "Ann Platform" on the platform, and has written once, as "Ann Lee"; 43 has the name
// "Bo" and no picture; 44 has nothing. Every `senderAvatar` call is listed under the
// list as `channels.senderAvatar <args>`.

const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

const channel = (
  id: string,
  platform: ChannelView["platform"],
  group: string,
  allowedSenders: string[],
  names: Record<string, string> = {},
): ChannelView => ({
  id,
  platform,
  name: id,
  target: { kind: "group", id: group, name: group },
  language: "en",
  allowedSenders,
  senderNames: names,
  mirror: false,
  enabled: true,
  tokenSet: true,
  status: "connected",
  lastMessageAt: null,
  lastError: null,
  retryAt: null,
  droppedCount: 0,
  createdAt: 0,
  updatedAt: 0,
});

// A channel bound to Captain's conversation, which has no id of its own to name.
const captainChannel = (
  id: string,
  platform: ChannelView["platform"],
  allowedSenders: string[],
): ChannelView => ({
  ...channel(id, platform, "", allowedSenders),
  target: { kind: "captain" },
});

const captainInfo: ConversationInfo = {
  id: "captain",
  projectId: "project",
  kind: "captain",
  name: "Captain",
  goal: "",
  decided: "",
  archived: false,
  stewardId: null,
  readSeq: 0,
  lastSeq: 1,
  createdAt: 0,
  updatedAt: 0,
};

const info: ConversationInfo = {
  id: "group",
  projectId: "project",
  kind: "group",
  name: "Website redesign",
  goal: "",
  decided: "",
  archived: false,
  stewardId: "ada",
  readSeq: 0,
  lastSeq: 1,
  createdAt: 0,
  updatedAt: 0,
};

const members: MemberView[] = [
  { agentId: "ada", sessionId: null, lastSeq: 0, status: "idle" },
];

// What the host writes for a message a channel brought in.
const written: MessageView = {
  id: "row-1",
  conversationId: "group",
  seq: 1,
  kind: "message",
  author: "system",
  status: "done",
  revision: 1,
  agentId: null,
  text: '> telegram · account c1 · from "Ann Lee" (id 42)\n\nhello',
  thinking: "",
  rootMessageId: null,
  replyToId: null,
  mentions: [],
  createdAt: 1,
  updatedAt: 1,
  data: {
    channel: {
      channelId: "c1",
      platform: "telegram",
      senderId: "42",
      senderName: "Ann Lee",
    },
  },
};

// What the host writes for a message a channel brought into Captain's conversation.
const capWritten: MessageView = {
  ...written,
  id: "row-2",
  conversationId: "captain",
  text: '> telegram · account c3 · from "Cy Lee" (id 51)\n\nhi Captain',
  data: {
    channel: {
      channelId: "c3",
      platform: "telegram",
      senderId: "51",
      senderName: "Cy Lee",
    },
  },
};

function Fixture() {
  const host = createHost();
  const scenario = UrlScheme.url()?.split("/").at(-1) ?? "bound";
  const calls = signal<string[]>([]);
  const list = <T,>(items: T[]) => ({
    sections: { list: items },
    revisions: {},
    version: 0,
  });
  const elsewhere = channel("c9", "telegram", "other", ["99"]);
  // The page is Captain's when the scenario starts with `captain`, a group's otherwise.
  const onCaptainPage = scenario.startsWith("captain");
  const onCaptain = captainChannel("c3", "telegram", ["51", "52"]);
  const bound = () => [
    channel(
      "c1",
      "telegram",
      "group",
      ["42", "43", "44"],
      scenario === "named" ? { "43": "Bo Pinned" } : {},
    ),
    channel("c2", "weixin", "group", ["ann@im.wechat"]),
    elsewhere,
  ];
  host.state.update((s) => ({
    ...s,
    status: "open",
    targets: {
      ...s.targets,
      agents: list([{ id: "ada", name: "Ada" } as AgentView]),
      channels: list(
        scenario === "none"
          ? [elsewhere]
          : scenario === "captain"
            ? [...bound(), onCaptain]
            : scenario === "group-with-captain"
              ? [...bound(), onCaptain]
              : bound(),
      ),
      "conversations.captain": {
        sections: {
          timeline: { messages: [capWritten], hasMore: false, held: [] },
        },
        revisions: {},
        version: 0,
      },
      "conversations.group": {
        sections: {
          timeline: { messages: [written], hasMore: false, held: [] },
        },
        revisions: {},
        version: 0,
      },
    },
  }));
  host.address.set({ origin: "http://example.invalid" });
  host.call = (async (_target: string, action: string, args: unknown) => {
    calls.update((all) => [
      ...all,
      `channels.${action} ${JSON.stringify(args)}`,
    ]);
    const { senderId } = args as { senderId: string };
    if (scenario === "fail" && senderId === "42")
      throw new Error("host unavailable");
    return {
      image: senderId === "42" ? PICTURE : null,
      name:
        senderId === "42" ? "Ann Platform" : senderId === "43" ? "Bo" : null,
    };
  }) as typeof host.call;
  const noop = () => {};
  return (
    <Host.Provider value={host}>
      <View style={{ width: 360 }}>
        <ConversationMembers
          members={members}
          group={!onCaptainPage}
          info={onCaptainPage ? captainInfo : info}
          expandedSession=""
          onToggleSteps={noop}
          onInspect={noop}
          onInvite={noop}
          onRemove={noop}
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
mount(Fixture);
