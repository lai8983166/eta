/**
 * `send_file`: an agent hands a file to the user. It lands in the conversation as a message of the
 * agent's with the file attached; any regular file on this machine may be named, with links
 * followed; a turn no chat app started sends nothing to one.
 */
import type { MessageView } from "@eta/client-contracts";
import { Buffer } from "node:buffer";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readOutgoing } from "../src/conversations/outgoing";
import { tempDir } from "./support/host";
import { call, say, scriptedModels } from "./support/models";
import { remoteWorld } from "./support/remote";
import { world } from "./support/world";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** A group with Ada in it, working in a project directory that holds `files`; the model calls `send_file` with `args`. */
async function sending(
  files: Record<string, Uint8Array | string>,
  args: (paths: {
    project: string;
    outside: string;
  }) => Record<string, unknown>,
) {
  const project = await tempDir("eta-project-");
  const outside = await tempDir("eta-outside-");
  await writeFile(join(outside, "notes.txt"), "kept outside the project");
  for (const [name, content] of Object.entries(files))
    await writeFile(join(project, name), content);
  const results: string[] = [];
  const { models, requests } = scriptedModels((request) => {
    if (request.lastRole === "toolResult") {
      results.push(request.last);
      return say("done");
    }
    return call("send_file", args({ project, outside }));
  });
  const w = await world({ models });
  const ada = await w.agent("Ada");
  const registered = await w.project({ path: project });
  const group = await w.group(registered.id, [ada.id]);
  await w.watch(group.id);
  const send = async () => {
    const sent = await w.send(group.id, "send it");
    await w.settled(group.id, sent.replies[0]!.id);
    return results.at(-1) ?? "";
  };
  const files_ = (): MessageView[] =>
    w
      .rows(group.id)
      .filter(
        (row) => row.author === "agent" && row.data.attachments !== undefined,
      );
  return { w, group, project, outside, send, files: files_, requests, ada };
}

describe("send_file in a conversation", () => {
  it("writes the file into the conversation as the agent's message, with the caption as its text", async () => {
    const t = await sending({ "chart.png": PNG }, () => ({
      path: "chart.png",
      caption: "the chart you asked for",
    }));
    const result = await t.send();
    expect(result).toContain("chart.png is in the conversation");
    // Nobody wrote to a chat app: the turn came from eta.
    expect(result).toContain("Not sent to a chat app");
    const [row] = t.files();
    expect(row).toMatchObject({
      author: "agent",
      agentId: t.ada.id,
      text: "the chart you asked for",
      data: {
        attachments: [
          { name: "chart.png", contentType: "image/png", size: PNG.length },
        ],
      },
    });
    const [attachment] = row!.data.attachments as { id: string }[];
    const served = (await t.w.client.call("conversations", "attachment", {
      conversationId: t.group.id,
      attachmentId: attachment!.id,
    })) as { contentType: string; data: string };
    expect(served.contentType).toBe("image/png");
    expect(Buffer.from(served.data, "base64")).toEqual(PNG);
  });

  it("sends a file that is not a picture, with no caption, as an agent message with empty text", async () => {
    const t = await sending({ "notes.txt": "line one\nline two\n" }, () => ({
      path: "notes.txt",
    }));
    await t.send();
    const [row] = t.files();
    expect(row!.text).toBe("");
    expect(row!.data.attachments).toMatchObject([
      { name: "notes.txt", contentType: "text/plain", size: 18 },
    ]);
  });

  it("takes an absolute path inside the project", async () => {
    const t = await sending({ "a.txt": "a" }, ({ project }) => ({
      path: join(project, "a.txt"),
    }));
    expect(await t.send()).toContain("a.txt is in the conversation");
    expect(t.files()).toHaveLength(1);
  });

  it("takes an absolute path to a file outside the project", async () => {
    const t = await sending({}, ({ outside }) => ({
      path: join(outside, "notes.txt"),
    }));
    expect(await t.send()).toContain("notes.txt is in the conversation");
    expect(t.files()).toHaveLength(1);
  });

  it("takes a path that climbs out of the project with ..", async () => {
    const t = await sending({}, ({ project, outside }) => ({
      path: join(project, "..", outside.split(/[\\/]/).at(-1)!, "notes.txt"),
    }));
    expect(await t.send()).toContain("notes.txt is in the conversation");
    expect(t.files()).toHaveLength(1);
  });

  it("takes a link inside the project that leads out of it", async () => {
    const t = await sending({}, () => ({ path: "gate/notes.txt" }));
    // A junction on Windows, a symbolic link elsewhere: neither needs a privilege.
    await symlink(t.outside, join(t.project, "gate"), "junction");
    expect(await t.send()).toContain("notes.txt is in the conversation");
    expect(t.files()).toHaveLength(1);
  });

  it("is offered to every member session of a conversation, Captain's too", async () => {
    const t = await sending({ "a.txt": "a" }, () => ({ path: "a.txt" }));
    await t.send();
    expect(t.requests[0]!.tools).toContain("send_file");

    const toolsSeen: string[][] = [];
    const { models } = scriptedModels((request) => {
      toolsSeen.push(request.tools);
      return say("hello");
    });
    const w = await world({ models, captain: true });
    const { conversationId } = (await w.client.call(
      "captain",
      "direct",
      {},
    )) as { conversationId: string };
    await w.watch(conversationId);
    const hi = await w.send(conversationId, "hi");
    await w.settled(conversationId, hi.replies[0]!.id);
    expect(toolsSeen[0]).toContain("send_file");
  });
});

