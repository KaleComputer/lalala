// lalala v3, phase 2: the call. CALL (top right, on every tab) and Ctrl+Option+V open the full-screen
// call: the wine backdrop under static scanlines, Character A (the mark turning as text) in four
// corner brackets, the state in cyan, the timer, the device bar's own room (VoiceRoom: Presence's
// frame and wave, the listening wash, the room's notes, the compacting defrag), the last sentence and
// three controls (Settings, End, Mute). Character A stands still in every state (Tim, 8 Dec: no
// spinning) and tears up on an error. The app's one top bar (lalala's mark, Settings, the call
// button) stays over the call, nothing in it moving; its call button minimizes the call to the chat
// and, there, a calm cyan phone (no animation) opens it again; End ends the session.
// Then every state of the room, driven through the real pipeline, with a phone screenshot each in
// $LALALA_V3_SHOTS/states/ (listening, hearing, thinking, speaking, stopped, connecting, loading,
// models, compacting, holding, offline, reconnecting, paused, topic, error, strip-speaking).
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome with a fake
// microphone; the brain thread is a fixture (scripts/v3/fixture.mjs), the real event stream blocked,
// so the call runs the real voice pipeline against a thread no T3 Code ever sees.
// Run: node scripts/v3/phase2.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { pairedHarnessSource, seedSource } from "./fixture.mjs";
import { NOT_ON_CHAT, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, shot: "phase2-phone.png", timer: 10, rows: 9 },
  { name: "desktop", width: 1440, height: 900, mobile: false, shot: "phase2-desk.png", timer: 10, rows: 11 },
  { name: "small phone", width: 360, height: 800, mobile: true, quick: true },
];
const CYAN = "rgb(38, 243, 236)";
// The call's models download on the first call in a fresh browser.
const LISTENING_MS = 150_000;
// Glyphs only a torn-up frame has (asciiLogo.ts's NOISE minus its shading ramp).
const TORN = /[%&/\\|<>_+01]/;
const SENTENCES =
  "The bench is done. The small model wins on speed and on accuracy, so I would ship that one. " +
  "It also uses less memory on a phone. The larger one was a little more accurate on names. " +
  "Both of them ran on this device the whole time.";

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  });
  const exceptions = [];
  chrome.on("Runtime.exceptionThrown", (params) =>
    exceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text),
  );
  const state = () => chrome.page(`document.querySelector("[data-v3-incall]")?.dataset.state ?? null`);
  const waitState = (wanted, ms = 20_000) =>
    chrome.until(
      `${JSON.stringify([wanted].flat())}.includes(document.querySelector("[data-v3-incall]")?.dataset.state)`,
      `state ${[wanted].flat().join("/")}`,
      ms,
    );
  // Frames drawn into `selector` in `ms` (one text write per frame; a MutationObserver callback each).
  const frames = (selector, ms) =>
    chrome.page(`new Promise((resolve) => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return resolve(-1);
      let n = 0;
      const seen = new MutationObserver(() => (n += 1));
      seen.observe(el, { childList: true, characterData: true, subtree: true });
      setTimeout(() => { seen.disconnect(); resolve(n); }, ${ms});
    })`);
  const bridge = (event) =>
    chrome.page(`import("/src/t3/bridge.ts").then((b) => b.applyBridgeEvent(${JSON.stringify(event)}))`);
  const hidden = (on) =>
    chrome.page(
      on
        ? `(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); })()`
        : `(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); })()`,
    );
  const loadedModules = () =>
    chrome.page(`performance.getEntriesByType("resource").map((entry) => entry.name)`);

  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    // The fixture is the brain thread: the real stream would replace it with "not paired".
    // Every module the page loads stays listed (the default keeps 250; the canvas alone has more).
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "performance.setResourceTimingBufferSize(100000)" });
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: pairedHarnessSource() });
    await chrome.navigate(server.url);
    await chrome.until(
      `!!document.querySelector("[data-v3-call]") && !document.querySelector("[data-v3-call]").disabled && !document.getElementById("lala-boot")`,
      "the chat and its CALL",
    );
    await chrome.page(seedSource({ turns: 20 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 5`, "the seeded messages");

    if (!size.quick) {
      // ── Chat loads no call or speech code ──
      const before = (await loadedModules()).filter((name) => NOT_ON_CHAT.some((pattern) => pattern.test(name)));
      check(before.length === 0, `Chat entry loads no call or speech code${before.length ? ` (${before.join(", ")})` : ""}`);

      // ── CALL on every tab ──
      for (const tab of ["canvas", "agents", "chat"]) {
        await chrome.click(`[data-v3-tab='${tab}']`);
        await sleep(tab === "canvas" ? 800 : 200);
        const call = await chrome.page(`(() => {
          const el = document.querySelector("[data-v3-call]");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim(), icon: !!el.querySelector("svg"), aria: el.getAttribute("aria-label") ?? "", title: el.getAttribute("title") ?? "", bg: getComputedStyle(el).backgroundColor, right: innerWidth - r.right, top: r.top };
        })()`);
        check(
          call !== null && call.text === "" && call.icon && /start a call/i.test(call.aria) && call.title.length > 0 && call.bg === "rgb(255, 225, 53)" && call.right < 40 && call.top < 60,
          `${tab}: yellow icon-only CALL top right (${JSON.stringify(call)})`,
        );
      }
    }

    // ── CALL opens the full-screen call ──
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall] [data-v3-char]")`, "the call screen");
    const after = (await loadedModules()).filter((name) => /\/src\/voice\/v3\/call\//.test(name));
    check(after.length > 0, `the call's code loads on the first call (${after.length} modules)`);
    const screen = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-incall]");
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const scan = getComputedStyle(el, "::before");
      // v3's own parts only: the device bar's room keeps its own look (presence.css, voiceBar.css).
      const own = [el, ...el.querySelectorAll("*")].filter((node) => !node.closest("[data-lalala-presence]"));
      const bad = own.filter((node) => {
        const s = getComputedStyle(node);
        return s.boxShadow !== "none" || s.textShadow !== "none" || s.filter !== "none" || (s.backdropFilter && s.backdropFilter !== "none");
      }).length;
      const animated = own.filter((node) => getComputedStyle(node).animationName !== "none").length;
      const brackets = ["tl", "tr", "bl", "br"].filter((corner) => el.querySelector(".v3-brk." + corner)).length;
      return {
        full: Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight && r.top === 0 && r.left === 0,
        wine: /rgb\\(28, 10, 16\\).*rgb\\(16, 4, 7\\).*rgb\\(6, 3, 3\\)/.test(style.backgroundImage),
        scan: /repeating-linear-gradient/.test(scan.backgroundImage) && /1px.*3px/.test(scan.backgroundImage),
        bad, animated, brackets,
        overflow: document.documentElement.scrollWidth - innerWidth,
        name: el.querySelector(".v3-who-name")?.textContent ?? null,
        visibleState: el.querySelector(".v3-who-state")?.textContent ?? null,
      };
    })()`);
    check(screen.full, "the call covers the whole screen");
    check(screen.wine && screen.scan, `wine gradient (#1c0a10 → #100407 → #060303) under 1px/3px scanlines`);
    check(screen.bad === 0 && screen.animated === 0, `no shadow, filter, blur or CSS animation on v3's own parts of the call (${screen.bad}, ${screen.animated})`);
    check(screen.brackets === 0 && screen.name === null && screen.visibleState === null, "Character A has no corner brackets, no LALALA label, and no visible status text");
    check(screen.overflow <= 0, `no sideways overflow (${screen.overflow})`);

    // ── connecting, then listening ──
    const first = await state();
    check(["CONNECTING", "LISTENING"].includes(first), `state shows at once (${first})`);
    await waitState("LISTENING", LISTENING_MS);
    // The models settle (a last one may report once more after the first LISTENING): listening for 2 s straight.
    await chrome.page(`new Promise((resolve) => { let since = Date.now(); const end = Date.now() + 60000; const look = () => { if (document.querySelector("[data-v3-incall]")?.dataset.state !== "LISTENING" || document.querySelector("[data-v3-room] [data-lalala-note]")) since = Date.now(); if (Date.now() - since > 2000 || Date.now() > end) resolve(); else setTimeout(look, 50); }; look(); })`);
    check(true, "the call connects and listens (fake microphone, real pipeline)");

    const layout = await chrome.page(`(() => {
      const box = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null; };
      const ctl = ["[data-v3-call-settings]", "[data-v3-call-end]", "[data-v3-call-mute]"].map(box);
      const char = box("[data-v3-char]");
      const topBtns = ["[data-v3-top] [data-v3-settings]", "[data-v3-top] [data-v3-call]"].map((sel) => {
        const el = document.querySelector(sel);
        return {
          rect: box(sel),
          icon: !!el?.querySelector("svg"),
          text: el?.textContent.trim() ?? "",
          aria: el?.getAttribute("aria-label") ?? "",
          title: el?.getAttribute("title") ?? "",
        };
      });
      return {
        ctl, char, topBtns,
        hasRoute: !!document.querySelector("[data-v3-call-route]"),
        chatButton: !!document.querySelector("[data-v3-incall] [data-v3-call-chat]"),
        markOnTop: !!document.elementFromPoint(24, 27)?.closest("[data-v3-top] [data-v3-brand]"),
        callOnTop: (() => { const r = document.querySelector("[data-v3-top] [data-v3-call]").getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[data-v3-top] [data-v3-call]"); })(),
        inside: [...ctl, char, box("[data-v3-call-timer]"), box("[data-v3-room]"), ...topBtns.map((b) => b.rect)].every((r) => r && r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.left >= 0 && r.right <= innerWidth + 0.5),
        topClearsChar: topBtns.every((b) => b.rect && char && b.rect.bottom <= char.top + 1),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    check(layout.inside && layout.topClearsChar, "every part of the call is on screen without overlap");
    check(!layout.hasRoute, "audio-device / Bluetooth button removed from call view");
    check(!layout.chatButton && layout.markOnTop && layout.callOnTop, "the app's top bar over the call: lalala's mark top left, no chat button there, the call button top right");
    check(
      layout.topBtns.every((b) => b.icon && (b.text === "" || /^\d\d:\d\d$/.test(b.text)) && b.aria.length > 0 && b.title.length > 0),
      `top-bar buttons over the call are icon-only with aria-label & title (${layout.topBtns.map((b) => b.aria).join(", ")})`,
    );
    check(
      layout.ctl.every((r) => r && Math.round(r.width) === 78 && Math.round(r.height) === 78),
      `three 78×78 controls (${layout.ctl.map((r) => r && `${Math.round(r.width)}×${Math.round(r.height)}`).join(", ")})`,
    );
    if (size.quick) {
      await chrome.click("[data-v3-call-end]");
      await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end");
      check(true, "End ends it");
      check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
      return;
    }

    // ── controls ──
    const controls = await chrome.page(`(() => {
      const s = (selector) => getComputedStyle(document.querySelector(selector));
      const all = ["[data-v3-call-settings]", "[data-v3-call-end]", "[data-v3-call-mute]"].map((sel) => document.querySelector(sel));
      return {
        settingsIcon: s("[data-v3-call-settings]").color,
        settingsBg: s("[data-v3-call-settings]").backgroundColor,
        settingsAria: document.querySelector("[data-v3-call-settings]")?.getAttribute("aria-label") ?? "",
        end: s("[data-v3-call-end]").backgroundColor,
        muteBg: s("[data-v3-call-mute]").backgroundColor,
        muteIcon: s("[data-v3-call-mute]").color,
        ctlText: document.querySelector(".v3-ctl")?.textContent.trim() ?? "",
        allArias: all.every((b) => (b?.getAttribute("aria-label") ?? "").length > 0 && (b?.getAttribute("title") ?? "").length > 0),
        cut: ["[data-v3-call-settings]", "[data-v3-call-end]", "[data-v3-call-mute]"].every((sel) => /polygon/.test(s(sel).clipPath)),
        icons: ["[data-v3-call-settings]", "[data-v3-call-end]", "[data-v3-call-mute]"].every((sel) => !!document.querySelector(sel + " svg")),
      };
    })()`);
    check(controls.settingsAria === "Settings" && controls.settingsIcon === "rgb(255, 94, 84)" && controls.settingsBg !== "rgb(255, 94, 84)", `Settings: visible icon-only in call view (${controls.settingsAria})`);
    check(controls.end === "rgb(255, 94, 84)", "End: solid signal red");
    check(controls.muteIcon === "rgb(255, 94, 84)" && controls.muteBg !== "rgb(255, 94, 84)", "Mute: red outline, not filled");
    check(controls.cut && controls.icons && controls.ctlText === "" && controls.allArias, "controls are cut-corner, icon-only with aria-label & title");

    // ── the timer and the wave ──
    const timer = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-call-timer]");
      const s = getComputedStyle(el);
      return { text: el.textContent, size: s.fontSize, color: s.color, nums: s.fontVariantNumeric };
    })()`);
    check(/^\d\d:\d\d$/.test(timer.text), `timer MM:SS (${timer.text})`);
    check(timer.size === `${size.timer}px` && timer.color === CYAN && /tabular-nums/.test(timer.nums), `timer ${timer.size}, cyan, tabular (${timer.color}, ${timer.nums})`);
    await sleep(2_100);
    const later = await chrome.page(`document.querySelector("[data-v3-call-timer]").textContent`);
    check(later > timer.text, `timer runs (${timer.text} → ${later})`);

    const room = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-incall] [data-v3-room]");
      const presence = el?.querySelector("[data-lalala-presence][data-lalala-room='call']");
      const canvas = presence?.querySelector(".fr-wv canvas[data-light]");
      const body = presence?.querySelector(".fr-body");
      const inner = presence?.querySelector(".fr-in");
      const bk = presence?.querySelector(".fr-bk");
      const rail = presence?.querySelector(".fr-rail");
      const washEl = presence?.querySelector("[data-wash]");
      const voiceEl = presence?.querySelector("[data-wash] .lalala-voice");
      const liveRect = el?.closest(".v3-live")?.getBoundingClientRect();
      const washRect = washEl?.getBoundingClientRect();
      const washBg = washEl ? getComputedStyle(washEl).backgroundImage : "";
      const voiceBg = voiceEl ? getComputedStyle(voiceEl).backgroundImage : "";
      const r = canvas?.getBoundingClientRect();
      return {
        presence: !!presence,
        canvas: !!canvas && Math.abs(r.width - innerWidth) <= 2 && r.height >= 120 && r.height <= 160 && canvas.width > 0,
        canvasSize: r ? Math.round(r.width) + "x" + Math.round(r.height) : null,
        boxless:
          !!body &&
          !!inner &&
          getComputedStyle(body).backgroundColor === "rgba(0, 0, 0, 0)" &&
          getComputedStyle(body).clipPath === "none" &&
          getComputedStyle(inner).backgroundColor === "rgba(0, 0, 0, 0)" &&
          getComputedStyle(bk).display === "none" &&
          getComputedStyle(rail).display === "none",
        washInside:
          !!washRect &&
          !!liveRect &&
          washRect.top >= liveRect.top - 1 &&
          washRect.bottom <= liveRect.bottom + 1 &&
          /radial-gradient\\((?:ellipse\\s+)?\\d+%\\s+\\d+%/.test(washBg) &&
          /radial-gradient\\((?:ellipse\\s+)?\\d+%\\s+\\d+%/.test(voiceBg),
        frame: presence?.querySelector(".fr")?.dataset.state ?? null,
        wash: !!voiceEl,
        ascii: /[#!]{3}/.test(el?.textContent ?? ""),
      };
    })()`);
    check(room.presence && room.canvas && room.wash && room.boxless && room.washInside, `full-width boxless wave canvas at the device bar's height (${room.canvasSize}), contained soft-fade wash (${JSON.stringify(room)})`);
    check(room.frame === "listening", `Presence's frame follows the call (${room.frame})`);
    check(!room.ascii && !(await chrome.page(`!!document.querySelector("[data-v3-wave]")`)), "no ASCII imitation of the wave");

    // ── Character A: the mark as text, standing still (no frame drawn, no animation) ──
    const idle = await frames("[data-v3-char]", 1_200);
    const listenMode = await chrome.page(`document.querySelector("[data-v3-char]").dataset.mode`);
    check(listenMode === "rest" && idle === 0, `listening: Character A stands still (${listenMode}, ${idle} frames in 1.2 s)`);
    const lines = await chrome.page(`document.querySelector("[data-v3-char]").textContent.split("\\n").filter(Boolean)`);
    check(lines.length >= 20 && lines.every((line) => line.length <= 44) && lines.join("").replace(/\s/g, "").length > 200, `Character A is the mark as text (${lines.length} rows)`);

    // ── thinking: still standing still ──
    await bridge({ type: "active", value: true });
    await waitState("THINKING");
    const thinking = await frames("[data-v3-char]", 1_500);
    const charAnims = await chrome.page(`document.querySelector("[data-v3-char]").getAnimations({ subtree: true }).length`);
    check(thinking === 0 && charAnims === 0, `thinking: Character A doesn't turn (${thinking} frames, ${charAnims} animations)`);

    // ── speaking: caption syncs to actual audio clock (sentence 1 first, word highlight advances, then sentence 2) ──
    const now = new Date().toISOString();
    await bridge({
      type: "row",
      row: { visibility: "local", item: { id: "p2-live", type: "assistant_message", text: SENTENCES, streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: "p2-run" } },
    });
    await bridge({ type: "active", value: false });
    await waitState("SPEAKING", 60_000);
    const speakingFrames = await frames("[data-v3-char]", 600);
    check(speakingFrames === 0, `speaking: Character A stands still (${speakingFrames} frames)`);
    await chrome.until(`!!document.querySelector("[data-v3-said] [data-v3-word='now']")`, "live word highlight in caption", 10_000);
    const firstCaption = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-said]");
      const em = el.querySelector("em");
      const nowWord = el.querySelector("[data-v3-word='now']");
      return {
        text: el.textContent,
        em: em?.textContent ?? null,
        word: nowWord?.textContent.trim() ?? null,
        wordIndex: Number(el.dataset.wordIndex ?? -1),
        wordColor: nowWord ? getComputedStyle(nowWord).color : null,
      };
    })()`);
    check(
      /The bench is done\./.test(firstCaption.text) && firstCaption.em === null && firstCaption.wordColor === CYAN,
      `sentence 1 highlights first without jumping ahead to sentence 2 (${JSON.stringify(firstCaption)})`,
    );
    // Wait for sentence 2 to actually begin playing: sentence 1 is replaced cleanly by sentence 2 alone (no previous line).
    await chrome.until(`/small model/.test(document.querySelector("[data-v3-said]")?.textContent ?? "")`, "sentence 2 playing after sentence 1", 20_000);
    const secondA = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-said]");
      const em = el.querySelector("em");
      const nowWord = el.querySelector("[data-v3-word='now']");
      return {
        text: el.textContent,
        color: getComputedStyle(el).color,
        hasPrev: !!em || /The bench is done/.test(el.textContent ?? ""),
        word: nowWord?.textContent.trim() ?? null,
        wordIndex: Number(el.dataset.wordIndex ?? -1),
      };
    })()`);
    await sleep(900);
    const secondB = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-said]");
      return { text: el.textContent, wordIndex: Number(el.dataset.wordIndex ?? -1) };
    })()`);
    check(secondA.color === "rgb(245, 238, 226)", `the sentence being said, warm white (${secondA.text.slice(0, 60)}…)`);
    check(!secondA.hasPrev, `only the current sentence shows, no previous line (${secondA.text.slice(0, 60)}…)`);
    check(secondB.wordIndex > secondA.wordIndex || secondB.text !== secondA.text, `caption word highlight advances with audio (${secondA.wordIndex} → ${secondB.wordIndex})`);
    if ((await state()) === "SPEAKING") await chrome.screenshot(NodePath.join(SHOTS, size.shot));
    if ((await state()) === "SPEAKING") {
      await chrome.click("[data-v3-said]");
      await waitState(["LISTENING", "HEARING", "THINKING"], 6_000).then(
        () => check(true, "a tap on the sentence stops the reply"),
        () => check(false, "a tap on the sentence stops the reply"),
      );
    } else check(true, "the reply finished before the tap (nothing to stop)");
    await waitState(["LISTENING", "HEARING"], 30_000);

    // ── the error: Character A tears up ──
    await bridge({ type: "hello", connected: false, error: "T3 Code is unreachable" });
    await waitState(["ERROR", "RECONNECTING"]);
    await sleep(300);
    const torn = await chrome.page(`new Promise((resolve) => {
      const el = document.querySelector("[data-v3-char]");
      let tears = 0, n = 0;
      const timer = setInterval(() => { n += 1; if (${TORN}.test(el.textContent)) tears += 1; if (n === 10) { clearInterval(timer); resolve({ tears, mode: el.dataset.mode, state: document.querySelector("[data-v3-incall]").dataset.state, color: getComputedStyle(document.querySelector("[data-v3-call-timer]")).color }); } }, 90);
    })`);
    check(torn.mode === "glitch" && torn.tears >= 3, `${torn.state}: Character A glitches (${torn.tears}/10 frames torn)`);
    check(torn.color === "rgb(255, 94, 84)", "the error state turns timer red");
    const notice = await chrome.page(`(() => { const n = document.querySelector("[data-v3-room] [data-lalala-note]"); return { kind: n?.dataset.lalalaNote ?? null, text: n?.textContent ?? "", frame: document.querySelector("[data-v3-room] .fr")?.dataset.state }; })()`);
    check(notice.kind === "reconnecting" && notice.frame === "nosignal", `the room's own note and no-signal frame (${JSON.stringify(notice)})`);
    await chrome.page(seedSource({ turns: 20 }));
    await waitState(["LISTENING", "HEARING"], 20_000);
    check(true, "back to listening once the link is up");

    // ── Settings from call view (opens over the call; microphone switches live) ──
    await chrome.click("[data-v3-call-settings]");
    await chrome.until(`!!document.querySelector("[data-lalala-settings-panel]")`, "Settings over call", 30_000);
    const settingsOverCall = await chrome.page(`(() => {
      const panel = document.querySelector("[data-lalala-settings-panel]");
      const incall = document.querySelector("[data-v3-incall]");
      const pZ = Number(getComputedStyle(panel.closest("[data-lalala-settings]")).zIndex || 0);
      const cZ = Number(getComputedStyle(incall).zIndex || 0);
      return { both: !!panel && !!incall, over: pZ > cZ };
    })()`);
    check(settingsOverCall.both && settingsOverCall.over, "Settings opens directly over the live call");
    await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-pages] button")].find((b) => b.textContent.trim().startsWith("Sound & mic"))?.click()`);
    await chrome.until(`!!document.querySelector("[data-lalala-settings-pick][aria-label='Call microphone']")`, "Call microphone selector in Settings");
    await chrome.click("[data-lalala-settings-pick][aria-label='Call microphone']");
    await chrome.until(`document.querySelectorAll("[data-lalala-settings-list] [role='option']").length >= 2`, "microphone options in Settings");
    const mics = await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-list] [role='option']")].map((o) => ({ text: o.textContent.trim(), selected: o.getAttribute("aria-selected") === "true" }))`);
    const other = mics.find((o) => !/system default/i.test(o.text) && !o.selected);
    if (other) {
      await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-list] [role='option']")].find((o) => o.textContent.trim() === ${JSON.stringify(other.text)})?.click()`);
      await sleep(1_500);
      const picked = await chrome.page(`localStorage.getItem("lalala:mic")`);
      check(picked !== null && picked !== "", `picking ${other.text} in Settings switches the live mic and keeps it (lalala:mic)`);
      await waitState(["LISTENING", "HEARING"], 10_000);
      check(true, "the call goes on on the new mic");
      await chrome.click("[data-lalala-settings-pick][aria-label='Call microphone']");
      await chrome.until(`document.querySelectorAll("[data-lalala-settings-list] [role='option']").length >= 2`, "microphone options again");
      await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-list] [role='option']")].find((o) => /system default/i.test(o.textContent))?.click()`);
      await sleep(800);
    } else check(false, "a second microphone to pick in Settings");
    if (size.mobile) {
      await chrome.page(`document.querySelector("[aria-label='Close settings']")?.click()`);
    } else {
      await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    await chrome.until(`!document.querySelector("[data-lalala-settings-panel]")`, "Settings closing");
    check(await chrome.page(`!!document.querySelector("[data-v3-incall]")`), "closing Settings keeps the call open full screen");

    // ── mute ──
    await chrome.click("[data-v3-call-mute]");
    await waitState("MUTED", 5_000).catch(() => {});
    const muted = await chrome.page(`(() => { const b = document.querySelector("[data-v3-call-mute]"); const s = getComputedStyle(b); return { pressed: b.getAttribute("aria-pressed"), on: b.hasAttribute("data-on"), bg: s.backgroundColor, state: document.querySelector("[data-v3-incall]").dataset.state, aria: b.getAttribute("aria-label") ?? "", text: b.textContent.trim() }; })()`);
    check(muted.pressed === "true" && muted.on && muted.state === "MUTED" && muted.aria === "Unmute" && muted.text === "", `Mute mutes, clearly marked (${JSON.stringify(muted)})`);
    await chrome.click("[data-v3-call-mute]");
    await waitState(["LISTENING", "HEARING"], 8_000);
    check(true, "Mute again unmutes");

    // ── minimize: NO bottom call strip; compact live top-right indicator returns to call ──
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]")`, "call minimized");
    const minimized = await chrome.page(`(() => {
      const btn = document.querySelector("[data-v3-call]");
      const s = getComputedStyle(btn);
      const running = btn.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length;
      return {
        strip: !!document.querySelector("[data-v3-strip]"),
        char: !!document.querySelector("[data-v3-char]"),
        live: btn.hasAttribute("data-live"),
        text: btn.textContent.trim(),
        aria: btn.getAttribute("aria-label") ?? "",
        title: btn.getAttribute("title") ?? "",
        color: s.color,
        bg: s.backgroundColor,
        calm: running === 0 && !!btn.querySelector("svg"),
        topButtons: document.querySelectorAll("[data-v3-top] .v3-top-r button").length,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    check(!minimized.strip && !minimized.char, "minimized: bottom call strip is completely gone, Character A gone");
    check(
      minimized.live &&
        minimized.calm &&
        /^\d\d:\d\d$/.test(minimized.text) &&
        minimized.color === CYAN &&
        minimized.bg !== "rgb(255, 94, 84)" &&
        /back to the call/i.test(minimized.aria) &&
        /back to the call/i.test(minimized.title),
      `minimized: a calm cyan pill, the phone and the call's time (no animation, no end button), returns to the call (${JSON.stringify(minimized)})`,
    );
    check(minimized.topButtons <= 4 && minimized.overflow <= 0, `minimized: top bar <= 4 buttons (${minimized.topButtons}), no overflow (${minimized.overflow})`);
    if (size.mobile) await chrome.screenshot(NodePath.join(SHOTS, "phase2-phone-minimized.png"));
    for (const tab of ["canvas", "agents"]) {
      await chrome.click(`[data-v3-tab='${tab}']`);
      await chrome.until(`!!document.querySelector("[data-v3-call][data-live]") && !!document.querySelector("[data-v3-nav]")`, `${tab} tab with live indicator`, 15_000);
      const onTab = await chrome.page(`({ strip: !!document.querySelector("[data-v3-strip]"), live: !!document.querySelector("[data-v3-call][data-live]"), settings: !!document.querySelector("[data-v3-settings]") })`);
      check(!onTab.strip && onTab.live && onTab.settings, `${tab}: live indicator + Settings stay in top bar with no bottom strip`);
    }

    // ── the top-right call button returns to the call, and minimizes it again from the same spot ──
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "back to the full call");
    check(true, "tapping the live top-right indicator returns to the full call");
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !!document.querySelector("[data-v3-call][data-live]")`, "the tab with the live top-right indicator");
    await chrome.click("[data-v3-tab='chat']");
    await chrome.until(`document.querySelector("[data-v3-tab='chat']").hasAttribute("data-on")`, "Chat");
    check(true, "the top-right button minimizes the call; Chat is a tab away");
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call from top-right live indicator");
    check(true, "tapping top-right live indicator from Chat opens the call full screen");

    // ── End ──
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-strip]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end", 8_000);
    const ended = await chrome.page(`(() => { const b = document.querySelector("[data-v3-call]"); return { text: b.textContent.trim(), icon: !!b.querySelector("svg"), aria: b.getAttribute("aria-label") ?? "" }; })()`);
    check(ended.text === "" && ended.icon && /start a call/i.test(ended.aria), "End ends the call: no screen, no strip, icon-only CALL again");

    // ── Ctrl+Option+V starts one and opens it full screen ──
    const key = { modifiers: 3, code: "KeyV", key: "v", windowsVirtualKeyCode: 86 };
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call from Ctrl+Option+V", 10_000);
    await waitState(["LISTENING", "HEARING"], 60_000);
    check(true, "Ctrl+Option+V starts the call full screen");
    if (size.mobile) {
      const foot = await chrome.page(`(() => { const f = document.querySelector("[data-v3-call-foot]"); return getComputedStyle(f).display !== "none" ? f.textContent : null; })()`);
      check(/speech runs on/i.test(foot ?? ""), `phone footer: ${foot}`);
    } else {
      const hud = await chrome.page(`[...document.querySelectorAll("[data-v3-hud]")].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.textContent)`);
      check(hud.length === 2 && /mic/i.test(hud[0]) && /hears/i.test(hud[0]) && /voice/i.test(hud[1]) && /brain/i.test(hud[1]), `desktop corners: ${hud.join(" | ")}`);
    }
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end");
    check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
  } catch (error) {
    check(false, `${size.name}: ${error.message}`);
  } finally {
    await chrome.close();
  }
}


// ── every state of the room, one phone screenshot each ──

const MIC_ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];
const STATE_SIZE = { width: 393, height: 852 };
const shotsTaken = [];

/** A phone page on the test server with the fixture thread, ready to call. */
async function phonePage(server, { block = [], before = null } = {}) {
  const chrome = await launchChrome({ args: MIC_ARGS });
  const exceptions = [];
  chrome.on("Runtime.exceptionThrown", (params) =>
    exceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text),
  );
  await chrome.size(STATE_SIZE.width, STATE_SIZE.height, true);
  await chrome.cdp("Network.enable");
  await chrome.cdp("Network.setBlockedURLs", { urls: [...block] });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: pairedHarnessSource() });
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-call]") && !document.querySelector("[data-v3-call]").disabled && !document.getElementById("lala-boot")`, "the chat and its CALL");
  await chrome.page(seedSource({ turns: 20 }));
  if (before) await chrome.page(before);
  const shot = async (name, what) => {
    await chrome.screenshot(NodePath.join(SHOTS, "states", `${name}.png`));
    shotsTaken.push(name);
    check(true, `${name}: ${what} (states/${name}.png)`);
  };
  const noteIs = (kind, ms = 30_000, where = "[data-v3-incall]") =>
    chrome.until(`!!document.querySelector(${JSON.stringify(`${where} [data-v3-room] [data-lalala-note='${kind}']`)})`, `the room's ${kind} note`, ms);
  // Waits in the page for a moment that may be short (UPDATE shows for the update sound's length).
  const catchNote = (kind, ms) =>
    chrome.page(`new Promise((resolve) => { const end = Date.now() + ${ms}; const look = () => document.querySelector("[data-v3-incall] [data-lalala-note='${kind}']") ? resolve(true) : Date.now() > end ? resolve(false) : setTimeout(look, 15); look(); })`);
  const state = () => chrome.page(`document.querySelector("[data-v3-incall]")?.dataset.state ?? null`);
  const waitState = (wanted, ms = 20_000) =>
    chrome.until(`${JSON.stringify([wanted].flat())}.includes(document.querySelector("[data-v3-incall]")?.dataset.state)`, `state ${[wanted].flat().join("/")}`, ms);
  const frameState = () => chrome.page(`document.querySelector("[data-v3-room] .fr")?.dataset.state ?? null`);
  const bridge = (event) => chrome.page(`import("/src/t3/bridge.ts").then((b) => b.applyBridgeEvent(${JSON.stringify(event)}))`);
  const reply = (id, text) => {
    const now = new Date().toISOString();
    return bridge({ type: "row", row: { visibility: "local", item: { id, type: "assistant_message", text, streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: `run-${id}` } } });
  };
  return { chrome, exceptions, shot, noteIs, catchNote, state, waitState, frameState, bridge, reply };
}

