// lalala v3: the chat holds still (Tim, 8 Dec: "there is still so much jumping around in the chat...
// when u click and start writing the whole chat history jumps to the top. when u send the message,
// everything jumps back down, u also have the loading spinner and when that is gone, the chat jumps
// again down").
// The list is anchored at its end. Every painted frame, this records where each message on screen
// is, through: a click into the composer, typing (the composer opens and grows a line at a time over
// the chat), clearing it, typing again, the send (the words on show at once, then T3's own copy of
// them), the spinner, the reply streaming in, and the spinner going. Rules:
//   - click, typing, clearing, spinner on, spinner off: no message moves at all (0 px);
//   - the send and the reply: a new message at the end may lift the chat to make room for it, only
//     upward, never down, never back and forth; the sent words never move once on show (until the
//     reply lifts them).
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome; the brain thread is a
// fixture (scripts/v3/fixture.mjs), a send goes to a stand-in harness. Desktop and phone.
// Run: node scripts/v3/steady.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
// Movement under this (px) is sub-pixel rounding, not a move.
const STILL = 0.5;

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

// A send goes to this stand-in: T3's own copy of the words (same message id) comes 450 ms later, as
// over a real link. Through the tab's harness or the app's send route alike.
const HARNESS = `globalThis.__testHarness = {
  send: async (input) => {
    globalThis.__sent = [...(globalThis.__sent ?? []), input];
    setTimeout(async () => {
      const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
      const { chatUserText } = await import("/src/voice/chatText.ts");
      const now = new Date().toISOString();
      applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "t3-" + input.message.messageId, type: "user_message", text: chatUserText(input.message.text), streaming: false, parentItemId: null, messageId: input.message.messageId, startedAt: input.createdAt, updatedAt: now, runId: "r-" + input.message.messageId, attachments: [] } } });
      globalThis.__echoed = true;
    }, 450);
  },
};
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith("/__lalala/t3/send") && init?.method === "POST") {
    await globalThis.__testHarness.send(JSON.parse(init.body));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(url, init);
};`;

// Every painted frame (read after the frame's ResizeObservers and paint, not in its rAF): each
// message row on screen, keyed by its place in the chat, with its top; the phase it fell in.
const RECORDER = `(() => {
  window.__frames = [];
  window.__phase = "rest";
  const t0 = performance.now();
  const after = new MessageChannel();
  after.port1.onmessage = () => read();
  const tick = () => after.port2.postMessage(0);
  const read = () => {
    const list = document.querySelector("[data-v3-list]");
    const lr = list.getBoundingClientRect();
    const rows = {};
    for (const row of document.querySelectorAll(".v3-msgs > .v3-row")) {
      const r = row.getBoundingClientRect();
      if (r.bottom <= lr.top || r.top >= lr.bottom || r.height === 0) continue;
      const m = row.querySelector("[data-v3-message]");
      rows[row.dataset.v3Idx] = { top: r.top, text: (m?.textContent ?? "").slice(0, 28) };
    }
    const w = document.querySelector("[data-v3-working]");
    window.__frames.push({ t: Math.round(performance.now() - t0), phase: window.__phase, rows, scrollTop: list.scrollTop, working: w ? w.getBoundingClientRect().top : null });
    if (!window.__stop) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

const bridge = (chrome, event) =>
  chrome.page(`(async () => { const { applyBridgeEvent } = await import("/src/t3/bridge.ts"); applyBridgeEvent(${JSON.stringify(event)}); })()`);

async function open(server, size) {
  const chrome = await launchChrome();
  const exceptions = [];
  chrome.on("Runtime.exceptionThrown", (params) =>
    exceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text),
  );
  await chrome.size(size.width, size.height, size.mobile);
  // The fixture is the brain thread: the app's real event stream would replace it with "not paired".
  await chrome.cdp("Network.enable");
  await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: HARNESS });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await chrome.page(seedSource({ turns: 40 }));
  await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
  // As in the chat between turns: no ask waiting, the brain idle, a finished message last.
  await chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: { ...s.shell, active: false }, rows: s.rows.filter((r) => !r.item.streaming), context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } }); })()`);
  await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
  await sleep(800);
  return { chrome, exceptions };
}

const key = (chrome, k) => chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 8 }).then(() => chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 8 }));

