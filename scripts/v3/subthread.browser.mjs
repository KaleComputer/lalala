// lalala v3: talking with another thread than the brain (Tim, 16 Dec: "open a thread to talk with it
// directly ... using the same layout we have here for our main chat, but somehow being in the sub chat.
// i can access this by saying or by going to the agents view").
// - A tap on an agent (Agents tab) opens its thread in the chat: the main chat's layout with its
//   messages, its name and state on top with the way back; typed words go to that thread, never the brain.
// - The brain's `[open thread: <id>]` opens a thread the same way; the tag is never shown.
// - "back to brain" (typed or said) and the back button bring the brain's chat back; nothing is sent.
// - In a call: the top bar names the thread over the call, the words go to it, its replies are spoken
//   (and what it said before the switch is not), the brain's are not until "back to brain", then they are.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake microphone;
// the brain and the agents' threads are fixtures in the page (scripts/v3/fixture.mjs + the stand-ins below).
// Run: node scripts/v3/subthread.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { beforeLoadSource, fleetSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
NodeFS.mkdirSync(SHOTS, { recursive: true });

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

/** Before the page loads: T3's threads as stand-ins of the tab's harness (watchThread, sendToThread, send). */
const THREADS = `(() => {
  const iso = (ms) => new Date(ms).toISOString();
  const T = (globalThis.__threads = {});
  const thread = (id) => {
    if (T[id]) return T[id];
    const at = Date.now() - 5 * 60_000;
    T[id] = {
      title: id === "f-build" ? "Pricing page · builder" : "Thread " + id,
      active: false,
      rows: [
        { visibility: "local", item: { id: id + "-u0", type: "user_message", text: "Build the pricing page for " + id, streaming: false, parentItemId: null, messageId: id + "-m0", startedAt: iso(at), updatedAt: iso(at), runId: id + "-r0", attachments: [] } },
        { visibility: "local", item: { id: id + "-a0", type: "assistant_message", text: "Earlier reply from " + id + ": the layout is in place.", streaming: false, parentItemId: null, startedAt: iso(at + 20_000), updatedAt: iso(at + 25_000), runId: id + "-r0" } },
      ],
      tell: null,
    };
    return T[id];
  };
  globalThis.__thread = thread;
  globalThis.__reply = (id, text) => {
    const t = thread(id);
    const now = iso(Date.now());
    t.rows.push({ visibility: "local", item: { id: id + "-a" + t.rows.length, type: "assistant_message", text, streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: id + "-r" + t.rows.length } });
    t.tell?.();
  };
  globalThis.__testHarness = {
    send: async (input) => {
      (globalThis.__sent ??= []).push(input);
      return { ok: true };
    },
    watchThread(id, listener) {
      const t = thread(id);
      t.tell = () => listener({ id, title: t.title, active: t.active, rows: [...t.rows], error: null });
      (globalThis.__watched ??= []).push(id);
      setTimeout(() => t.tell?.(), 30);
      return () => {
        t.tell = null;
      };
    },
    async sendToThread(id, text, messageId) {
      (globalThis.__threadSent ??= []).push({ id, text, messageId: messageId ?? null });
      const t = thread(id);
      const now = iso(Date.now());
      t.rows.push({ visibility: "local", item: { id: id + "-u" + t.rows.length, type: "user_message", text, streaming: false, parentItemId: null, messageId: messageId ?? null, startedAt: now, updatedAt: now, runId: id + "-r" + t.rows.length, attachments: [] } });
      t.tell?.();
    },
  };
})();`;

/** A new brain reply on the bridge, as T3 streams it. */
const brainSays = (id, text) => `(async () => {
  const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
  const now = new Date().toISOString();
  applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: ${JSON.stringify(id)}, type: "assistant_message", text: ${JSON.stringify(text)}, streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: "run-" + ${JSON.stringify(id)} } } });
})()`;

const chatText = `[...document.querySelectorAll("[data-v3-chat] [data-v3-message]")].map((m) => m.innerText).join("\\n")`;
const openId = `document.querySelector("[data-v3-subthread]")?.dataset.v3Subthread ?? null`;

async function type(chrome, text) {
  await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
  await chrome.cdp("Input.insertText", { text });
  await sleep(100);
  await chrome.page(`document.querySelector("[data-v3-composer] .v3-send").click()`);
}