async function roomStates(server) {
  console.log("\nstates (393×852): the device bar's room in the call, one screenshot each");
  const page = await phonePage(server);
  const { chrome, shot, noteIs, catchNote, waitState, frameState, bridge, reply } = page;
  try {
    // models: the first call downloads the speech models, a row each with its bytes
    await chrome.click("[data-v3-call]");
    await noteIs("models", 60_000);
    await chrome.until(`/MB/.test(document.querySelector("[data-v3-room] [data-lalala-note='models']")?.textContent ?? "")`, "a model's bytes", 60_000).catch(() => {});
    await shot("models", "speech models downloading, a row each on the connecting line");
    await waitState("LISTENING", LISTENING_MS);
    await sleep(1_200);
    check((await frameState()) === "listening", "listening: Presence's frame listens");
    await shot("listening", "the room at rest, the listening wash");

    await bridge({ type: "active", value: true });
    await waitState("THINKING");
    await sleep(700);
    const thinkingFrame = await frameState();
    check(thinkingFrame === "working", `thinking: Presence's frame works (${thinkingFrame})`);
    await shot("thinking", "the thinking sweep");

    await reply("st-speak", SENTENCES);
    await bridge({ type: "active", value: false });
    await waitState("SPEAKING", 60_000);
    await sleep(1_500);
    check((await frameState()) === "speaking", "speaking: Presence's frame speaks");
    await shot("speaking", "the reply's wave and its sentence");
    if ((await page.state()) === "SPEAKING") {
      await chrome.click("[data-v3-said]");
      const stopped = await chrome.page(`new Promise((resolve) => { const end = Date.now() + 3000; const look = () => document.querySelector("[data-v3-room] .fr")?.dataset.state === "stopped" ? resolve(true) : Date.now() > end ? resolve(false) : setTimeout(look, 15); look(); })`);
      check(stopped, "stopped: a tap stops the reply, Presence's stopped flash");
      if (stopped) await shot("stopped", "the reply cut off (Presence's stopped look)");
    } else check(false, "stopped: the reply was still playing to stop");
    await waitState(["LISTENING", "HEARING"], 30_000);

    await sleep(800);
    await reply("st-topic", "[new topic] Beta lead: the build is green and the release is ready.");
    const topic = await catchNote("topic", 30_000);
    check(topic, "topic: UPDATE wipes over the room as an update starts");
    if (topic) await shot("topic", "the UPDATE wipe");
    await waitState(["LISTENING", "HEARING"], 40_000);

    const compacting = { usedTokens: 300_000, maxTokens: 400_000, reportedAt: Date.now(), cacheTtlMs: null, claude: true, compacting: true, compactedAt: null, compactStartedAt: Date.now(), compactTookMs: [60_000] };
    await bridge({ type: "context", context: compacting });
    await chrome.until(`!!document.querySelector("[data-v3-incall] [data-v3-room] .bar-line canvas:not([data-light])") || !!document.querySelector("[data-v3-incall] [data-v3-room] [data-lalala-defrag]")`, "the compacting defrag", 10_000).catch(() => {});
    const defrag = await chrome.page(`(() => { const line = document.querySelector("[data-v3-incall] [data-v3-room] .bar-line"); return line ? [...line.children].filter((el) => !el.matches(".bar-wash, .fr-idle, .bar-talk")).map((el) => el.className || el.tagName) : []; })()`);
    check(defrag.length > 0, `compacting: the defrag in the room (${defrag.join(", ")})`);
    await sleep(1_200);
    await shot("compacting", "the compacting defrag");
    // The compaction finishes: the defrag goes, the room is back.
    await bridge({ type: "context", context: { ...compacting, compacting: false, compactedAt: Date.now(), compactStartedAt: null } });
    await chrome.until(`(() => { const line = document.querySelector("[data-v3-incall] [data-v3-room] .bar-line"); return !!line && ![...line.children].some((el) => !el.matches(".bar-wash, .fr-idle, .bar-talk")); })()`, "the defrag to go", 15_000)
      .then(() => check(true, "compacting: done, the defrag goes"), () => check(false, "compacting: done, the defrag goes"));

    await chrome.page(`(() => { Object.defineProperty(MediaStreamTrack.prototype, "muted", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); })()`);
    await noteIs("paused", 8_000);
    await shot("paused", "the platform took the mic: tap to resume");
    await chrome.page(`(() => { delete MediaStreamTrack.prototype.muted; document.dispatchEvent(new Event("visibilitychange")); })()`);
    await waitState(["LISTENING", "HEARING"], 10_000);

    await bridge({ type: "hello", connected: false, error: "T3 Code is unreachable" });
    await noteIs("reconnecting", 10_000);
    await sleep(500);
    await shot("reconnecting", "the link to T3 dropped: RECONNECTING, no signal");
    await chrome.page(seedSource({ turns: 20 }));
    await waitState(["LISTENING", "HEARING"], 20_000);

    // minimized in chat: no bottom strip, only the compact live top-right indicator returning to call
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !!document.querySelector("[data-v3-call][data-live]")`, "minimized in chat");
    await sleep(400);
    check(await chrome.page(`!document.querySelector("[data-v3-strip]") && document.querySelector("[data-v3-call][data-live]").getAnimations({ subtree: true }).length === 0`), "minimized-in-chat: a calm top-right indicator only, no bottom strip");
    await shot("minimized-in-chat", "minimized call in chat with compact live indicator");

    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "back to call");
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end");

    // connecting: a slow microphone (as on a first permission) holds the call in CONNECTING
    await chrome.page(`(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__realGum = real; navigator.mediaDevices.getUserMedia = (c) => new Promise((r) => setTimeout(r, 4000)).then(() => real(c)); })()`);
    await chrome.click("[data-v3-call]");
    await noteIs("connecting", 10_000);
    await shot("connecting", "CONNECTING while the mic opens");
    await chrome.page(`navigator.mediaDevices.getUserMedia = window.__realGum`);
    await waitState(["LISTENING", "HEARING"], 30_000);
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end");

    // loading: a fresh page loads the models it already has from this device: VOICE LOADING
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-call]") && !document.querySelector("[data-v3-call]").disabled && !document.getElementById("lala-boot")`, "the chat again");
    await chrome.page(seedSource({ turns: 20 }));
    await chrome.click("[data-v3-call]");
    const loading = await catchNote("loading", 20_000);
    check(loading, "loading: VOICE LOADING while the models load from this device");
    if (loading) await shot("loading", "VOICE LOADING");

    // held words: the brain can't be reached from the test server, so a typed send waits in the outbox
    await waitState(["LISTENING", "HEARING"], LISTENING_MS);
    await chrome.click("[data-v3-top] [data-v3-call]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !!document.querySelector("[data-v3-call][data-live]")`, "minimized over Chat");
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await chrome.cdp("Input.insertText", { text: "and the pricing page too" });
    await chrome.click("[data-v3-composer] .v3-send");
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "back to call for holding note");
    await noteIs("holding", 40_000);
    const holding = await chrome.page(`document.querySelector("[data-v3-room] [data-lalala-note='holding']").textContent`);
    check(/Words held/i.test(holding) && /Holding 1 message/.test(holding) && /pricing page/.test(holding), `holding: words held, how many, the latest (${holding})`);
    await shot("holding", "held words with the latest");

    // Still not sent after its tries: the room's error tag and hint ("Not sent yet")
    await noteIs("error", 180_000);
    const tag = await chrome.page(`(() => { const b = document.querySelector("[data-v3-room] [data-lalala-note='error'] [data-lalala-tag]"); return { tag: b?.querySelector("span")?.textContent ?? "", hint: b?.querySelector("small")?.textContent ?? "" }; })()`);
    check(tag.tag.length > 0 && tag.hint.length > 0, `error: the tag and its hint (${tag.tag} · ${tag.hint})`);
    await chrome.until(`document.querySelector("[data-v3-char]")?.dataset.mode === "glitch"`, "Character A glitch", 5_000);
    const mode = await chrome.page(`document.querySelector("[data-v3-char]")?.dataset.mode`);
    check(mode === "glitch", `error: Character A glitches (${mode})`);
    await sleep(500);
    await shot("error", "an error's tag and hint");

    await chrome.cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await chrome.until(`/Offline/i.test(document.querySelector("[data-v3-room] [data-lalala-note='holding']")?.textContent ?? "")`, "OFFLINE", 30_000);
    await shot("offline", "offline, holding the words");
    await chrome.cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await chrome.click("[data-v3-call-end]");
    check(page.exceptions.length === 0, `states: no page errors${page.exceptions.length ? ` (${page.exceptions.slice(0, 3).join(" | ")})` : ""}`);
  } catch (error) {
    check(false, `states: ${error.message}`);
  } finally {
    await chrome.close();
  }
}

