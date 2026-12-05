// lalala v3, phase 2: the call. CALL (top right, on every tab) and Ctrl+Option+V open the full-screen
// call: the wine backdrop under static scanlines, Character A (the mark turning as text) in four
// corner brackets, the state in cyan, the timer, the live wave, the last sentence and three controls
// (audio route with its microphone picker, End, Mute). Character A turns at 25 frames a second at most
// while lalala thinks or speaks, rests and stops drawing while it listens, stops while the page is
// hidden and tears up on an error. Minimize shrinks the call to the strip above the tabs (timer, mini
// wave, mute, end); the strip opens it again; End ends the session.
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome with a fake
// microphone; the brain thread is a fixture (scripts/v3/fixture.mjs), the real event stream blocked,
// so the call runs the real voice pipeline against a thread no T3 Code ever sees.
// Run: node scripts/v3/phase2.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { seedSource } from "./fixture.mjs";
import { NOT_ON_CHAT, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, shot: "phase2-phone.png", timer: 46, rows: 9 },
  { name: "desktop", width: 1440, height: 900, mobile: false, shot: "phase2-desk.png", timer: 56, rows: 11 },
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
  const state = () => chrome.page(`document.querySelector("[data-v3-call-state]")?.textContent ?? null`);
  const waitState = (wanted, ms = 20_000) =>
    chrome.until(
      `${JSON.stringify([wanted].flat())}.includes(document.querySelector("[data-v3-call-state]")?.textContent)`,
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
    await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
    // Every module the page loads stays listed (the default keeps 250; the canvas alone has more).
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "performance.setResourceTimingBufferSize(100000)" });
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
          return { text: el.textContent.trim().toUpperCase(), bg: getComputedStyle(el).backgroundColor, right: innerWidth - r.right, top: r.top };
        })()`);
        check(
          call !== null && call.text === "CALL" && call.bg === "rgb(255, 225, 53)" && call.right < 40 && call.top < 60,
          `${tab}: yellow CALL top right (${JSON.stringify(call)})`,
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
      const bad = [el, ...el.querySelectorAll("*")].filter((node) => {
        const s = getComputedStyle(node);
        return s.boxShadow !== "none" || s.textShadow !== "none" || s.filter !== "none" || (s.backdropFilter && s.backdropFilter !== "none");
      }).length;
      const animated = [el, ...el.querySelectorAll("*")].filter((node) => getComputedStyle(node).animationName !== "none").length;
      const brackets = ["tl", "tr", "bl", "br"].filter((corner) => el.querySelector(".v3-brk." + corner)).length;
      return {
        full: Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight && r.top === 0 && r.left === 0,
        wine: /rgb\\(28, 10, 16\\).*rgb\\(16, 4, 7\\).*rgb\\(6, 3, 3\\)/.test(style.backgroundImage),
        scan: /repeating-linear-gradient/.test(scan.backgroundImage) && /1px.*3px/.test(scan.backgroundImage),
        bad, animated, brackets,
        overflow: document.documentElement.scrollWidth - innerWidth,
        name: el.querySelector(".v3-who-name")?.textContent,
      };
    })()`);
    check(screen.full, "the call covers the whole screen");
    check(screen.wine && screen.scan, `wine gradient (#1c0a10 → #100407 → #060303) under 1px/3px scanlines`);
    check(screen.bad === 0 && screen.animated === 0, `no shadow, filter, blur or CSS animation on the call (${screen.bad}, ${screen.animated})`);
    check(screen.brackets === 4 && screen.name === "LALALA", "Character A in four corner brackets, LALALA under it");
    check(screen.overflow <= 0, `no sideways overflow (${screen.overflow})`);

    // ── connecting, then listening ──
    const first = await state();
    check(["CONNECTING", "LISTENING"].includes(first), `state shows at once (${first})`);
    await waitState("LISTENING", LISTENING_MS);
    check(true, "the call connects and listens (fake microphone, real pipeline)");

    const layout = await chrome.page(`(() => {
      const box = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null; };
      const ctl = ["[data-v3-call-route]", "[data-v3-call-end]", "[data-v3-call-mute]"].map(box);
      const char = box("[data-v3-char]");
      return {
        ctl, char,
        inside: [...ctl, char, box("[data-v3-call-timer]"), box("[data-v3-wave]"), box("[data-v3-call-chat]"), box("[data-v3-call-min]")].every((r) => r && r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.left >= 0 && r.right <= innerWidth + 0.5),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    check(layout.inside, "every part of the call is on screen");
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
      const mute = document.querySelector("[data-v3-call-mute]");
      return {
        route: s("[data-v3-call-route]").backgroundColor,
        routeName: document.querySelector("[data-v3-route-name]")?.textContent ?? "",
        end: s("[data-v3-call-end]").backgroundColor,
        muteBg: s("[data-v3-call-mute]").backgroundColor,
        muteIcon: s("[data-v3-call-mute]").color,
        cut: ["[data-v3-call-route]", "[data-v3-call-end]", "[data-v3-call-mute]"].every((sel) => /polygon/.test(s(sel).clipPath)),
        icons: ["[data-v3-call-route]", "[data-v3-call-end]", "[data-v3-call-mute]"].every((sel) => !!document.querySelector(sel + " svg")),
      };
    })()`);
    check(controls.route === "rgb(245, 238, 226)" && controls.routeName.length > 0, `audio route: warm white, named (${controls.routeName})`);
    check(controls.end === "rgb(255, 94, 84)", "End: solid signal red");
    check(controls.muteIcon === "rgb(255, 94, 84)" && controls.muteBg !== "rgb(255, 94, 84)", "Mute: red outline, not filled");
    check(controls.cut && controls.icons, "controls are cut-corner with icons");

    // ── the state, the timer and the wave ──
    const timer = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-call-timer]");
      const s = getComputedStyle(el);
      const st = getComputedStyle(document.querySelector("[data-v3-call-state]"));
      return { text: el.textContent, size: s.fontSize, color: s.color, nums: s.fontVariantNumeric, stateColor: st.color };
    })()`);
    check(/^\d\d:\d\d$/.test(timer.text), `timer MM:SS (${timer.text})`);
    check(timer.size === `${size.timer}px` && timer.color === CYAN && /tabular-nums/.test(timer.nums), `timer ${timer.size}, cyan, tabular (${timer.color}, ${timer.nums})`);
    check(timer.stateColor === CYAN, "state in cyan");
    await sleep(2_100);
    const later = await chrome.page(`document.querySelector("[data-v3-call-timer]").textContent`);
    check(later > timer.text, `timer runs (${timer.text} → ${later})`);

    const wave = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-wave]");
      const lines = el.textContent.split("\\n");
      return { rows: lines.length, glyphs: /^[#!.\\- \\n]+$/.test(el.textContent), centre: lines[(lines.length - 1) / 2], color: getComputedStyle(el).color };
    })()`);
    check(wave.rows === size.rows && wave.glyphs && wave.color === CYAN, `cyan wave of # ! . - in ${wave.rows} rows`);
    check(/^[#-]+$/.test(wave.centre.trim()), "the wave's centre line is # and -");
    const waveFrames = await frames("[data-v3-wave]", 2_000);
    check(waveFrames > 0 && waveFrames <= 52, `wave follows the microphone, ≤ 25 fps (${waveFrames} frames in 2 s)`);

    // ── Character A: rests while listening ──
    await sleep(1_200);
    const resting = await frames("[data-v3-char]", 1_000);
    const restMode = await chrome.page(`document.querySelector("[data-v3-char]").dataset.mode`);
    check(restMode === "rest" && resting === 0, `listening: Character A rests and stops drawing (${restMode}, ${resting} frames in 1 s)`);
    const lines = await chrome.page(`document.querySelector("[data-v3-char]").textContent.split("\\n").filter(Boolean)`);
    check(lines.length >= 20 && lines.every((line) => line.length <= 44) && lines.join("").replace(/\s/g, "").length > 200, `Character A is the mark as text (${lines.length} rows)`);

    // ── thinking: it turns, ≤ 25 fps; hidden, it stops ──
    await bridge({ type: "active", value: true });
    await waitState("THINKING");
    const turning = await frames("[data-v3-char]", 2_000);
    check(turning >= 20 && turning <= 52, `thinking: Character A turns at ≤ 25 fps (${turning} frames in 2 s)`);
    await hidden(true);
    await sleep(150);
    const whileHidden = await frames("[data-v3-char]", 1_000);
    const waveHidden = await frames("[data-v3-wave]", 1_000);
    await hidden(false);
    const back = await frames("[data-v3-char]", 800);
    check(whileHidden === 0 && waveHidden === 0, `hidden page: Character A and the wave stop (${whileHidden}, ${waveHidden} frames)`);
    check(back > 0, `shown again: it turns again (${back} frames)`);

    // ── speaking: the last sentence, a tap stops the reply ──
    const now = new Date().toISOString();
    await bridge({
      type: "row",
      row: { visibility: "local", item: { id: "p2-live", type: "assistant_message", text: SENTENCES, streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: "p2-run" } },
    });
    await bridge({ type: "active", value: false });
    await waitState("SPEAKING", 60_000);
    const speakingMode = await chrome.page(`document.querySelector("[data-v3-char]").dataset.mode`);
    check(speakingMode === "spin", `speaking: Character A turns (${speakingMode})`);
    await chrome.until(`/bench is done|small model|memory|names|this device/.test(document.querySelector("[data-v3-said]")?.textContent ?? "")`, "the spoken sentence", 10_000);
    await chrome.until(`!!document.querySelector("[data-v3-said] em")`, "the previous sentence", 20_000).catch(() => {});
    const said = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-said]");
      const em = el.querySelector("em");
      return { text: el.textContent, color: getComputedStyle(el).color, previous: em ? getComputedStyle(em).color : null };
    })()`);
    check(said.color === "rgb(245, 238, 226)", `the sentence being said, warm white (${said.text.slice(0, 60)}…)`);
    check(said.previous === null || said.previous !== said.color, `the one before it dim (${said.previous})`);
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
      const timer = setInterval(() => { n += 1; if (${TORN}.test(el.textContent)) tears += 1; if (n === 10) { clearInterval(timer); resolve({ tears, mode: el.dataset.mode, state: document.querySelector("[data-v3-call-state]").textContent, color: getComputedStyle(document.querySelector("[data-v3-call-state]")).color }); } }, 90);
    })`);
    check(torn.mode === "glitch" && torn.tears >= 3, `${torn.state}: Character A glitches (${torn.tears}/10 frames torn)`);
    check(torn.color === "rgb(255, 94, 84)", "the error state in red");
    const notice = await chrome.page(`document.querySelector("[data-v3-said]")?.textContent ?? ""`);
    check(notice.length > 0, `the notice under the wave (${notice})`);
    await chrome.page(seedSource({ turns: 20 }));
    await waitState(["LISTENING", "HEARING"], 20_000);
    check(true, "back to listening once the link is up");

    // ── the audio route picker ──
    await chrome.click("[data-v3-call-route]");
    await chrome.until(`document.querySelectorAll("[data-v3-route-option]").length >= 2`, "the microphone picker");
    const picker = await chrome.page(`(() => {
      const el = document.querySelector("[data-v3-route-picker]");
      const r = el.getBoundingClientRect();
      return { options: [...el.querySelectorAll("[data-v3-route-option]")].map((o) => ({ id: o.dataset.v3RouteOption, text: o.textContent, on: o.hasAttribute("data-on") })), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0, cut: /polygon/.test(getComputedStyle(el).clipPath) };
    })()`);
    check(picker.inside && picker.cut, `cut-corner picker on screen with ${picker.options.length} choices (${picker.options.map((o) => o.text).join(", ")})`);
    const other = picker.options.find((o) => o.id !== "default" && !o.on);
    if (other) {
      await chrome.click(`[data-v3-route-option="${other.id}"]`);
      await sleep(1_500);
      const picked = await chrome.page(`({ open: !!document.querySelector("[data-v3-route-picker]"), stored: Object.entries(localStorage).find(([, value]) => value === ${JSON.stringify(other.id)})?.[0] ?? null })`);
      check(!picked.open && picked.stored !== null, `picking ${other.text} switches the mic now and keeps it (${picked.stored})`);
      await waitState(["LISTENING", "HEARING"], 10_000);
      check(true, "the call goes on on the new mic");
      await chrome.click("[data-v3-call-route]");
      await chrome.until(`!!document.querySelector("[data-v3-route-option='default']")`, "the picker again");
      await chrome.click(`[data-v3-route-option="default"]`);
      await sleep(800);
    } else check(false, "a second microphone to pick");
    await chrome.page(`document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);

    // ── mute ──
    await chrome.click("[data-v3-call-mute]");
    await waitState("MUTED", 5_000).catch(() => {});
    const muted = await chrome.page(`(() => { const b = document.querySelector("[data-v3-call-mute]"); const s = getComputedStyle(b); return { pressed: b.getAttribute("aria-pressed"), on: b.hasAttribute("data-on"), bg: s.backgroundColor, state: document.querySelector("[data-v3-call-state]").textContent, label: b.parentElement.textContent.trim() }; })()`);
    check(muted.pressed === "true" && muted.on && muted.state === "MUTED" && muted.label.toUpperCase() === "MUTED", `Mute mutes, clearly marked (${JSON.stringify(muted)})`);
    await chrome.click("[data-v3-call-mute]");
    await waitState(["LISTENING", "HEARING"], 8_000);
    check(true, "Mute again unmutes");

    // ── minimize to the strip ──
    await chrome.click("[data-v3-call-min]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !!document.querySelector("[data-v3-strip]")`, "the strip");
    const strip = await chrome.page(`(() => {
      const s = document.querySelector("[data-v3-strip]").getBoundingClientRect();
      const n = document.querySelector("[data-v3-nav]").getBoundingClientRect();
      const t = document.querySelector("[data-v3-strip-timer]");
      return { gap: n.top - s.bottom, above: s.bottom <= n.top + 0.5, timer: t.textContent, timerColor: getComputedStyle(t).color, wave: !!document.querySelector("[data-v3-strip] [data-v3-wave]"), mute: !!document.querySelector("[data-v3-strip-mute]"), end: getComputedStyle(document.querySelector("[data-v3-strip-end]")).backgroundColor, char: !!document.querySelector("[data-v3-char]"), overflow: document.documentElement.scrollWidth - innerWidth };
    })()`);
    check(strip.above && strip.gap <= 12, `the strip sits right above the tabs (${strip.gap.toFixed(1)} px)`);
    check(/^\d\d:\d\d$/.test(strip.timer) && strip.timerColor === CYAN, `strip: cyan timer (${strip.timer})`);
    check(strip.wave && strip.mute && strip.end === "rgb(255, 94, 84)", "strip: mini wave, mute, solid red end");
    check(!strip.char && strip.overflow <= 0, "minimized: Character A is gone, nothing overflows");
    const stripFrames = await frames("[data-v3-strip] [data-v3-wave]", 2_000);
    check(stripFrames > 0 && stripFrames <= 52, `strip wave is live, ≤ 25 fps (${stripFrames} frames in 2 s)`);
    await chrome.click("[data-v3-strip-mute]");
    await sleep(300);
    const stripMuted = await chrome.page(`document.querySelector("[data-v3-strip-mute]").getAttribute("aria-pressed")`);
    await chrome.click("[data-v3-strip-mute]");
    await sleep(300);
    const stripUnmuted = await chrome.page(`document.querySelector("[data-v3-strip-mute]").getAttribute("aria-pressed")`);
    check(stripMuted === "true" && stripUnmuted === "false", "strip: mute toggles");
    for (const tab of ["canvas", "agents"]) {
      await chrome.click(`[data-v3-tab='${tab}']`);
      await sleep(tab === "canvas" ? 800 : 200);
      const onTab = await chrome.page(`(() => { const s = document.querySelector("[data-v3-strip]")?.getBoundingClientRect(); const n = document.querySelector("[data-v3-nav]").getBoundingClientRect(); return s ? n.top - s.bottom : null; })()`);
      check(onTab !== null && onTab >= -0.5 && onTab <= 12, `${tab}: the strip stays above the tabs`);
    }

    // ── the strip opens the call again; the call's chat button goes to Chat ──
    await chrome.click("[data-v3-strip-open]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-strip]")`, "the call again");
    check(true, "tapping the strip opens the full call");
    await chrome.click("[data-v3-call-chat]");
    await chrome.until(`!!document.querySelector("[data-v3-strip]") && document.querySelector("[data-v3-tab='chat']").hasAttribute("data-on")`, "Chat with the strip");
    check(true, "the call's chat button minimizes it and opens Chat");
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-incall]")`, "the call from CALL");
    check(true, "CALL during a call opens it full screen");

    // ── End ──
    await chrome.click("[data-v3-call-end]");
    await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-strip]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end", 8_000);
    const ended = await chrome.page(`document.querySelector("[data-v3-call]").textContent.trim().toUpperCase()`);
    check(ended === "CALL", "End ends the call: no screen, no strip, CALL again");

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

const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`\nok: phase 2 holds (screenshots in ${SHOTS})`);