/** Every frame-to-frame move of a message that was on screen in both frames, per phase. */
function moves(frames) {
  const out = [];
  for (let i = 1; i < frames.length; i += 1) {
    const a = frames[i - 1];
    const b = frames[i];
    for (const [idx, row] of Object.entries(b.rows)) {
      const was = a.rows[idx];
      if (!was) continue;
      // A row that now holds another message (an index reused) is not a move.
      if (was.text !== row.text && !(b.phase === "send" || b.phase === "reply")) continue;
      const d = row.top - was.top;
      if (Math.abs(d) > STILL) out.push({ t: b.t, phase: b.phase, idx: Number(idx), d: Math.round(d * 10) / 10 });
    }
  }
  return out;
}

const summary = (list) =>
  list
    .slice(0, 8)
    .map((m) => `${m.phase}@${m.t}ms #${m.idx} ${m.d > 0 ? "+" : ""}${m.d}px`)
    .join(", ");

async function run(server, size, again = false) {
  console.log(`\n${size.name} (${size.width}×${size.height})${again ? ", again" : ""}`);
  const { chrome, exceptions } = await open(server, size);
  try {
    await chrome.page(`window.__steadyPage = true`);
    await chrome.page(RECORDER);
    await sleep(300);
    const phase = (name) => chrome.page(`window.__phase = ${JSON.stringify(name)}`);

    // ── a click into the composer ──
    await phase("click");
    await chrome.click("[data-v3-composer] textarea");
    await sleep(400);

    // ── typing: the first character opens the card, then a line at a time ──
    await phase("type");
    await chrome.cdp("Input.insertText", { text: "h" });
    await sleep(200);
    await chrome.cdp("Input.insertText", { text: "ow does the chat hold still" });
    await sleep(150);
    for (let i = 2; i <= 7; i += 1) {
      await chrome.cdp("Input.insertText", { text: `\nline ${i} of it` });
      await sleep(120);
    }
    await sleep(300);
    await chrome.screenshot(NodePath.join(SHOTS, `steady-${size.name}-typing.png`));

    // ── cleared, then typed again ──
    await phase("clear");
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").select()`);
    await key(chrome, "Backspace");
    await sleep(300);
    await phase("type");
    await chrome.cdp("Input.insertText", { text: "Does the chat hold still now?" });
    await sleep(120);
    await chrome.cdp("Input.insertText", { text: "\nAnd on a second line too" });
    await sleep(400);

    // ── the send: the words on show at once, T3's own copy 450 ms later ──
    await phase("send");
    if (size.mobile) await chrome.click("[data-v3-composer] .v3-send");
    else await key(chrome, "Enter");
    await chrome.until(`globalThis.__echoed === true`, "T3's copy of the words", 5_000);
    await sleep(600);
    const sentGap = await chrome.page(`(() => {
      const m = [...document.querySelectorAll(".v3-msgs > .v3-row [data-v3-message]")].at(-1);
      const box = document.querySelector("[data-v3-composer-box]").getBoundingClientRect();
      return { gap: Math.round(box.top - m.getBoundingClientRect().bottom), text: m.textContent.slice(0, 30) };
    })()`);
    await chrome.screenshot(NodePath.join(SHOTS, `steady-${size.name}-sent.png`));

    // ── the spinner: the brain's turn starts ──
    await phase("spinner-on");
    await bridge(chrome, { type: "active", value: true, since: Date.now() });
    await sleep(1_300);
    await chrome.screenshot(NodePath.join(SHOTS, `steady-${size.name}-spinner.png`));

    // ── the reply streams in, then is done ──
    await phase("reply");
    const at = new Date().toISOString();
    // Markdown as the brain writes it: a list and bold coming in half-written, drawn finished.
    const full = "Yes. The chat is anchored at its end, so typing, sending and the spinner move nothing on screen.\n- **Typing:** nothing moves\n- **Sending:** the chat lifts once\n  - only upward\n\nOnly a new message lifts it, once.";
    const words = ["Yes.", "Yes. The chat is anchored at its end", "Yes. The chat is anchored at its end, so typing, sending and the spinner move nothing on screen.\n- **Typ", full.slice(0, full.indexOf("  - only")), full.slice(0, full.indexOf("\n\nOnly")), full];
    for (let i = 0; i < words.length; i += 1) {
      await bridge(chrome, { type: "row", row: { visibility: "local", item: { id: "a-steady", type: "assistant_message", text: words[i], streaming: i < words.length - 1, parentItemId: null, startedAt: at, updatedAt: new Date().toISOString(), runId: "r-steady" } } });
      await sleep(250);
    }
    await sleep(500);

    // ── the spinner goes: the turn ends ──
    await phase("spinner-off");
    await bridge(chrome, { type: "active", value: false });
    await sleep(800);
    await chrome.screenshot(NodePath.join(SHOTS, `steady-${size.name}-done.png`));

    const frames = await chrome.page(`(() => { window.__stop = true; return window.__frames; })()`);
    if (!Array.isArray(frames)) throw new Error("the recording is gone");
    const all = moves(frames);
    const of = (name) => all.filter((m) => m.phase === name);
    const counted = (name) => frames.filter((f) => f.phase === name).length;
    // The sent words' row: the one holding them in the last frame.
    const sentIdx = Number(Object.entries(frames.filter((f) => f.phase === "send").at(-1).rows).find(([, row]) => /Does the chat hold still/.test(row.text))?.[0] ?? -1);
    const still = (name, what) => check(of(name).length === 0, `${what}: no message moves (${counted(name)} frames${of(name).length ? `; ${summary(of(name))}` : ""})`);

    still("click", "a click into the composer");
    still("type", "typing, the composer opening and growing to 7 lines");
    still("clear", "clearing the composer");
    const sendDown = of("send").filter((m) => m.d > 0);
    const sendSteps = new Set(of("send").filter((m) => m.idx !== sentIdx).map((m) => m.t));
    check(sendDown.length === 0, `the send: nothing moves down (${counted("send")} frames${sendDown.length ? `; ${summary(sendDown)}` : ""})`);
    check(sendSteps.size <= 1, `the send: the chat lifts at most once, to make room for the words (${sendSteps.size} steps${sendSteps.size > 1 ? `; ${summary(of("send"))}` : ""})`);
    const sentFrames = frames.filter((f) => f.phase === "send" && f.rows[sentIdx]);
    const sentFirst = sentFrames.findIndex((f) => f.rows[sentIdx]);
    const sentMoves = of("send").filter((m) => m.idx === sentIdx && m.t > (sentFrames[sentFirst]?.t ?? 0));
    check(sentFrames.length > 0 && sentMoves.length === 0, `the sent words never move once on show, through T3's copy (${sentMoves.length ? summary(sentMoves) : "still"})`);
    const vanished = sentFrames.length > 0 && frames.filter((f) => f.phase === "send" && f.t >= sentFrames[0].t).some((f) => !f.rows[sentIdx]);
    check(!vanished, "the sent words never leave the chat (on show → T3's copy)");
    check(/Does the chat hold still/.test(sentGap.text) && sentGap.gap >= 0 && sentGap.gap <= 48, `after the send: the words sit right above the composer, no blank room under them (${sentGap.gap} px)`);
    still("spinner-on", "the spinner coming on");
    const spinnerSeen = frames.some((f) => f.phase === "spinner-on" && f.working !== null);
    check(spinnerSeen, "the spinner shows while the turn runs");
    const replyDown = of("reply").filter((m) => m.d > 0);
    check(replyDown.length === 0, `the reply arriving: nothing moves down, only up to make room (${of("reply").length} lifts${replyDown.length ? `; ${summary(replyDown)}` : ""})`);
    still("spinner-off", "the spinner going");
    const end = await chrome.page(`(() => {
      const list = document.querySelector("[data-v3-list]");
      const box = document.querySelector("[data-v3-composer-box]").getBoundingClientRect();
      const m = [...document.querySelectorAll(".v3-msgs > .v3-row [data-v3-message]")].at(-1);
      const r = m.getBoundingClientRect();
      return { atEnd: list.scrollHeight - list.scrollTop - list.clientHeight, bottom: r.bottom, boxTop: box.top, text: m.textContent.slice(0, 40) };
    })()`);
    check(end.atEnd <= 2 && end.bottom <= end.boxTop + 0.5 && /anchored at its end/.test(end.text), `at the end the reply shows whole above the composer (${JSON.stringify(end)})`);
    check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
  } catch (error) {
    // A first run on a cold checkout: Vite optimizes a dependency it just met and reloads the page
    // under the test, so the recording is gone. Once more on the now warm server; twice is a failure.
    const reloaded = !(await chrome.page(`window.__steadyPage === true`).catch(() => false));
    if (reloaded && !again) {
      console.log(`       (the page reloaded under the test, Vite warming up: ${String(error.message).slice(0, 80)})`);
      return "reloaded";
    }
    throw error;
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root);
try {
  for (const size of [
    { name: "desktop", width: 1280, height: 800, mobile: false },
    { name: "phone", width: 393, height: 852, mobile: true },
  ]) {
    if ((await run(server, size)) === "reloaded") await run(server, size, true);
  }
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.log(`\nsteady: ${failures.length} failed`);
  process.exit(1);
}
console.log("\nsteady: all checks passed");