/** Hearing: the microphone plays recorded speech (scripts/barge-in/talk.wav) through a mock stream. */
async function hearingState(server) {
  console.log("\nstates: hearing (a mock microphone stream of recorded speech)");
  const page = await phonePage(server, {
    before: `(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext();
        const buffer = await context.decodeAudioData(await (await fetch("/scripts/barge-in/talk.wav")).arrayBuffer());
        const out = context.createMediaStreamDestination();
        const play = () => { const source = context.createBufferSource(); source.buffer = buffer; source.connect(out); source.start(); source.onended = () => setTimeout(play, 1500); };
        play();
        return out.stream;
      };
    })()`,
  });
  try {
    await page.chrome.click("[data-v3-call]");
    await page.waitState("HEARING", LISTENING_MS);
    await page.chrome.until(`Number(document.querySelector("[data-v3-room] .lalala-voice")?.style.opacity || 0) > 0.65`, "hearing wash peak", 8_000).catch(() => {});
    const wash = await page.chrome.page(`Number(document.querySelector("[data-v3-room] .lalala-voice")?.style.opacity || 0)`);
    check(wash > 0, `hearing: the user's voice fills the wash (${wash})`);
    await page.shot("hearing", "the user's voice in the room");
  } catch (error) {
    check(false, `hearing: ${error.message}`);
  } finally {
    await page.chrome.close();
  }
}

