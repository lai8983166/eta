import { expect, open, test } from "nsh/test";

const SIZE = { width: 768, height: 640, locale: "en-US" };
const PHONE = { width: 390, height: 844, locale: "en-US" };
const FIXTURE = "./fixtures/diagnostics-settings.tsx";

const at = (page: string) => ({ ...SIZE, urlScheme: `eta://test/${page}` });

type App = Awaited<ReturnType<typeof open>>;

async function saveAddress(app: App, address: string) {
  await app.press("role:tab[Export]");
  await app.waitFor("label:Collector address");
  await app.clear("label:Collector address");
  await app.type("label:Collector address", address);
  await app.press("label:Save");
}

test("the entries are listed and one opens in place to all it says", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.press("text:slow page");
  await app.waitFor("label:Copy as JSON");
  await app.press("label:Copy as JSON");
  await app.waitUntil(() => app.clipboard()?.includes('"slow page"') === true);
});

test("an opened entry shows its detail and its attributes", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.press("label:Level");
  await app.press("label:Errors");
  await app.waitFor("text:host started", { state: "gone" });
  await app.type("label:Search logs", "refused");
  await app.press("text:model refused >> nth=0");
  await app.waitFor("text:401");
  expect(app.texts().some((text) => text.includes("at call (llm.ts:1)"))).toBe(
    true,
  );
});

test("the level menu keeps that level and the ones above it", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.press("label:Level");
  await app.press("label:Warnings and errors");
  await app.waitFor("text:host started", { state: "gone" });
  expect(app.shows("text:slow page")).toBe(true);
});

test("a search that matches nothing says so and can be undone", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.type("label:Search logs", "no such words");
  await app.waitFor("text:No entries match");
  await app.press("label:Show all");
  await app.waitFor("text:host started");
});

test("the late answer of an earlier search is dropped", async () => {
  const app = await open(FIXTURE, at("held"));
  await app.waitFor("text:host started");
  await app.type("label:Search logs", "slow");
  await app.waitFor("text:search held");
  await app.clear("label:Search logs");
  await app.type("label:Search logs", "started");
  await app.waitFor("text:slow page", { state: "gone" });
  await app.waitFor("text:host started");
  await app.press("label:Answer the held search");
  await app.waitFor("text:search answered");
  expect(app.shows("text:slow page")).toBe(false);
  expect(app.shows("text:host started")).toBe(true);
});

test("a problem narrows the log to its entries, and removing the chip shows all again", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.press("role:tab[Problems]");
  await app.waitFor("text:2 times");
  await app.press("text:2 times");
  await app.waitFor("label:Show all entries");
  await app.waitFor("text:host started", { state: "gone" });
  expect(app.shows("text:slow page")).toBe(false);
  await app.press("label:Show all entries");
  await app.waitFor("text:host started");
});

test("no problems says that nothing has gone wrong", async () => {
  const app = await open(FIXTURE, at("clean"));
  await app.press("role:tab[Problems]");
  await app.waitFor("text:Nothing has gone wrong");
});

test("Load more appends older entries and goes away with the last of them", async () => {
  const app = await open(FIXTURE, at("many"));
  await app.waitFor("text:entry 103");
  await app.scroll("text:entry 103", 4000);
  await app.waitFor("label:Load more");
  await app.press("label:Load more");
  await app.waitFor("text:entry 1");
  await app.waitFor("label:Load more", { state: "gone" });
});

test("a new entry appears by itself and an opened one stays open", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:slow page");
  await app.press("text:slow page");
  await app.waitFor("label:Copy as JSON");
  await app.press("label:Log one more");
  await app.waitFor("text:just now");
  expect(app.shows("label:Copy as JSON")).toBe(true);
});

test("a new entry does not move what a reader further down is looking at", async () => {
  const app = await open(FIXTURE, at("many"));
  await app.waitFor("text:entry 103");
  await app.scroll("text:entry 103", 600);
  await app.waitFor("text:entry 78");
  const before = app.layout("text:entry 78")?.y;
  await app.press("label:Log one more");
  await app.waitFor("text:2 reads");
  expect(app.layout("text:entry 78")?.y).toBe(before);
});

test("a run opens its timeline with its entries, and back returns to the runs", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.press("role:tab[Runs]");
  await app.waitFor("text:Bo");
  await app.press("text:Bo");
  await app.waitFor("text:Model sonnet");
  expect(app.shows("text:Tool bash")).toBe(true);
  expect(app.shows("text:1,200 tokens in · 34 out")).toBe(true);
  expect(app.shows("text:exit status 2")).toBe(true);
  expect(app.shows("text:model refused")).toBe(true);
  await app.press("label:Back");
  await app.waitFor("text:Model sonnet", { state: "gone" });
  expect(app.accessibility("role:tab[Runs]")?.selected).toBe(true);
});