async function boot(chrome, server) {
  await chrome.size(393, 852, true);
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: THREADS });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await chrome.page(seedSource({ turns: 4 }));
  await chrome.page(fleetSource());
  await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 4`, "the brain's chat");
}

const server = await startServer(root);
try {
  // ── no call: the Agents tab, the brain's tag, typing, back ──
  console.log("\nchat (phone 393×852)");
  let chrome = await launchChrome();
  try {
    await boot(chrome, server);
    check(/Answer 0/.test(await chrome.page(chatText)), "the brain's chat to start with");

    await chrome.click("[data-v3-tab='agents']");
    await chrome.until(`!!document.querySelector('[data-v3-run="f-build"]')`, "the agents");
    await chrome.page(`document.querySelector('[data-v3-run="f-build"]').click()`);
    await chrome.until(`${openId} === "f-build" && /Earlier reply from f-build/.test(${chatText})`, "the agent's thread in the chat", 5_000).catch(() => {});
    const opened = await chrome.page(`({
      id: ${openId},
      tab: document.querySelector("[data-v3-tab][data-on]")?.dataset.v3Tab ?? null,
      title: document.querySelector("[data-v3-subthread-title]")?.innerText.replace(/\\s+/g, " ") ?? "",
      text: ${chatText},
      layout: !!document.querySelector("[data-v3-chat] [data-v3-list]") && !!document.querySelector("[data-v3-chat] [data-v3-composer] textarea") && !!document.querySelector("[data-v3-chat] [data-v3-message='user']") && !!document.querySelector("[data-v3-chat] [data-v3-message='assistant']"),
      back: !!document.querySelector("[data-v3-subthread-back]"),
      brand: !!document.querySelector("[data-v3-brand]"),
    })`);
    check(opened.id === "f-build" && opened.tab === "chat", `a tap on an agent opens its thread in the chat tab (${opened.id}, ${opened.tab})`);
    check(/Pricing page · builder/.test(opened.title) && /working/i.test(opened.title), `the top bar names the thread and its state (${opened.title})`);
    check(opened.back && !opened.brand, "the way back sits where lalala's mark was");
    check(opened.layout, "the main chat's layout: the same list, plates and composer");
    check(/Earlier reply from f-build/.test(opened.text) && !/Answer 0/.test(opened.text), "it shows the thread's messages, not the brain's");
    await chrome.screenshot(NodePath.join(SHOTS, "subthread-phone.png"));

    await type(chrome, "make the header blue");
    await chrome.until(`(globalThis.__threadSent ?? []).length > 0`, "the words to the thread", 5_000).catch(() => {});
    const sent = await chrome.page(`({ thread: globalThis.__threadSent ?? [], brain: (globalThis.__sent ?? []).length })`);
    check(sent.thread.length === 1 && sent.thread[0].id === "f-build" && sent.thread[0].text === "make the header blue", `typed words go to that thread (${JSON.stringify(sent.thread)})`);
    check(sent.brain === 0, "and never to the brain");
    await chrome.page(`globalThis.__reply("f-build", "The header is blue now.")`);
    await chrome.until(`/The header is blue now/.test(${chatText})`, "the thread's reply", 5_000).catch(() => {});
    check(/make the header blue/.test(await chrome.page(chatText)) && /The header is blue now/.test(await chrome.page(chatText)), "the words and the thread's reply show in the chat");

    await type(chrome, "Back to the brain.");
    await chrome.until(`${openId} === null`, "the brain's chat again", 5_000).catch(() => {});
    const back = await chrome.page(`({ id: ${openId}, text: ${chatText}, brand: !!document.querySelector("[data-v3-brand]"), sent: (globalThis.__threadSent ?? []).length, brain: (globalThis.__sent ?? []).length })`);
    check(back.id === null && back.brand && /Answer 0/.test(back.text) && !/blue/.test(back.text), "typing \"back to the brain\" brings the brain's chat back");
    check(back.sent === 1 && back.brain === 0, "and sends nothing anywhere");

    await chrome.page(brainSays("open1", "[open thread: f-r1] Opening the reviewer's thread."));
    await chrome.until(`${openId} === "f-r1"`, "the brain's tag opening a thread", 5_000).catch(() => {});
    check((await chrome.page(openId)) === "f-r1", "the brain's [open thread: …] opens that thread in the chat");
    await chrome.until(`/Earlier reply from f-r1/.test(${chatText})`, "its messages", 5_000).catch(() => {});
    check(/Earlier reply from f-r1/.test(await chrome.page(chatText)), "with its messages");
    await chrome.page(`document.querySelector("[data-v3-subthread-back]").click()`);
    await chrome.until(`${openId} === null`, "back", 5_000).catch(() => {});
    const tagged = await chrome.page(chatText);
    check((await chrome.page(openId)) === null && /Opening the reviewer's thread/.test(tagged) && !/\[open thread/.test(tagged), "the back button brings the brain back; the tag itself is never shown");

    // A reload never opens a thread from the brain's history.
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat after a reload");
    // The reload's first snapshot of the brain already holds a reply with the tag (30 s old).
    await chrome.page(`(async () => {
      const config = await fetch("/__lalala/config").then((r) => r.json());
      const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
      const old = new Date(Date.now() - 30_000).toISOString();
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: config.workspaceRoot, shell: { id: "brain-test", projectId: "standalone-project", title: "brain", createdAt: old, runtimeMode: "full-access", interactionMode: "default", active: false }, rows: [{ visibility: "local", item: { id: "old-open", type: "assistant_message", text: "[open thread: f-r2] Opening it.", streaming: false, parentItemId: null, startedAt: old, updatedAt: old, runId: "ro" } }], context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`/Opening it/.test(${chatText})`, "the reloaded chat", 5_000).catch(() => {});
    await sleep(600);
    check((await chrome.page(openId)) === null, "a tag already in the history never opens a thread");
  } finally {
    await chrome.close();
  }

  // ── in a call: words to the thread, its replies spoken, the brain's held until back ──
  console.log("\ncall (phone 393×852)");
  chrome = await launchChrome({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  try {
    await boot(chrome, server);
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call screen", 20_000);
    await chrome.until(`document.querySelector("[data-lalala-presence]")?.dataset.voiceState !== "off" || document.querySelector("[data-v3-call]")?.hasAttribute("data-live")`, "the call running", 20_000).catch(() => {});
    await sleep(1_500);
    await chrome.page(brainSays("open2", "[open thread: f-build] Opening it."));
    await chrome.until(`${openId} === "f-build"`, "the thread opened in the call", 5_000).catch(() => {});
    const over = await chrome.page(`(() => {
      const pill = document.querySelector("[data-v3-top] [data-v3-subthread]");
      const r = pill?.getBoundingClientRect();
      return { id: ${openId}, call: !!document.querySelector("[data-v3-incall]"), shown: !!r && r.width > 0 && r.height > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[data-v3-subthread]") !== null };
    })()`);
    check(over.id === "f-build" && over.call && over.shown, `in a call the brain's tag opens the thread and the top bar names it over the call screen (${JSON.stringify(over)})`);
    await chrome.screenshot(NodePath.join(SHOTS, "subthread-phone-call.png"));
    // Down to the chat (the call goes on) to type: typed words in a call go the same way as spoken ones.
    await chrome.click("[data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]")`, "the chat under the call", 5_000).catch(() => {});
    await type(chrome, "is the build green");
    await chrome.until(`(globalThis.__threadSent ?? []).some((s) => s.text === "is the build green")`, "the call's words to the thread", 10_000).catch(() => {});
    const callSent = await chrome.page(`({ thread: globalThis.__threadSent ?? [], brain: (globalThis.__sent ?? []).map((s) => s.message?.text ?? "") })`);
    const word = callSent.thread.find((s) => s.text === "is the build green");
    check(word !== undefined && word.id === "f-build" && typeof word.messageId === "string", `in a call the words go to the open thread, as they are (${JSON.stringify(word)})`);
    check(!callSent.brain.some((t) => /build green/.test(t)), "never to the brain");
    await sleep(300);
    await chrome.page(`globalThis.__reply("f-build", "Yes, the build is green.")`);
    await chrome.page(brainSays("brain-mid", "[new topic] Beta lead: the release went out."));
    await sleep(2_500);
    await type(chrome, "back to brain");
    await chrome.until(`${openId} === null`, "back with the brain", 10_000).catch(() => {});
    check((await chrome.page(openId)) === null, "saying \"back to brain\" in the call closes the thread");
    await sleep(3_500);
    const after = await chrome.page(`({ thread: (globalThis.__threadSent ?? []).map((s) => s.text), brain: (globalThis.__sent ?? []).map((s) => s.message?.text ?? "") })`);
    check(!after.thread.includes("back to brain") && !after.brain.some((t) => /back to brain/i.test(t)), "\"back to brain\" itself goes nowhere");
    await chrome.click("[data-v3-call]").catch(() => {});
  } finally {
    await chrome.close();
  }
  // The call's log (the page sends it to this lalala): what was spoken, and when.
  await sleep(1_000);
  const logs = NodePath.join(server.temp, "logs");
  const lines = (NodeFS.existsSync(logs) ? NodeFS.readdirSync(logs) : [])
    .filter((f) => f.startsWith("sessions-"))
    .flatMap((f) => NodeFS.readFileSync(NodePath.join(logs, f), "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const spoken = lines.filter((e) => e.type === "sentence").map((e) => e.text);
  const at = (pred) => lines.findIndex(pred);
  const greenAt = at((e) => e.type === "sentence" && /build is green/.test(e.text));
  const closeAt = at((e) => e.type === "thread.close" && e.via === "voice");
  const releaseAt = at((e) => e.type === "sentence" && /release went out/.test(e.text));
  check(greenAt >= 0, `the open thread's reply is spoken (${JSON.stringify(spoken)})`);
  check(!spoken.some((t) => /Earlier reply from f-build/.test(t)), "what it said before it opened is not");
  check(closeAt >= 0, "the log has the thread closed by voice");
  check(releaseAt > closeAt && closeAt > greenAt, `the brain's result waits until back with the brain, then plays (thread ${greenAt}, back ${closeAt}, brain ${releaseAt})`);
  check(!spoken.some((t) => /open thread/i.test(t)), "the tag is never spoken");
} finally {
  server.stop();
}
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
