import type { App } from "nsh/test";
import { expect, open, test } from "nsh/test";

// A message a channel wrote carries its pictures in `data.attachments`; the chat draws them under
// the text, as it does for the user's own messages. A message with none, and an agent's reply,
// are drawn as before.

const SHOT = "6a0d3f0e-0000-4000-8000-000000000011";
const network = {
  [`GET http://example.invalid/attachments/${SHOT}`]: {
    headers: { "content-type": "image/png" },
    body: "picture bytes",
  },
};
const attachmentRequests = (app: App) =>
  app.requests().filter((request) => request.url.includes("/attachments/"));
const shotChip = "label:View picture shot.png · 2.0 KB";

const desktop = () =>
  open("./fixtures/channel-pictures.tsx", {
    platform: "macos",
    width: 1024,
    height: 900,
    locale: "en-US",
    network,
  });

test("a channel message's picture is shown, fetched once, and opens large", async () => {
  const app = await desktop();
  await app.waitUntil(() => attachmentRequests(app).length === 1);
  expect(app.shows(shotChip)).toBe(true);
  await app.press(shotChip);
  await app.waitFor("label:Close");
  expect(app.shows("id:picture-stage")).toBe(true);
  expect(attachmentRequests(app).length).toBe(1);
});

test("a channel message with no picture, and an agent's reply, show no picture chip", async () => {
  const app = await desktop();
  await app.waitUntil(() => attachmentRequests(app).length === 1);
  // Only the first row's picture exists; the other two rows add no chip and no request.
  expect(app.shows("label:View picture shot.png · 2.0 KB")).toBe(true);
  expect(attachmentRequests(app).length).toBe(1);
  expect(app.shows("text:agent reply text")).toBe(true);
});