/** Held recording: an utterance whose transcript failed waits in the outbox (IndexedDB audio + localStorage). */
async function heldRecordingState(server) {
  console.log("\nstates: holding-recording (held audio recording with count and partial)");
  const page = await phonePage(server, {
    before: `(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input?.url ?? "";
        if (url.includes("/__lalala/stt") || url.includes("/__lalala/speech/stt")) {
          return Promise.resolve(new Response("unavailable", { status: 503 }));
        }
        return realFetch(input, init);
      };
    })()`,
  });
  try {
    await page.chrome.page(`(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("lalala-outbox", 2);
        req.onupgradeneeded = () => {
          for (const store of ["pictures", "audio"]) {
            if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("audio", "readwrite");
        tx.objectStore("audio").put(new Int16Array(16000), "rec-test-1");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      localStorage.setItem("lalala:outbox", JSON.stringify([{
        id: "rec-test-1",
        messageId: "msg-rec-test-1",
        commandId: "cmd-rec-test-1",
        text: "",
        at: Date.now() - 15000,
        files: [],
        unheard: [],
        pictures: 0,
        recording: {
          ms: 2400,
          info: { partial: "keep the three pricing columns", speechMs: 2400, duringReply: false, spoken: [] },
          tries: 1
        }
      }]));
    })()`);
    await page.chrome.navigate(server.url);
    await page.chrome.until(`!!document.querySelector("[data-v3-call]") && !document.querySelector("[data-v3-call]").disabled && !document.getElementById("lala-boot")`, "the chat for held recording");
    await page.chrome.page(seedSource({ turns: 20 }));
    await page.chrome.click("[data-v3-call]");
    await page.chrome.until(`/1 recording/i.test(document.querySelector("[data-v3-room] [data-lalala-note='holding']")?.textContent ?? "")`, "holding recording note", 30_000);
    await sleep(300);
    const holdingRec = await page.chrome.page(`document.querySelector("[data-v3-room] [data-lalala-note='holding']").textContent`);
    check(
      /Words held/i.test(holdingRec) &&
        /Holding 1 message/.test(holdingRec) &&
        /1 recording/.test(holdingRec) &&
        /pricing columns/.test(holdingRec),
      `holding-recording: words + recording count + partial (${holdingRec})`,
    );
    await page.shot("holding-recording", "held recording with count and partial");
    await page.chrome.click("[data-v3-call-end]");
  } catch (error) {
    check(false, `holding-recording: ${error.message}`);
  } finally {
    await page.chrome.close();
  }
}

const server = await startServer(root);
try {
  // LALALA_V3_ONLY=states runs only the states' screenshots.
  if (process.env.LALALA_V3_ONLY !== "states") for (const size of SIZES) await run(server, size);
  NodeFS.rmSync(NodePath.join(SHOTS, "states"), { recursive: true, force: true });
  await roomStates(server);
  await hearingState(server);
  await heldRecordingState(server);
  const missing = ["listening", "hearing", "thinking", "speaking", "stopped", "connecting", "loading", "models", "compacting", "holding", "holding-recording", "offline", "reconnecting", "paused", "topic", "error", "minimized-in-chat"].filter((name) => !shotsTaken.includes(name));
  check(missing.length === 0, `a screenshot of every state${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`);
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`\nok: phase 2 holds (screenshots in ${SHOTS})`);
