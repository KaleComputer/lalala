// lalala v3 polish (8 Dec): what Tim saw on lalala.talk and the app.
//   1. Typing moves nothing (Tim, 8 Dec: "when u click and start writing the whole chat history jumps"):
//      the composer opens over the chat, and the list's end keeps its room, so scrolling down shows the
//      last message whole above it. (scripts/v3/steady.browser.mjs checks every frame.)
//   2. Sending doesn't shake the chat: no layout shift and the new message never moves back and forth,
//      through the optimistic copy and its swap for T3's own row.
//   3. The call has no mark and no clock in its middle (Tim, 8 Dec: the top bar's pill has the time).
//   4. lalala's mark top left, the one Settings top right left of the call, one top bar for the chat and the call: no chat button in the call's
//      corner, and switching chat ↔ call moves no top-bar button.
//   5. A big screen keeps the chat column and composer capped and centered.
//   6. In a call, the top-right call button is a calm pill with the call's ticking time (Tim's pick:
//      no end button, no animation); it opens the call, and on the call screen takes it down again.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake microphone;
// the brain thread is a fixture (scripts/v3/fixture.mjs), a send goes to a stand-in harness.
// Run: node scripts/v3/polish.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const ONLY = process.env.LALALA_V3_ONLY ?? "";

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

// A send goes to this stand-in: it takes the turn at once, and T3's own copy of the words (the row
// with the same message id) comes 450 ms later, as over a real link. Through the tab's harness or the
// app's send route alike.
const HARNESS = `globalThis.__testHarness = {
  send: async (input) => {
    globalThis.__sent = [...(globalThis.__sent ?? []), input];
    setTimeout(async () => {
      const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
      // As the browser harness hands T3's rows to the chat: the user's words without the page's tags.
      const { chatUserText } = await import("/src/voice/chatText.ts");
      const now = new Date().toISOString();
      applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "t3-" + input.message.messageId, type: "user_message", text: chatUserText(input.message.text), streaming: false, parentItemId: null, messageId: input.message.messageId, startedAt: input.createdAt, updatedAt: now, runId: "r-" + input.message.messageId, attachments: [] } } });
    }, 450);
  },
};
// The app's own send route (when the tab has no harness): the same stand-in, never a real T3.
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith("/__lalala/t3/send") && init?.method === "POST") {
    await globalThis.__testHarness.send(JSON.parse(init.body));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(url, init);
};`;