describe("what send_file refuses", () => {
  const refused = async (
    files: Record<string, Uint8Array | string>,
    args: Parameters<typeof sending>[1],
    reason: RegExp,
    prepare?: (paths: { project: string; outside: string }) => Promise<void>,
  ) => {
    const t = await sending(files, args);
    await prepare?.(t);
    const result = await t.send();
    expect(result).toMatch(reason);
    // Nothing reached the conversation, and nothing is kept for it.
    expect(t.files()).toEqual([]);
    return t;
  };

  it("a file that is not there", async () => {
    await refused({}, () => ({ path: "missing.txt" }), /No such file/);
  });

  it("a directory", async () => {
    await refused(
      {},
      () => ({ path: "sub" }),
      /not a regular file/,
      async ({ project }) => {
        await mkdir(join(project, "sub"));
      },
    );
  });

  it("an empty file", async () => {
    await refused(
      { "empty.txt": "" },
      () => ({ path: "empty.txt" }),
      /is empty/,
    );
  });

  it("a file over the 20 MB a conversation keeps", async () => {
    await refused(
      { "big.bin": new Uint8Array(20 * 1024 * 1024 + 1) },
      () => ({ path: "big.bin" }),
      /over the 20 MB/,
    );
  });

  it("needs an absolute path when the agent has no project directory to read from", async () => {
    await expect(
      readOutgoing({ path: "notes.txt", base: undefined }),
    ).rejects.toThrow(/Give an absolute path/);
  });
});

describe("send_file from an agent on another machine", () => {
  it("tells the agent it can only send files from the eta machine, and puts nothing in the conversation", async () => {
    const results: string[] = [];
    const { models } = scriptedModels((request) => {
      if (request.lastRole === "toolResult") {
        results.push(request.last);
        return say("done");
      }
      return call("send_file", { path: "notes.txt" });
    });
    const r = await remoteWorld({ models });
    await writeFile(join(r.dir, "notes.txt"), "on the daemon's machine");
    const { group } = await r.agents("Ada");
    const sent = await r.send(group.id, "send it");
    await r.settled(group.id, sent.replies[0]!.id);
    expect(results[0]).toMatch(/not on the machine eta runs on/);
    expect(
      r
        .rows(group.id)
        .filter((row) => row.author === "agent" && row.data.attachments),
    ).toEqual([]);
  });
});
