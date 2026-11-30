import type { MessageView } from "@eta/client-contracts";
import { mount, View, windowSize } from "nsh";
import { ConversationTimeline } from "../../src/pages/chat/conversation-timeline";
import { createHost, Host } from "../../src/services/host";

const SHOT = "6a0d3f0e-0000-4000-8000-000000000021";
const NOTES = "6a0d3f0e-0000-4000-8000-000000000022";

let seq = 0;
function row(fields: Partial<MessageView>): MessageView {
  seq += 1;
  return {
    id: `row-${seq}`,
    conversationId: "group",
    seq,
    kind: "message",
    author: "agent",
    status: "done",
    revision: 1,
    agentId: "ada",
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

// What `send_file` writes: a finished message of the agent's whose files are in
// `data.attachments`, with the caption as its text or, with none, an empty text.
const rows: MessageView[] = [
  row({
    text: "the chart you asked for",
    data: {
      attachments: [
        { id: SHOT, name: "chart.png", contentType: "image/png", size: 2048 },
      ],
    },
  }),
  row({
    data: {
      attachments: [
        {
          id: NOTES,
          name: "notes.txt",
          contentType: "text/plain",
          size: 1024,
        },
      ],
    },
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
