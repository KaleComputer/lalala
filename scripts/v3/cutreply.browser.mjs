// lalala v3: another thread's message stops the brain's reply mid-sentence and the brain writes it
// again (29 Dec, run 6106: the incomplete message stayed visible). In a call with a fake microphone, the run plays event by event into the page:
// - the chat ends with each update once, whole, also after a reload onto the same thread;
// - the voice is given each sentence once and never the half one;
// - a topic the user talked over isn't taken up again by its restart; a reply they stopped stays.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome.
// Run: node scripts/v3/cutreply.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import "./resolve.mjs";

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EVENTS, HALF, OTHER, SNAPSHOT, WHOLE } from "../cut-reply/run6106.mjs";
import { beforeLoadSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const { slim } = await import("../../vite/t3bridge.mjs");
const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
NodeFS.mkdirSync(SHOTS, { recursive: true });

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};
const words = (text) => text.replace("[new topic] ", "");
const count = (texts, text) => texts.filter((entry) => entry.includes(text)).length;

/** The run's items as the bridge sends them, moved from 29 Dec to now. */
const START = Date.parse(SNAPSHOT[0].startedAt);
const moved = (items, from, run = "r") =>
  items.map((item) => {
    const time = (iso) => new Date(from + Date.parse(iso) - START).toISOString();
    const row = slim("local", { ...item, startedAt: time(item.startedAt), updatedAt: time(item.updatedAt) }, new Map());
    return { ...row, item: { ...row.item, id: `${run}-${item.id}`, runId: run } };
  });

const hello = (rows) => `(async () => {
  const config = await fetch("/__lalala/config").then((r) => r.json());
  const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
  applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: config.workspaceRoot, shell: { id: "brain-test", projectId: "standalone-project", title: "brain", createdAt: new Date(Date.now() - 3600_000).toISOString(), runtimeMode: "full-access", interactionMode: "default", active: true }, rows: ${JSON.stringify(rows)}, context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } });
})()`;
const say = (row) => `import("/src/t3/bridge.ts").then(({ applyBridgeEvent }) => applyBridgeEvent({ type: "row", row: ${JSON.stringify(row)} }))`;
// What the voice took: speak() gives back the sentence, or "" when nothing of it will play.
const LISTEN = `import("/src/voice/speech.ts").then(({ VoiceSession }) => {
  globalThis.__spoken = [];
  const speak = VoiceSession.prototype.speak;
  VoiceSession.prototype.speak = function (...args) {
    globalThis.__session = this;
    const taken = speak.apply(this, args);
    globalThis.__spoken.push({ asked: args[0].trim(), taken, part: args[3] ?? null });
    return taken;
  };
})`;
const CHAT = `document.querySelector("[data-v3-chat]")?.innerText ?? document.body.innerText`;

const server = await startServer(root);
const chrome = await launchChrome({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const open = async () => {
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
};
try {
  await chrome.size(1200, 1000, false);
  await chrome.cdp("Network.enable");
  await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await open();
  await chrome.page(hello([]));
  await chrome.page(LISTEN);
  await chrome.click("[data-v3-call]");
  await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call screen", 20_000);
  await sleep(2_500);

  console.log("\nrun 6106 in a call");
  const live = Date.now();
  for (const row of moved(EVENTS, live, "r1")) {
    await chrome.page(say(row));
    await sleep(120);
  }
  await sleep(500);
  const spoken = await chrome.page(`globalThis.__spoken`);
  const asked = spoken.map(({ asked: text }) => text);
  const sentences = [WHOLE, OTHER].flatMap((text) => words(text).split(/(?<=\.) /));
  for (const sentence of sentences) check(count(asked, sentence) === 1, `said once: "${sentence}" (${count(asked, sentence)})`);
  check(!asked.some((text) => /The biggest/.test(text)), "the half sentence is never said");
  check(asked.length === sentences.length, `nothing else is said (${JSON.stringify(asked)})`);
  const docs = spoken.filter(({ asked: text }) => sentences.slice(0, 2).includes(text));
  check(docs.length === 2 && docs[0].part === docs[1].part, `the restart goes on in the same update (${docs.map(({ part }) => part).join(", ")})`);

  console.log("\nthe user talks over an update that is then cut off and written again");
  await chrome.page(`(() => { globalThis.__spoken.length = 0; globalThis.__session.topics.clear(); globalThis.__session.player?.stop?.("test"); globalThis.__session.onAir = []; })()`);
  const over = moved(EVENTS, Date.now(), "r2");
  for (const row of over.slice(0, 5)) {
    await chrome.page(say(row));
    await sleep(120);
  }
  const part = await chrome.page(`globalThis.__spoken.at(-1)?.part ?? null`);
  // Their voice over it: the page's own barge-in (stopForTim) marks the part they cut.
  await chrome.page(`(() => { const s = globalThis.__session; const line = globalThis.__spoken.at(-1); s.onAir = [{ text: line.taken, part: line.part, topic: undefined, switching: true }]; s.noteUnheard([{ text: line.taken, part: line.part }]); })()`);
  for (const row of over.slice(5, 9)) {
    await chrome.page(say(row));
    await sleep(120);
  }
  await sleep(300);
  const after = await chrome.page(`globalThis.__spoken`);
  const rest = after.filter(({ asked: text }) => text === sentences[1]);
  check(part !== null && rest.length === 1 && rest[0].part === part && rest[0].taken === "", `its restart stays silent (${JSON.stringify(rest)})`);

  console.log("\nthe chat");
  await chrome.click("[data-v3-call]").catch(() => {});
  await sleep(800);
  const once = async (when) => {
    const text = (await chrome.page(CHAT)).replace(/\s+/g, " ");
    const times = (needle) => text.split(needle).length - 1;
    check(times(words(WHOLE)) === 1, `${when}: the first update once, whole (${times(words(WHOLE))})`);
    check(times(words(OTHER)) === 1, `${when}: the other update once (${times(words(OTHER))})`);
    check(times("The biggest") === 0, `${when}: no half one`);
  };
  const now = Date.now() - 120_000;
  await chrome.page(hello([]));
  await chrome.page(`(async () => { ${moved(EVENTS, now, "r3").map((row) => `await ${say(row)};`).join("\n")} })()`);
  await sleep(500);
  await once("live");
  await chrome.screenshot(NodePath.join(SHOTS, "cutreply-live.png"));
  await open();
  await chrome.page(hello(moved(SNAPSHOT, now, "r3")));
  await sleep(700);
  await once("after a reload");
  await chrome.screenshot(NodePath.join(SHOTS, "cutreply-reload.png"));

  // Stopped by the user: the run ends with the half, nothing outside came in.
  await chrome.page(hello(moved(SNAPSHOT.slice(0, 2), now, "r4")));
  // Waited for, not read after a fixed pause: a busy computer draws it late. It must also stay.
  const half = `(${CHAT}).includes(${JSON.stringify(words(HALF))})`;
  const came = await chrome.until(half, "the stopped reply", 10_000).then(() => true, (error) => console.log(String(error)));
  await sleep(500);
  check(came === true && (await chrome.page(half)), "a reply the user stopped stays");
} finally {
  await chrome.close();
  server.stop();
}
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
