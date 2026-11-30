import type { App } from "nsh/test";
import { expect, open, test } from "nsh/test";

// A file an agent sends (`send_file`) is a finished agent message with the file in
// `data.attachments`. The chat draws a picture as a picture chip and any other file as a file chip,
// also when the agent gave no caption and the message has no text.

const SHOT = "6a0d3f0e-0000-4000-8000-000000000021";
const network = {
  [`GET http://example.invalid/attachments/${SHOT}`]: {
    headers: { "content-type": "image/png" },
    body: "picture bytes",
  },
};
const attachmentRequests = (app: App) =>
  app.requests().filter((request) => request.url.includes("/attachments/"));

const desktop = () =>
  open("./fixtures/agent-attachments.tsx", {
    platform: "macos",
    width: 1024,
    height: 900,
    locale: "en-US",
    network,
  });

test("an agent's picture is shown with its caption, and opens large", async () => {
  const app = await desktop();
  await app.waitUntil(() => attachmentRequests(app).length === 1);
  expect(app.shows("text:the chart you asked for")).toBe(true);
  expect(app.shows("label:View picture chart.png · 2.0 KB")).toBe(true);
  await app.press("label:View picture chart.png · 2.0 KB");
  await app.waitFor("label:Close");
  expect(app.shows("id:picture-stage")).toBe(true);
});

test("an agent's file with no caption is a file chip that saves, not a picture", async () => {
  const app = await desktop();
  await app.waitUntil(() => attachmentRequests(app).length === 1);
  expect(app.shows("label:Save notes.txt · 1.0 KB")).toBe(true);
  expect(app.shows("label:View picture notes.txt · 1.0 KB")).toBe(false);
});