async function open(size, { call = false } = {}) {
  const chrome = await launchChrome({
    args: call ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] : [],
  });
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
  // As in the chat: no card waiting, a finished message is the last thing.
  await chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows.filter((r) => !r.item.streaming), context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } }); })()`);
  await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
  await sleep(600);
  return { chrome, exceptions };
}

// The last message's own box (its time line included) against the composer's top.
const LAST = `(() => {
  const list = document.querySelector("[data-v3-list]");
  const box = document.querySelector("[data-v3-composer-box]");
  const m = [...document.querySelectorAll(".v3-msgs > .v3-row [data-v3-message]")].at(-1);
  const r = m.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  return { lastBottom: r.bottom, lastTop: r.top, boxTop: b.top, atEnd: list.scrollHeight - list.scrollTop - list.clientHeight, text: m.textContent.slice(0, 200) };
})()`;

async function typing(size) {
  console.log(`\n1+2. typing and sending, ${size.name} (${size.width}×${size.height})`);
  const { chrome, exceptions } = await open(size);
  try {
    const rest = await chrome.page(LAST);
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await chrome.cdp("Input.insertText", { text: "the first line of a longer message" });
    await sleep(120);
    await chrome.cdp("Input.insertText", { text: "\nthe second line" });
    await sleep(120);
    await chrome.cdp("Input.insertText", { text: "\nthe third line, and a little more" });
    await sleep(400);
    const open3 = await chrome.page(LAST);
    check(
      Math.abs(open3.lastTop - rest.lastTop) <= 0.5,
      `3 lines typed: the chat hasn't moved (${rest.lastTop.toFixed(1)} → ${open3.lastTop.toFixed(1)})`,
    );
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-typing.png`));
    // More lines: the composer grows a line at a time over the chat.
    for (let i = 4; i <= 7; i += 1) {
      await chrome.cdp("Input.insertText", { text: `\nline ${i} of it` });
      await sleep(150);
    }
    await sleep(300);
    const open7 = await chrome.page(LAST);
    check(
      Math.abs(open7.lastTop - rest.lastTop) <= 0.5,
      `7 lines typed: the chat still hasn't moved (${rest.lastTop.toFixed(1)} → ${open7.lastTop.toFixed(1)})`,
    );
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-typing7.png`));
    // Read up, then back down by scrolling: the end still shows the last message whole.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollTop - 600; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(200);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(300);
    const scrolled = await chrome.page(LAST);
    check(scrolled.lastBottom <= scrolled.boxTop + 0.5, `scrolled back down: the list shows it whole (${scrolled.lastBottom.toFixed(1)} ≤ ${scrolled.boxTop.toFixed(1)})`);

    // ── send: watch for 1.5 s ──
    await chrome.page(`(() => {
      window.__shifts = [];
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__shifts.push({ value: e.value, recent: e.hadRecentInput, t: e.startTime, sources: (e.sources ?? []).map((s) => s.node?.className ?? s.node?.nodeName ?? "?").slice(0, 4) }); }).observe({ type: "layout-shift" });
      window.__frames = [];
      const t0 = performance.now();
      // Each frame as painted: read after the frame (its ResizeObservers and paint), not in its rAF.
      const after = new MessageChannel();
      after.port1.onmessage = () => read();
      const tick = () => after.port2.postMessage(0);
      const read = () => {
        const msgs = [...document.querySelectorAll(".v3-msgs > .v3-row [data-v3-message='user']")];
        const mine = msgs.filter((m) => /line 7 of it/.test(m.textContent)).at(-1);
        const box = document.querySelector("[data-v3-composer-box]").getBoundingClientRect();
        window.__frames.push({ t: performance.now() - t0, mine: mine ? mine.getBoundingClientRect().top : null, bottom: mine ? mine.getBoundingClientRect().bottom : null, box: box.top, pending: mine?.dataset.pending ?? null });
        if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);
    await sleep(50);
    if (size.mobile) await chrome.click("[data-v3-composer] .v3-send");
    else {
      await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    }
    await sleep(1700);
    const sent = await chrome.page(`({ sent: (globalThis.__sent ?? []).length, frames: window.__frames, shifts: window.__shifts })`);
    check(sent.sent === 1, `the words went to the harness once (${sent.sent})`);
    const seen = sent.frames.filter((f) => f.mine !== null);
    const gaps = sent.frames.findIndex((f) => f.mine !== null);
    const vanished = seen.length > 0 && sent.frames.slice(gaps).some((f) => f.mine === null);
    const moves = [];
    for (let i = 1; i < seen.length; i += 1) {
      const d = seen[i].mine - seen[i - 1].mine;
      if (Math.abs(d) > 0.5) moves.push(Math.round(d));
    }
    const unasked = sent.shifts.filter((s) => !s.recent);
    check(!vanished, `the new message never leaves the chat (optimistic → T3's copy)`);
    check(moves.length <= 1, `the new message moves at most once (${moves.join(", ") || "never"})`);
    check(unasked.length === 0, `no layout shift without input (${JSON.stringify(unasked).slice(0, 300)})`);
    const final = await chrome.page(LAST);
    check(final.lastBottom <= final.boxTop + 0.5 && final.atEnd <= 2 && /the first line of a longer message/.test(final.text), `after the send: the message sits whole above the composer, at the end (${JSON.stringify(final)})`);
    const pendings = [...new Set(seen.map((f) => f.pending))];
    console.log(`       (frames: ${JSON.stringify(sent.frames.filter((f, i, a) => i === 0 || f.mine !== a[i - 1].mine || f.box !== a[i - 1].box || f.pending !== a[i - 1].pending).map((f) => [Math.round(f.t), f.mine && Math.round(f.mine), Math.round(f.box), f.pending]))})`);
    console.log(`       (pending states: ${pendings.join(" → ")}, shifts with input: ${sent.shifts.length - unasked.length})`);
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-sent.png`));
    check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
  } finally {
    await chrome.close();
  }
}

const TOP = `(() => {
  const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); };
  const corner = document.elementFromPoint(24, 27);
  return {
    mark: rect("[data-v3-top] [data-v3-brand]"),
    settings: rect("[data-v3-top] [data-v3-settings]"),
    call: rect("[data-v3-top] [data-v3-call]"),
    cornerIsMark: !!corner?.closest("[data-v3-brand]"),
    chatInCall: !!document.querySelector("[data-v3-incall] [data-v3-call-chat]"),
    incall: !!document.querySelector("[data-v3-incall]"),
  };
})()`;

async function callChecks(size) {
  console.log(`\n3+4+6. the call and the top bar, ${size.name} (${size.width}×${size.height})`);
  const { chrome, exceptions } = await open(size, { call: true });
  try {
    const chat = await chrome.page(TOP);
    check(!!chat.mark && chat.cornerIsMark && chat.mark[0] < 30 && chat.mark[1] < 40, `chat: lalala's mark top left (${JSON.stringify(chat.mark)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-chat-top.png`));
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall] [data-v3-room]")`, "the call screen");
    await sleep(800);
    const call = await chrome.page(TOP);
    check(!!call.mark && call.cornerIsMark, `call: lalala's mark top left (${JSON.stringify(call.mark)})`);
    check(!call.chatInCall, "call: no chat button in its top left");
    const same = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 0.5);
    const edgeOf = (r) => [r[0] + r[2], r[1], r[3]];
    const leftOfCall = (t) => !!t.settings && !!t.call && t.call[0] - (t.settings[0] + t.settings[2]) >= 0 && t.call[0] - (t.settings[0] + t.settings[2]) <= 16;
    check(same(chat.mark, call.mark) && leftOfCall(chat) && leftOfCall(call) && same(edgeOf(chat.call), edgeOf(call.call)), `chat → call: the mark stays, Settings just left of the call button, which keeps its place at the right (${JSON.stringify({ chat, call })})`);
    // No mark and no clock in the call's middle: the top bar's pill is the call's only time.
    const middle = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-incall]");
      return { pre: el.querySelectorAll("pre").length, times: el.querySelectorAll("time, [role=timer], [data-v3-call-timer]").length, clock: /\\b\\d\\d:\\d\\d\\b/.test(el.innerText) };
    })()`);
    check(middle.pre === 0 && middle.times === 0 && !middle.clock, `call: no mark and no clock in the middle (${JSON.stringify(middle)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-call.png`));
    const anim = await chrome.page(`document.querySelector("[data-v3-top] [data-v3-call]").getAnimations({ subtree: true }).filter((a) => a.playState === "running").length`);
    check(anim === 0, `call: the top-right button has no animation (${anim})`);
    // Back to the chat from the same top-right spot; the call goes on.
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]")`, "the chat again");
    await sleep(300);
    const back = await chrome.page(TOP);
    const live = await chrome.page(`(() => { const b = document.querySelector("[data-v3-call]"); return { live: b.hasAttribute("data-live"), running: b.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length }; })()`);
    check(same(chat.mark, back.mark) && same(call.settings, back.settings) && same(call.call, back.call), `call → chat: no top-bar button moves, the pill the same in both (${JSON.stringify({ call: call.call, back: back.call })})`);
    check(live.live && live.running === 0, `chat in a call: the call button marks it, without animation (${JSON.stringify(live)})`);
    const pill = await chrome.page(`(async () => {
      const b = document.querySelector("[data-v3-top] [data-v3-call]");
      const t1 = b.querySelector("[data-v3-call-time]")?.textContent ?? "";
      await new Promise((r) => setTimeout(r, 2100));
      const t2 = b.querySelector("[data-v3-call-time]")?.textContent ?? "";
      const top = document.querySelector("[data-v3-top]");
      return { t1, t2, phone: !!b.querySelector("svg"), aria: b.getAttribute("aria-label"), end: !!top.querySelector("[data-v3-call-end], [aria-label*='End' i], [aria-label*='hang' i], [aria-label*='cancel' i]"), buttons: top.querySelectorAll(".v3-top-r button:not([data-v3-settings])").length };
    })()`);
    check(/^\d\d:\d\d$/.test(pill.t1) && pill.t2 > pill.t1 && pill.phone && /back to the call/i.test(pill.aria), `chat in a call: a pill with the phone and the ticking call time (${pill.t1} → ${pill.t2})`);
    check(!pill.end && pill.buttons === 1, `chat in a call: no end or cancel control in the top bar (${pill.buttons} button)`);
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-chat-in-call.png`));
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call again");
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end", 15_000);
    check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
  } finally {
    await chrome.close();
  }
}

async function wide(size) {
  console.log(`\n5. a big screen, ${size.name} (${size.width}×${size.height})`);
  const { chrome } = await open(size);
  try {
    const g = await chrome.page(`(() => {
      const r = (el) => el.getBoundingClientRect();
      const msgs = r(document.querySelector(".v3-msgs"));
      const box = r(document.querySelector("[data-v3-composer-box]"));
      const top = r(document.querySelector("[data-v3-top]"));
      const nav = r(document.querySelector("[data-v3-nav]"));
      const lines = [...document.querySelectorAll(".v3-msgs [data-v3-message] p")].map((p) => r(p).width);
      const mid = innerWidth / 2;
      const centered = (b) => Math.abs((b.left + b.right) / 2 - mid) <= 12;
      return { msgs: Math.round(msgs.width), box: Math.round(box.width), top: Math.round(top.width), nav: Math.round(nav.width), widest: Math.round(Math.max(...lines)), centered: centered(msgs) && centered(box) && centered(top), vw: innerWidth };
    })()`);
    check(g.msgs <= 800 && g.box <= 800 && g.widest <= 760 && g.centered, `chat column and composer capped and centered (${JSON.stringify(g)})`);
    const agents = await chrome.page(`(async () => { document.querySelector("[data-v3-tab='agents']").click(); await new Promise((r) => setTimeout(r, 1500)); const f = document.querySelector(".v3-fleet")?.getBoundingClientRect(); return f ? { width: Math.round(f.width), centered: Math.abs((f.left + f.right) / 2 - innerWidth / 2) <= 12 } : null; })()`);
    check(!!agents && agents.width <= 1280 && agents.centered, `Agents: the fleet capped and centered too (${JSON.stringify(agents)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}-agents.png`));
    await chrome.screenshot(NodePath.join(SHOTS, `polish-${size.name}.png`));
  } finally {
    await chrome.close();
  }
}

const PHONE = { name: "phone", width: 393, height: 852, mobile: true };
const DESKTOP = { name: "desktop", width: 1440, height: 900, mobile: false };
const server = await startServer(root);
try {
  if (!ONLY || ONLY.includes("type")) for (const size of [DESKTOP, PHONE]) await typing(size);
  if (!ONLY || ONLY.includes("call")) for (const size of [{ name: "laptop", width: 1280, height: 800, mobile: false }, PHONE]) await callChecks(size);
  if (!ONLY || ONLY.includes("wide")) {
    for (const size of [
      { name: "1080p", width: 1920, height: 1080, mobile: false },
      { name: "1440p", width: 2560, height: 1440, mobile: false },
    ])
      await wide(size);
  }
} finally {
  await server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nok");
