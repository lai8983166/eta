import type { MessageView } from "@eta/client-contracts";
import { mount, View, windowSize } from "nsh";
import { ConversationTimeline } from "../../src/pages/chat/conversation-timeline";
import { createHost, Host } from "../../src/services/host";

const SHOT = "6a0d3f0e-0000-4000-8000-000000000011";

// What the host writes for a message a channel brought in: a `message` row whose author is
// `system`, `data.channel` set by the host, and its pictures in `data.attachments`.
const channel = {
  channelId: "channel-1",
  platform: "telegram",
  senderId: "42",
  senderName: "Ada L",
};
let seq = 0;
function row(fields: Partial<MessageView>): MessageView {
  seq += 1;
  return {
    id: `row-${seq}`,
    conversationId: "group",
    seq,
    kind: "message",
    author: "system",
    status: "done",
    revision: 1,
    agentId: null,
    text: "",
    thinking: "",
    rootMessageId: null,
    replyToId: null,
    mentions: [],
    createdAt: seq,
    updatedAt: seq,
    data: {},
    ...fields,
  };
}

const rows: MessageView[] = [
  row({
    text: '> telegram · account Home bot · from "Ada L" (id 42)\n\nthe wiring photo',
    data: {
      channel,
      attachments: [
        { id: SHOT, name: "shot.png", contentType: "image/png", size: 2048 },
      ],
    },
  }),
  row({
    text: '> telegram · account Home bot · from "Ada L" (id 42)\n\ntext only',
    data: { channel },
  }),
  row({
    author: "agent",
    agentId: "ada",
    text: "agent reply text",
  }),
];

function Fixture() {
  const host = createHost();
  host.address.set({ origin: "http://example.invalid", token: "secret" });
  host.state.update((s) => ({
    ...s,
    status: "open",
    targets: {
      agents: {
        version: 1,
        revisions: {},
        sections: { list: [{ id: "ada", name: "Ada" }] },
      },
    },
  }));
  const noop = () => {};
  return (
    <Host.Provider value={host}>
      <View style={{ flex: 1 }}>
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
