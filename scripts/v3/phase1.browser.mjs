// lalala v3, phase 1: the chat-first screen on a phone (393 × 852 and 360 × 800) and a desktop
// (1440 × 900). Chat is the landing screen without sideways overflow; the top bar has the mark,
// Settings and the yellow CALL of matching height (compact and reset live in Settings); the
// stream has no sender or type labels, dim mono times below every item, right-aligned yellow-cut
// user plates (pictures as fixed-size thumbnails that open full), bare left-aligned assistant
// replies with grouped borderless card lines and one time below, no agent, result or live lines
// in the chat (agents are the Agents tab's; its badge counts only the agents waiting on you), the +
// inside the cut composer box on the send's line, no tick rail over the tabs
// (at the bottom on a phone, in the top bar on a desktop), and a composer that grows to about 40% and sends to the outbox without a call.
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome; the
// brain thread is a fixture in the page (scripts/v3/fixture.mjs), the real event stream blocked.
// Run: node scripts/v3/phase1.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { NOT_ON_CHAT, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, shot: "phase1-phone.png" },
  { name: "small phone", width: 360, height: 800, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false, shot: "phase1-desk.png" },
];

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    // The fixture is the brain thread: the real stream would replace it with "not paired".
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    // A test picture for the composer's file picker.
    const picture = NodePath.join(NodeOS.tmpdir(), `lalala-v3-pic-${process.pid}.png`);
    NodeFS.writeFileSync(
      picture,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHUlEQVR4nGP4z8DwnxLMMGrAqAGjBowaMGoAkhkAWRL/Ae0Vg2kAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");

    // ── landing: Chat, no sideways overflow ──
    check(await chrome.page(`document.querySelector("[data-v3-tab='chat']").hasAttribute("data-on") && !!document.querySelector("[data-v3-chat]")`), "lands on Chat");

    // ── the brain thread ──
    const seeded = await chrome.page(seedSource({ turns: 120 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    await sleep(300);
    const overflow = await chrome.page(`(() => {
      const width = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll("[data-v3] *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > width + 0.5 || r.left < -0.5) && !el.closest("[data-v3-list]") ; }).map((el) => el.className || el.tagName);
      const list = document.querySelector("[data-v3-list]");
      return { page: document.documentElement.scrollWidth - width, list: list.scrollWidth - list.clientWidth, wide: wide.slice(0, 5) };
    })()`);
    check(overflow.page <= 0 && overflow.list <= 0 && overflow.wide.length === 0, `no sideways overflow (${JSON.stringify(overflow)})`);

    // ── top bar: at most 4 icon-only buttons with aria-label & title, no "…" dots menu ──
    const top = await chrome.page(`(() => {
      const topEl = document.querySelector("[data-v3-top]");
      const buttons = [...topEl.querySelectorAll("button")];
      const call = document.querySelector("[data-v3-call]");
      const brand = document.querySelector("[data-v3-top] .v3-brand");
      const cutOf = (el) => {
        if (!el) return null;
        const s = getComputedStyle(el);
        return {
          tl: s.getPropertyValue("--cut-tl").trim(),
          br: s.getPropertyValue("--cut-br").trim(),
          clip: s.clipPath,
        };
      };
      return {
        mark: !!document.querySelector("[data-v3-top] .v3-mark path"),
        brandText: brand?.textContent.trim() ?? "",
        hasSubtitle: !!document.querySelector("[data-v3-subtitle]"),
        hasDotsMenu: !!document.querySelector("[data-v3-menu-button]"),
        hasModelChip: !!document.querySelector("[data-v3-model]"),
        buttonCount: buttons.length,
        arias: buttons.map((b) => b.getAttribute("aria-label") ?? ""),
        allIconOnly: buttons.every(
          (b) =>
            !!b.querySelector("svg") &&
            b.textContent.trim() === "" &&
            (b.getAttribute("aria-label") ?? "").length > 0 &&
            (b.getAttribute("title") ?? "").length > 0,
        ),
        heights: buttons.map((b) => b.getBoundingClientRect().height),
        cuts: buttons.map(cutOf),
        callText: call?.textContent.trim() ?? "",
        callAria: call?.getAttribute("aria-label") ?? "",
        callBg: call && getComputedStyle(call).backgroundColor,
      };
    })()`);
    check(top.mark && top.brandText === "" && !top.hasSubtitle, `top bar: lalala's mark, no LALALA or subtitle ("${top.brandText}")`);
    const edges = await chrome.page(`(() => { const t = document.querySelector("[data-v3-top]").getBoundingClientRect(); const m = document.querySelector("[data-v3-brand]").getBoundingClientRect(); const s = document.querySelector("[data-v3-top] [data-v3-settings]").getBoundingClientRect(); const c = document.querySelector("[data-v3-top] [data-v3-call]").getBoundingClientRect(); return { mark: Math.round(m.left - t.left), gap: Math.round(c.left - s.right), settings: document.querySelectorAll("[data-v3-settings]").length }; })()`);
    check(edges.mark >= 0 && edges.mark <= 24 && edges.gap >= 0 && edges.gap <= 16 && edges.settings === 1, `top bar: the mark at the bar's left edge, the one Settings just left of the call (${JSON.stringify(edges)})`);
    check(!top.hasDotsMenu && !top.hasModelChip, "top bar: no dots menu and no extra model chip");
    check(
      top.buttonCount <= 2 &&
        top.allIconOnly &&
        JSON.stringify(top.arias) === JSON.stringify(["Settings", "Start a call (Ctrl+Option+V)"]),
      `top bar: 2 icon-only buttons with aria-label & title, compact and reset live in Settings (${top.arias.join(", ")})`,
    );
    const edge = await chrome.page(`(() => { const t = document.querySelector("[data-v3-top]").getBoundingClientRect(); const c = document.querySelector("[data-v3-call]").getBoundingClientRect(); return Math.round(t.right - c.right); })()`);
    check(edge >= 0 && edge <= 24, `top bar: CALL at the bar's right edge (${edge} px in)`);
    check(top.callText === "" && /start a call/i.test(top.callAria) && top.callBg === "rgb(255, 225, 53)", `top bar: yellow icon-only CALL (${top.callAria}, ${top.callBg})`);
    check(Math.max(...top.heights) - Math.min(...top.heights) <= 1, `top bar: matching button heights (${top.heights.map((h) => h.toFixed(1)).join(", ")} px)`);
    const isCut8 = (c) => c !== null && c.tl === "8px" && c.br === "8px" && /^polygon\(0px 8px,\s*8px 0px/.test(c.clip);
    check(top.cuts.every(isCut8), `top bar: shared 8px TL+BR cuts (${top.cuts.map((c) => c?.tl).join(", ")})`);

    // ── the virtualized list ──
    const drawn = await chrome.page(`document.querySelectorAll(".v3-row").length`);
    const hasOldestAtBottom = await chrome.page(`document.querySelector(".v3-msgs").textContent.includes("Question number 0 ")`);
    check(seeded > 200 && drawn <= 70 && !hasOldestAtBottom, `list virtualizes (${drawn} of ${seeded}+ rows)`);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = 0; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(400);
    const topState = await chrome.page(`({
      drawn: document.querySelectorAll(".v3-row").length,
      hasOldest: document.querySelector(".v3-msgs").textContent.includes("Question number 0 "),
    })`);
    check(topState.hasOldest && topState.drawn <= 70, `scrolling up draws oldest while keeping DOM bounded (${topState.drawn} rows)`);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(400);

    // ── messages, stream minimalism, timestamps below, grouped card line, reading-font results ──
    const messages = await chrome.page(`(() => {
      const list = document.querySelector(".v3-msgs").getBoundingClientRect();
      // A words-only message (one with pictures is as wide as the column).
      const meMsg = [...document.querySelectorAll("[data-v3-message='user']")].filter((m) => !m.querySelector("[data-pics]")).at(-1);
      const mePlate = meMsg.querySelector(".v3-plate");
      const me = mePlate.getBoundingClientRect();
      const meTime = meMsg.querySelector(".v3-meta");
      const meTimeRect = meTime?.getBoundingClientRect();
      const aiCardMsg = [...document.querySelectorAll("[data-v3-message='assistant']:not([data-streaming])")].find((el) => el.querySelector("[data-v3-ref='card']")?.textContent.includes("Speech bench results"));
      const aiTextEl = aiCardMsg.querySelector("p");
      const aiText = aiTextEl.getBoundingClientRect();
      const cardBtn = aiCardMsg.querySelector("[data-v3-ref='card']");
      const cardRect = cardBtn.getBoundingClientRect();
      const cardSq = cardBtn.querySelector(".v3-sq");
      const cardTitle = cardBtn.querySelector("span");
      const aiMetas = [...aiCardMsg.querySelectorAll(".v3-meta")];
      const aiTimeRect = aiMetas[0]?.getBoundingClientRect();
      const plateStyle = getComputedStyle(mePlate);
      const plateLine = getComputedStyle(mePlate, "::after").backgroundColor;
      const plateBg = plateStyle.backgroundColor;
      const streamLabels = [...document.querySelectorAll(".v3-msgs b, .v3-msgs .v3-who, .v3-msgs .v3-go")].map((el) => el.textContent.trim().toUpperCase());
      const refTexts = [...document.querySelectorAll(".v3-msgs [data-v3-ref]")].map((el) => el.textContent.trim());
      return {
        whoCount: document.querySelectorAll(".v3-msgs .v3-who").length,
        streamLabels,
        refTexts,
        agentRows: document.querySelectorAll("[data-v3-ref='agent'], [data-v3-ref='result'], [data-v3-live]").length,
        landingInChat: (document.querySelector(".v3-msgs")?.textContent ?? "").includes("Landing page fix is merged"),
        meRight: list.right - me.right,
        meLeft: me.left - list.left,
        meTimeBelow: meTimeRect ? meTimeRect.top >= me.bottom - 1 : false,
        meTimeMono: meTime ? /Geist Mono/i.test(getComputedStyle(meTime).fontFamily) : false,
        plateCut: { tl: plateStyle.getPropertyValue("--cut-tl").trim(), br: plateStyle.getPropertyValue("--cut-br").trim(), clip: plateStyle.clipPath },
        plateLine,
        plateBg,
        aiLeft: aiText.left - list.left,
        aiText: aiTextEl.textContent,
        aiMetaCount: aiMetas.length,
        cardBelowText: cardRect.top >= aiText.bottom - 1,
        aiTimeBelowCard: aiTimeRect ? aiTimeRect.top >= cardRect.bottom - 1 : false,
        aiTimeMono: aiMetas[0] ? /Geist Mono/i.test(getComputedStyle(aiMetas[0]).fontFamily) : false,
        cardTitleText: cardTitle?.textContent,
        cardTitleFont: cardTitle && getComputedStyle(cardTitle).fontFamily,
        cardSqBg: cardSq && getComputedStyle(cardSq).backgroundColor,
        cardSqOutline: cardSq && getComputedStyle(cardSq).outlineColor,
        cardBorderless: getComputedStyle(cardBtn).backgroundColor === "rgba(0, 0, 0, 0)" && getComputedStyle(cardBtn).clipPath === "none",
        cardChevron: !!cardBtn.querySelector("svg.v3-icon"),
      };
    })()`);
    const forbiddenLabel = (s) => /^(LALALA|CARD|OPEN|AGENT)$/i.test(s);
    const hasForbiddenRefWord = messages.refTexts.some((t) => /\b(CARD|OPEN ON CANVAS|AGENT)\b/i.test(t));
    check(messages.whoCount === 0 && !messages.streamLabels.some(forbiddenLabel) && !hasForbiddenRefWord, `zero .v3-who / LALALA / CARD / OPEN / AGENT labels in stream (${JSON.stringify(messages.streamLabels)})`);
    check(messages.agentRows === 0 && !messages.landingInChat, "no agent, result or live lines in the chat (they are the Agents tab's)");
    check(messages.meRight < 40 && messages.meLeft > 30 && messages.meTimeBelow && messages.meTimeMono, `user plate right-aligned with mono time below (${Math.round(messages.meLeft)} / ${Math.round(messages.meRight)} px)`);
    check(isCut8(messages.plateCut) && messages.plateLine === messages.plateBg, `user plate keeps the 8px TL+BR cut, its line the plate's own colour (no outline: ${messages.plateLine} on ${messages.plateBg})`);
    check(messages.aiLeft < 40 && messages.cardBelowText && messages.aiMetaCount === 1 && messages.aiTimeBelowCard && messages.aiTimeMono, "assistant bare left-aligned with grouped card line and ONE mono time below both");
    check(!/\[|\]/.test(messages.aiText), `brain's tags never show ("${messages.aiText.slice(0, 50)}…")`);
    const isGeistSans = (f) => typeof f === "string" && /Geist/i.test(f) && !/Geist Mono/i.test(f);
    check(messages.cardTitleText === "Speech bench results" && isGeistSans(messages.cardTitleFont) && messages.cardSqBg === "rgba(0, 0, 0, 0)" && messages.cardSqOutline === "rgb(61, 255, 143)" && messages.cardBorderless && messages.cardChevron, `borderless grouped card line in Geist sans with hollow green square (${messages.cardTitleText})`);
    const callLines = await chrome.page(`[...document.querySelectorAll("[data-v3-divider='call']")].map((d) => d.dataset.edge + ": " + d.textContent.trim())`);
    check(
      callLines.some((t) => /^start: Call started · \d\d:\d\d$/.test(t)) && callLines.some((t) => /^end: Call ended · \d+ min · \d+ turns?$/.test(t)),
      `call lines: started before, ended after (${callLines.join(" | ")})`,
    );
    check(await chrome.page(`!!document.querySelector("[data-v3-divider='since']")`), "new since you left line");
    check(await chrome.page(`!!document.querySelector("[data-v3-ask] input[type=password]")`), "secret ask (yellow, needs you)");
    check(await chrome.page(`!!document.querySelector("[data-v3-message='assistant'][data-streaming] .v3-caret") && !/\\[/.test(document.querySelector("[data-v3-message='assistant'][data-streaming] p").textContent)`), "streaming reply with cyan cursor, half tag held back");

    // ── shared 8px cuts, the empty composer as one row (+, the words, mic, round send), no tick rail ──
    const chromeGeom = await chrome.page(`(() => {
      const plus = document.querySelector("[data-v3-plus]");
      const frame = document.querySelector("[data-v3-composer-frame]");
      const box = document.querySelector("[data-v3-composer-box]");
      const send = document.querySelector("[data-v3-composer] .v3-send");
      const mic = document.querySelector("[data-v3-mic]");
      const field = document.querySelector("[data-v3-composer] textarea");
      const nav = document.querySelector("[data-v3-nav]");
      const rail = nav ? getComputedStyle(nav, "::before") : null;
      const boxSurface = box ? getComputedStyle(box, "::before") : null;
      const frameL = frame ? getComputedStyle(frame, "::before") : null;
      const frameR = frame ? getComputedStyle(frame, "::after") : null;
      const cutOf = (el) => {
        if (!el) return null;
        const s = getComputedStyle(el);
        return { tl: s.getPropertyValue("--cut-tl").trim(), br: s.getPropertyValue("--cut-br").trim(), clip: s.clipPath };
      };
      const pr = plus?.getBoundingClientRect();
      const br = box?.getBoundingClientRect();
      return {
        plusCut: cutOf(plus),
        boxCut: cutOf(box),
        sendCut: cutOf(send),
        boxSurfaceBg: boxSurface?.backgroundImage ?? "",
        frameBrackets: frameL?.content !== "none" || frameR?.content !== "none",
        plusInBox: !!pr && !!br && pr.left >= br.left && pr.right <= br.right && pr.top >= br.top && pr.bottom <= br.bottom,
        boxH: br?.height ?? 0,
        order: !!pr && !!field && !!mic && !!send && pr.right <= field.getBoundingClientRect().left && field.getBoundingClientRect().right <= mic.getBoundingClientRect().left && mic.getBoundingClientRect().right <= send.getBoundingClientRect().left,
        sendCutCorners: !!send && getComputedStyle(send).borderTopLeftRadius === "0px" && /polygon/.test(getComputedStyle(send).clipPath),
        micIconOnly: !!mic && mic.textContent.trim() === "" && !!mic.querySelector("svg") && !!mic.getAttribute("aria-label"),
        railBg: rail?.backgroundImage ?? "",
        railTop: rail?.top ?? "",
      };
    })()`);
    check(isCut8(chromeGeom.boxCut) && chromeGeom.sendCutCorners, "composer card uses the 8px TL+BR cut, the send has cut corners");
    check(!chromeGeom.frameBrackets && !/repeating-linear-gradient/.test(chromeGeom.boxSurfaceBg), "a plain card: no side brackets, scanlines or tick rail");
    check(chromeGeom.plusInBox && chromeGeom.order && chromeGeom.boxH <= 50, `empty, one row: + left, the words, mic and send right (${chromeGeom.boxH.toFixed(0)} px)`);
    check(chromeGeom.micIconOnly, "the mic is icon-only with a label");
    check(chromeGeom.railBg === "none" || chromeGeom.railBg === "", `no tick rail over the tabs (${chromeGeom.railBg})`);

    // The Agents badge: only the agents waiting on you (a running one is no badge).
    check(!(await chrome.page(`!!document.querySelector("[data-v3-badge]")`)), "no Agents badge while agents only run");
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      window.__savedAgents = s.agents;
      applyBridgeEvent({ type: "hello", connected: s.connected, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: s.asks, agents: s.agents.map((a) => ({ ...a, status: "waiting" })), inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`document.querySelector("[data-v3-badge]")?.textContent === "1"`, "the Agents badge for an agent waiting on you");
    check(await chrome.page(`!document.querySelector("[data-v3-ref='agent'], [data-v3-live]")`), "a waiting agent stays out of the chat too");
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      applyBridgeEvent({ type: "hello", connected: s.connected, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: s.asks, agents: window.__savedAgents, inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`!document.querySelector("[data-v3-badge]")`, "the Agents badge going when nothing waits");

    // ── pictures: fixed boxes, a tap opens the full one ──
    const thumb = await chrome.page(`(() => { const t = [...document.querySelectorAll("[data-v3-thumb]")].at(-1); const r = t.getBoundingClientRect(); return { w: r.width, h: r.height, ratio: getComputedStyle(t).aspectRatio }; })()`);
    check(thumb.w > 100 && Math.abs(thumb.w / thumb.h - 4 / 3) < 0.05, `picture whole at its own 4:3 shape (${Math.round(thumb.w)}×${Math.round(thumb.h)})`);
    check(await chrome.page(`!!document.querySelector("[data-v3-file]")`), "file as a named line");
    await chrome.page(`[...document.querySelectorAll("[data-v3-thumb]")].at(-1).scrollIntoView({ block: "center" })`);
    await chrome.page(`[...document.querySelectorAll("[data-v3-thumb]")].at(-1).click()`);
    await chrome.until(`!!document.querySelector("[data-v3-lightbox] img")`, "the full picture");
    check(true, "a picture opens full");
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await chrome.until(`!document.querySelector("[data-v3-lightbox]")`, "the full picture closing");
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(300);

    if (size.shot) await chrome.screenshot(NodePath.join(SHOTS, size.shot));

    // ── the composer grows to ~40% and scrolls ──
    const one = await chrome.page(`document.querySelector("[data-v3-composer] textarea").getBoundingClientRect().height`);
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await chrome.cdp("Input.insertText", { text: "Keep the three columns, put the free plan first and let the middle one stand out a little more. ".repeat(3).trim() });
    await sleep(200);
    const two = await chrome.page(`document.querySelector("[data-v3-composer] textarea").getBoundingClientRect().height`);
    await chrome.cdp("Input.insertText", { text: "\nline".repeat(40) });
    await sleep(200);
    const big = await chrome.page(`(() => { const f = document.querySelector("[data-v3-composer] textarea"); return { h: f.getBoundingClientRect().height, scrolls: f.scrollHeight > f.clientHeight + 1, vh: innerHeight }; })()`);
    check(one <= 38 && two >= 80 && big.h > two, `composer is one line at rest, three as you type, and grows with the words (${Math.round(one)} → ${Math.round(two)} → ${Math.round(big.h)} px)`);
    check(big.scrolls && big.h <= big.vh * 0.41 && big.h >= big.vh * 0.3, `composer stops near 40% and scrolls (${Math.round(big.h)} of ${big.vh} px)`);

    // ── a picture through +, then a send that goes to the outbox, no call ──
    const { root: doc } = await chrome.cdp("DOM.getDocument", { depth: 1 });
    const { nodeId } = await chrome.cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "[data-v3-composer] input[type=file]" });
    await chrome.cdp("DOM.setFileInputFiles", { nodeId, files: [picture] });
    await chrome.until(`!!document.querySelector("[data-v3-attachment='image'] img")`, "the picked picture");
    const att = await chrome.page(`(() => {
      const a = document.querySelector("[data-v3-attachments]").getBoundingClientRect();
      const box = document.querySelector("[data-v3-composer-box]").getBoundingClientRect();
      return { outside: a.bottom <= box.top, right: Math.abs(a.right - box.right) <= 1, cut: document.querySelector("[data-v3-attachment='image']").hasAttribute("data-cut"), words: document.querySelector("[data-v3-composer] textarea").value };
    })()`);
    check(att.outside && att.right && att.cut, "+ attaches a picture: a small preview outside the box at its top right, lalala's corner");
    check(/\[image: [^\]]+\] $/.test(att.words), `…and only its name goes into the words, at the cursor (${att.words.slice(-40)})`);
    await chrome.page(`(() => { const f = document.querySelector("[data-v3-composer] textarea"); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(f, ""); f.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await chrome.cdp("Input.insertText", { text: "phase one test words" });
    await sleep(100);
    await chrome.click("[data-v3-composer] .v3-send");
    await chrome.until(`[...document.querySelectorAll("[data-v3-message='user'][data-pending]")].some((m) => m.textContent.includes("phase one test words"))`, "the sent words in the chat");
    const sent = await chrome.page(`(() => ({
      field: document.querySelector("[data-v3-composer] textarea").value,
      held: (() => { try { return localStorage.getItem("lalala:outbox") ?? Object.keys(localStorage).filter((k) => k.includes("outbox")).map((k) => localStorage.getItem(k)).join(""); } catch { return ""; } })(),
      picture: !!document.querySelector("[data-v3-message='user'][data-pending] [data-v3-thumb]"),
      live: document.querySelector("[data-v3-call]").hasAttribute("data-live"),
      speech: performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname),
    }))()`);
    check(sent.field === "" && sent.picture, "send clears the field; the words and picture show at once");
    check(sent.held.includes("phase one test words"), "the words are in the durable outbox");
    const loaded = sent.speech.filter((path) => NOT_ON_CHAT.some((pattern) => pattern.test(path)));
    check(!sent.live && loaded.length === 0, `no call started, no speech, canvas or settings code loaded${loaded.length ? ` (${loaded.join(", ")})` : ""}`);

  } finally {
    await chrome.close();
  }
}

NodeFS.mkdirSync(SHOTS, { recursive: true });
const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} catch (error) {
  failures.push(String(error?.stack ?? error));
  console.error(error);
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.error(`\nphase 1 failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`\nok: v3 chat-first screen holds on phone and desktop (screenshots in ${SHOTS})`);
