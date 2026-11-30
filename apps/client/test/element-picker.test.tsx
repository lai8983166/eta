import { expect, open, test } from "nsh/test";

// Runs headless, and on a real host with `--target macos` or `--target web`.
const FIXTURE = "./fixtures/element-picker.tsx";
const OPEN = {
  width: 900,
  height: 700,
  locale: "en-US",
  platform: "macos",
  storage: { "eta.appearance.element-picker": "true" },
} as const;
const COPY = "mod+shift+e";

test("a button is copied while a text field has the focus", async () => {
  const app = await open(FIXTURE, OPEN);
  await app.type("label:Message", "typing");
  await app.hover("label:Plain");
  await app.waitFor("id:element-picker-outline");
  await app.keyboard.press(COPY);
  await app.waitFor("text:Copied source location");
  expect(app.clipboard()).toBe(
    "<Button>\napps/client/src/ui/button.tsx#Button",
  );
});

test("inside another element the inner one is picked, and the outer one again after it", async () => {
  const app = await open(FIXTURE, OPEN);
  await app.hover("label:In header");
  await app.waitFor("text:<Button> ⇧⌘E");
  await app.hover("text:Page");
  await app.waitFor("text:<Header> ⇧⌘E");
});

test("in a dialog the outline is drawn there, and what is there is copied", async () => {
  const app = await open(FIXTURE, {
    ...OPEN,
    storage: { ...OPEN.storage, "fixture.no-window-overlay": "true" },
  });
  await app.press("label:Open dialog");
  await app.waitFor("label:Inside");
  await app.hover("label:Inside");
  await app.waitFor("id:element-picker-outline");
  await app.keyboard.press(COPY);
  await app.waitFor("text:Copied source location");
  expect(app.clipboard()).toContain("<Button>");
});

test("nothing is outlined while it is off", async () => {
  const app = await open(FIXTURE, {
    ...OPEN,
    storage: { "eta.appearance.element-picker": "false" },
  });
  await app.hover("label:Plain");
  expect(app.shows("id:element-picker-outline")).toBe(false);
});