test("a run that took no time still has a timeline", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.press("role:tab[Runs]");
  await app.waitFor("text:01234567");
  await app.press("text:01234567");
  await app.waitFor("label:Whole run, 0ms");
  expect(app.shows("text:0ms")).toBe(true);
});

test("an entry opens the run it was written about, and back returns to the log", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.type("label:Search logs", "refused");
  await app.waitFor("text:host started", { state: "gone" });
  await app.press("text:model refused >> nth=0");
  await app.press("label:Show run");
  await app.waitFor("text:Model sonnet");
  await app.press("label:Back");
  await app.waitFor("label:Show run");
});

test("Copy report puts the host's report on the clipboard", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.press("label:Log actions");
  await app.press("label:Copy report");
  await app.waitUntil(() => app.clipboard() === "eta report");
});

test("Clear asks first, and then the log is empty", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.waitFor("text:host started");
  await app.press("label:Log actions");
  await app.press("label:Clear…");
  await app.waitFor("text:Clear logs and runs?");
  expect(app.shows("text:host started")).toBe(true);
  await app.press("label:Clear");
  await app.waitFor("text:Nothing logged yet");
});

test("the export switch and the headers are off until there is an address", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.press("role:tab[Export]");
  await app.waitFor("label:Send to the collector");
  expect(app.enabled("label:Send to the collector")).toBe(false);
  expect(app.accessibility("label:Header name")?.disabled).toBe(true);
  await saveAddress(app, "http://localhost:4318");
  await app.waitUntil(() => app.enabled("label:Send to the collector"));
  expect(app.accessibility("label:Header name")?.disabled).toBe(false);
});

test("an address that is not one is explained", async () => {
  const app = await open(FIXTURE, SIZE);
  await saveAddress(app, "nowhere");
  await app.waitFor(
    "text:Enter a full address, such as http://localhost:4318.",
  );
});

test("a saved header shows its name and not its value", async () => {
  const app = await open(FIXTURE, SIZE);
  await saveAddress(app, "http://localhost:4318");
  await app.waitUntil(() => app.enabled("label:Send to the collector"));
  await app.type("label:Header name", "Authorization");
  await app.type("label:Header value", "Bearer secret");
  await app.press("label:Add header");
  await app.waitFor("text:authorization");
  expect(app.value("label:Header value")).toBe("");
  expect(app.texts().some((text) => text.includes("secret"))).toBe(false);
});

test("an address elsewhere warns that the saved headers go with the old one", async () => {
  const app = await open(FIXTURE, SIZE);
  const warning =
    "text:Saving this address removes the headers saved for the current one.";
  await saveAddress(app, "http://localhost:4318");
  await app.waitUntil(() => app.enabled("label:Send to the collector"));
  await app.type("label:Header name", "x-token");
  await app.type("label:Header value", "secret");
  await app.press("label:Add header");
  await app.waitFor("text:x-token");
  await app.type("label:Collector address", "/otlp");
  expect(app.shows(warning)).toBe(false);
  await app.clear("label:Collector address");
  await app.type("label:Collector address", "http://other.test:4318");
  expect(app.shows(warning)).toBe(true);
  await app.press("label:Save");
  await app.waitFor("text:x-token", { state: "gone" });
});

test("a header is not added while the address shown is not the saved one", async () => {
  const app = await open(FIXTURE, SIZE);
  await saveAddress(app, "http://localhost:4318");
  await app.waitUntil(() => app.enabled("label:Send to the collector"));
  await app.type("label:Header name", "x-token");
  await app.type("label:Header value", "secret");
  expect(app.enabled("label:Add header")).toBe(true);
  await app.clear("label:Collector address");
  await app.type("label:Collector address", "http://other.test:4318");
  expect(app.enabled("label:Add header")).toBe(false);
});

test("a test shows the collector's own answer", async () => {
  const app = await open(FIXTURE, SIZE);
  await saveAddress(app, "http://localhost:4318");
  await app.waitUntil(() => app.enabled("label:Send test"));
  await app.press("label:Send test");
  await app.waitFor("text:HTTP 401");
});

test("on a phone the log and a run open too", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:host started");
  await app.press("role:tab[Runs]");
  await app.waitFor("text:Bo");
  await app.press("text:Bo");
  await app.waitFor("text:Model sonnet");
});

test("a host without diagnostics asks to be updated", async () => {
  const app = await open(FIXTURE, at("old"));
  await app.waitFor("text:Update the host to see its logs and runs.");
});

test("the element picker is turned on in Tools", async () => {
  const app = await open(FIXTURE, SIZE);
  await app.press("label:Tools");
  expect(app.accessibility("label:Element picker")?.checked).toBe("false");
  await app.press("label:Element picker");
  await app.waitUntil(
    () => app.accessibility("label:Element picker")?.checked === "true",
  );
});

test("the element picker is there on a host without diagnostics", async () => {
  const app = await open(FIXTURE, at("old"));
  await app.waitFor("label:Element picker");
});
