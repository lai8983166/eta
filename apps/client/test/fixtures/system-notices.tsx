import type { MessageView } from "@eta/client-contracts";
import { mount, signal, Text, View, windowSize } from "nsh";
import { Button } from "../../src/components";
import { ConversationTimeline } from "../../src/pages/chat/conversation-timeline";
import { createHost, Host } from "../../src/services/host";

const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

// A group's system rows as the host writes them: English for its agents, the event in `data`. A
// channel's message is written as a `message` row whose author is `system`; one written with kind
// `system` is read the same.
let seq = 0;
function system(
  text: string,
  data: Record<string, unknown>,
  kind: MessageView["kind"] = "system",
): MessageView {
  seq += 1;
  return {
    id: `system-${seq}`,
    conversationId: "group",
    seq,
    kind,
    author: "system",
    status: "done",
    revision: 1,
    agentId: null,
    text,
    thinking: "",
    rootMessageId: null,
    replyToId: null,
    mentions: [],
    createdAt: seq,
    updatedAt: seq,
    data,
  };
}

const rows: MessageView[] = [
  system("Ada is now the steward.", {
    event: "steward",
    from: null,
    to: "ada",
  }),
  system("Bob is now the steward, taking over from Ada.", {
    event: "steward",
    from: "ada",
    to: "bob",
  }),
  system("Bob left the group, which has no steward now.", {
    event: "steward",
    from: "bob",
    to: null,
    reason: "left",
  }),
  system("Cy is no longer the steward.", {
    event: "steward",
    from: "cy",
    to: null,
  }),
  system(
    "This thread has used its 5 wake-ups; later mentions stay in the conversation but wake nobody until the user writes again.",
    { event: "wake_budget", budget: 5 },
  ),
  system("Created by Captain.", { event: "captain_created", agentId: "ada" }),
  system('Routine "Weekly digest" reported: Five launches', {
    event: "routine_report",
    routineId: "routine",
    routineName: "Weekly digest",
    runId: "run",
    title: "Five launches",
  }),
  system("The launch checklist was archived by the host.", {
    event: "checklist_archived",
  }),
  system(
    '> telegram · account Home bot · from "Ada L" (id 42)\n\nfirst line\nsecond line',
    {
      channel: {
        channelId: "channel-1",
        platform: "telegram",
        senderId: "42",
        senderName: "Ada L",
      },
    },
    "message",
  ),
  // The same sender again: the host is asked about them once. And a WeChat sender, whose name is
  // their id, written into a text with no header of the host's.
  system(
    '> telegram · account Home bot · from "Ada L" (id 42)\n\nthird line (id 42)',
    {
      channel: {
        channelId: "channel-1",
        platform: "telegram",
        senderId: "42",
        senderName: "Ada L",
      },
    },
    "message",
  ),
  system(
    "no header here",
    {
      channel: {
        channelId: "channel-2",
        platform: "weixin",
        senderId: "ann@im.wechat",
        senderName: "ann@im.wechat",
      },
    },
    "message",
  ),
  // A WeChat sender's header: the id stands as the name, once.
  system(
    "> weixin · account Home WeChat · from ann@im.wechat\n\nwith header",
    {
      channel: {
        channelId: "channel-2",
        platform: "weixin",
        senderId: "ann@im.wechat",
        senderName: "ann@im.wechat",
      },
    },
    "message",
  ),
  // The same, written with kind `system`.
  system(
    '> telegram · account Home bot · from "Ada L" (id 42)\n\nwritten as a system row',
    {
      channel: {
        channelId: "channel-1",
        platform: "telegram",
        senderId: "42",
        senderName: "Ada L",
      },
    },
  ),
  system(
    'Captain proposed the group "Docs revamp". It is made when the user confirms it.',
    {
      event: "captain_proposal",
      kind: "create_group",
      operationId: "op-1",
      proposal: { name: "Docs revamp" },
    },
  ),
];

function Fixture() {
  const host = createHost();
  const calls = signal<string[]>([]);
  // The host has a picture for Telegram sender 42 only.
  host.call = (async (_target: string, action: string, args: unknown) => {
    calls.update((all) => [
      ...all,
      `channels.${action} ${JSON.stringify(args)}`,
    ]);
    return { image: PICTURE, name: null };
  }) as typeof host.call;
  const agents = [
    { id: "ada", name: "Ada" },
    { id: "bob", name: "Bob" },
    { id: "cy", name: "Cy" },
  ];
  const state = (bobName: string) =>
    host.state.update((s) => ({
      ...s,
      status: "open",
      targets: {
        agents: {
          version: 1,
          revisions: {},
          sections: {
            list: agents.map((agent) =>
              agent.id === "bob" ? { ...agent, name: bobName } : agent,
            ),
          },
        },
        captain: {
          version: 1,
          revisions: {},
          sections: {
            operations: [
              {
                id: "op-1",
                kind: "create_group",
                actorAgentId: "ada",
                requiresApproval: true,
                status: "pending",
                payload: { name: "Docs revamp", memberIds: [] },
                result: null,
                error: null,
                createdAt: 0,
                updatedAt: 0,
              },
            ],
          },
        },
      },
    }));
  state("Bob");
  const noop = () => {};
  return (
    <Host.Provider value={host}>
      <View style={{ flex: 1 }}>
        <Button label="Rename Bob" onPress={() => state("Bea")} />
        <View>
          <Each of={calls()} key={(_, index) => index}>
            {(call) => <Text>{call()}</Text>}
          </Each>
        </View>
        <ConversationTimeline
          title="Group"
          accessible
          rows={rows}
          additions={new Map()}
          recipients={new Map()}
          members={[]}
          target="conversations.fixture"
          loaded
          noCachedMessages={false}
          hasMessages
          paging={false}
          phone={windowSize().width < 600}
          // A tablet's width: not a phone, but the sides are not padded either.
          compact={windowSize().width >= 600 && windowSize().width < 1000}
          onAccessLost={noop}
          onPageOlder={noop}
          onInsert={noop}
          onInsertClose={noop}
          insertPanel={() => <View />}
          onTask={noop}
          onArtifact={noop}
          onWidgetDraft={noop}
          onQuote={noop}
        />
      </View>
    </Host.Provider>
  );
}
mount(Fixture);
