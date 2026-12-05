// lalala v3, phase 1: the chat-first screen on a phone (393 × 852 and 360 × 800) and a desktop
// (1440 × 900). Chat is the landing screen without sideways overflow; the top bar has the mark,
// the "…" menu (Compact chat, Reset chat, Settings) and the yellow CALL of matching height; the
// stream has no sender or type labels, dim mono times below every item, right-aligned yellow-cut
// user plates (pictures as fixed-size thumbnails that open full), bare left-aligned assistant
// replies with grouped borderless card lines and one time below, borderless standalone result
// lines in reading sans, a pinned live line above the composer only while an agent is running,
// a standalone cut + button matching the cut composer box height, an even 1px tick rail above
// the bottom nav, and a composer that grows to about 40% and sends to the outbox without a call.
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
    await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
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

    // ── top bar & 3-item menu ──
    const top = await chrome.page(`(() => {
      const call = document.querySelector("[data-v3-call]");
      const menu = document.querySelector("[data-v3-menu-button]");
      const brand = document.querySelector("[data-v3-top] .v3-brand");
      const model = document.querySelector("[data-v3-model]");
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
        call: call?.textContent.trim().toUpperCase(),
        callBg: call && getComputedStyle(call).backgroundColor,
        callH: call?.getBoundingClientRect().height ?? 0,
        menuH: menu?.getBoundingClientRect().height ?? 0,
        callCut: cutOf(call),
        menuCut: cutOf(menu),
        modelCut: model && getComputedStyle(model).display !== "none" ? cutOf(model) : null,
      };
    })()`);
    check(top.mark && top.brandText === "" && !top.hasSubtitle, `top bar: Mark only, no LALALA/subtitle ("${top.brandText}")`);
    check(top.call === "CALL" && top.callBg === "rgb(255, 225, 53)", `top bar: yellow CALL (${top.call}, ${top.callBg})`);
    check(Math.abs(top.menuH - top.callH) <= 1, `top bar: … height matches CALL (${top.menuH.toFixed(1)} vs ${top.callH.toFixed(1)} px)`);
    const isCut8 = (c) => c !== null && c.tl === "8px" && c.br === "8px" && /^polygon\(0px 8px,\s*8px 0px/.test(c.clip);
    check(isCut8(top.callCut) && isCut8(top.menuCut) && (size.mobile || isCut8(top.modelCut)), `top bar: shared 8px TL+BR cuts (${JSON.stringify({ call: top.callCut?.tl, menu: top.menuCut?.tl, model: top.modelCut?.tl })})`);
    await chrome.click("[data-v3-menu-button]");
    await chrome.until(`!!document.querySelector("[data-v3-menu]")`, "the menu");
    const items = await chrome.page(`[...document.querySelectorAll("[data-v3-menu-item] > span")].map((s) => s.textContent)`);
    check(
      JSON.stringify(items) === JSON.stringify(["Compact chat", "Reset chat", "Settings"]),
      `menu: ${items.join(", ")}`,
    );
    const menuBox = await chrome.page(`(() => { const r = document.querySelector("[data-v3-menu]").getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; })()`);
    check(menuBox.l >= 0 && menuBox.r <= menuBox.w, "menu stays on screen");
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await chrome.until(`!document.querySelector("[data-v3-menu]")`, "the menu closing");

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
      const meMsg = [...document.querySelectorAll("[data-v3-message='user']")].at(-1);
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
      const resBtn = document.querySelector("[data-v3-ref='result']");
      const resWrap = resBtn?.closest(".v3-res");
      const resTitle = resBtn?.querySelector("span");
      const resTime = resWrap?.querySelector(".v3-meta");
      const resTimeRect = resTime?.getBoundingClientRect();
      const plateStyle = getComputedStyle(mePlate);
      const plateLine = getComputedStyle(mePlate, "::after").backgroundColor;
      const streamLabels = [...document.querySelectorAll(".v3-msgs b, .v3-msgs .v3-who, .v3-msgs .v3-go")].map((el) => el.textContent.trim().toUpperCase());
      const refTexts = [...document.querySelectorAll(".v3-msgs [data-v3-ref]")].map((el) => el.textContent.trim());
      return {
        whoCount: document.querySelectorAll(".v3-msgs .v3-who").length,
        streamLabels,
        refTexts,
        runningInStream: document.querySelectorAll(".v3-msgs [data-v3-ref='agent'][data-status='running']").length,
        meRight: list.right - me.right,
        meLeft: me.left - list.left,
        meTimeBelow: meTimeRect ? meTimeRect.top >= me.bottom - 1 : false,
        meTimeMono: meTime ? /Geist Mono/i.test(getComputedStyle(meTime).fontFamily) : false,
        plateCut: { tl: plateStyle.getPropertyValue("--cut-tl").trim(), br: plateStyle.getPropertyValue("--cut-br").trim(), clip: plateStyle.clipPath },
        plateLine,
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
        resTitleText: resTitle?.textContent,
        resTitleFont: resTitle && getComputedStyle(resTitle).fontFamily,
        resBorderless: resBtn ? getComputedStyle(resBtn).backgroundColor === "rgba(0, 0, 0, 0)" && getComputedStyle(resBtn).clipPath === "none" : false,
        resChevron: !!resBtn?.querySelector("svg.v3-icon"),
        resTimeBelow: resBtn && resTimeRect ? resTimeRect.top >= resBtn.getBoundingClientRect().bottom - 1 : false,
        resTimeMono: resTime ? /Geist Mono/i.test(getComputedStyle(resTime).fontFamily) : false,
      };
    })()`);
    const forbiddenLabel = (s) => /^(LALALA|CARD|OPEN|AGENT)$/i.test(s);
    const hasForbiddenRefWord = messages.refTexts.some((t) => /\b(CARD|OPEN ON CANVAS|AGENT)\b/i.test(t));
    check(messages.whoCount === 0 && !messages.streamLabels.some(forbiddenLabel) && !hasForbiddenRefWord, `zero .v3-who / LALALA / CARD / OPEN / AGENT labels in stream (${JSON.stringify(messages.streamLabels)})`);
    check(messages.runningInStream === 0, "running agent is not duplicated inside chat stream");
    check(messages.meRight < 40 && messages.meLeft > 30 && messages.meTimeBelow && messages.meTimeMono, `user plate right-aligned with mono time below (${Math.round(messages.meLeft)} / ${Math.round(messages.meRight)} px)`);
    check(isCut8(messages.plateCut) && /255,\s*225,\s*53|srgb 1 0\.88/.test(messages.plateLine), `user plate uses 8px TL+BR cut and yellow outline (${messages.plateLine})`);
    check(messages.aiLeft < 40 && messages.cardBelowText && messages.aiMetaCount === 1 && messages.aiTimeBelowCard && messages.aiTimeMono, "assistant bare left-aligned with grouped card line and ONE mono time below both");
    check(!/\[|\]/.test(messages.aiText), `brain's tags never show ("${messages.aiText.slice(0, 50)}…")`);
    const isGeistSans = (f) => typeof f === "string" && /Geist/i.test(f) && !/Geist Mono/i.test(f);
    check(messages.cardTitleText === "Speech bench results" && isGeistSans(messages.cardTitleFont) && messages.cardSqBg === "rgba(0, 0, 0, 0)" && messages.cardSqOutline === "rgb(61, 255, 143)" && messages.cardBorderless && messages.cardChevron, `borderless grouped card line in Geist sans with hollow green square (${messages.cardTitleText})`);
    check(messages.resTitleText === "Landing page fix is merged" && isGeistSans(messages.resTitleFont) && messages.resBorderless && messages.resChevron && messages.resTimeBelow && messages.resTimeMono, `borderless result row in Geist sans with mono time below (${messages.resTitleText})`);
    check(await chrome.page(`!!document.querySelector("[data-v3-divider='call']") && /call/i.test(document.querySelector("[data-v3-divider='call']").textContent)`), "call line");
    check(await chrome.page(`!!document.querySelector("[data-v3-divider='since']")`), "new since you left line");
    check(await chrome.page(`!!document.querySelector("[data-v3-ask] input[type=password]")`), "secret ask (yellow, needs you)");
    check(await chrome.page(`!!document.querySelector("[data-v3-message='assistant'][data-streaming] .v3-caret") && !/\\[/.test(document.querySelector("[data-v3-message='assistant'][data-streaming] p").textContent)`), "streaming reply with cyan cursor, half tag held back");

    // ── shared 8px cuts, composer geometry (+ === composer box), even 1px tick rail, pinned live line ──
    const chromeGeom = await chrome.page(`(() => {
      const plus = document.querySelector("[data-v3-plus]");
      const frame = document.querySelector("[data-v3-composer-frame]");
      const box = document.querySelector("[data-v3-composer-box]");
      const send = document.querySelector("[data-v3-composer] .v3-send");
      const live = document.querySelector("[data-v3-live]");
      const liveWrap = live?.closest(".v3-live-wrap");
      const liveSq = live?.querySelector(".v3-sq");
      const liveTitle = live?.querySelector(".v3-live-title");
      const liveTime = live?.querySelector("time");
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
      const lr = live?.getBoundingClientRect();
      return {
        plusCut: cutOf(plus),
        boxCut: cutOf(box),
        sendCut: cutOf(send),
        boxSurfaceBg: boxSurface?.backgroundImage ?? "",
        frameBrackets: frameL?.width === "4px" && frameR?.width === "4px" && frameL?.borderLeftWidth === "1px" && frameR?.borderRightWidth === "1px",
        plusH: pr?.height ?? 0,
        boxH: br?.height ?? 0,
        plusTop: pr?.top ?? 0,
        boxTop: br?.top ?? 0,
        liveAboveComposer: lr && br ? lr.bottom <= br.top + 1 : false,
        liveBg: liveWrap && getComputedStyle(liveWrap).backgroundColor,
        liveSqBg: liveSq && getComputedStyle(liveSq).backgroundColor,
        liveTitleText: liveTitle?.textContent ?? "",
        liveTitleFont: liveTitle && getComputedStyle(liveTitle).fontFamily,
        liveTimeText: liveTime?.textContent ?? "",
        liveTimeColor: liveTime && getComputedStyle(liveTime).color,
        liveTimeFont: liveTime && getComputedStyle(liveTime).fontFamily,
        liveChevron: !!live?.querySelector("svg.v3-icon"),
        railBg: rail?.backgroundImage ?? "",
        railTop: rail?.top ?? "",
      };
    })()`);
    check(isCut8(chromeGeom.plusCut) && isCut8(chromeGeom.boxCut) && isCut8(chromeGeom.sendCut), "standalone +, composer box, and send button all use 8px TL+BR cut");
    check(chromeGeom.frameBrackets && /repeating-linear-gradient/.test(chromeGeom.boxSurfaceBg), "composer box carries the bar-box chrome (side brackets, scanlines, tick rail)");
    check(Math.abs(chromeGeom.plusH - chromeGeom.boxH) <= 1 && Math.abs(chromeGeom.plusTop - chromeGeom.boxTop) <= 1, `+ matches composer box height and top (${chromeGeom.plusH.toFixed(1)} vs ${chromeGeom.boxH.toFixed(1)} px, top ${chromeGeom.plusTop.toFixed(1)} vs ${chromeGeom.boxTop.toFixed(1)})`);
    check(
      chromeGeom.liveAboveComposer &&
        chromeGeom.liveBg === "rgb(7, 6, 6)" &&
        chromeGeom.liveSqBg === "rgb(38, 243, 236)" &&
        chromeGeom.liveTitleText.includes("Pricing page") &&
        isGeistSans(chromeGeom.liveTitleFont) &&
        /^\d+s|\d+m/.test(chromeGeom.liveTimeText) &&
        chromeGeom.liveTimeColor === "rgb(38, 243, 236)" &&
        /Geist Mono/i.test(chromeGeom.liveTimeFont ?? "") &&
        chromeGeom.liveChevron,
      `pinned live line above composer with opaque bg, cyan sq, Geist title, cyan mono time, chevron (${chromeGeom.liveTitleText} · ${chromeGeom.liveTimeText})`,
    );
    check(/repeating-linear-gradient/.test(chromeGeom.railBg) && /1px/.test(chromeGeom.railBg) && chromeGeom.railTop.startsWith("-"), `even 1px tick rail above bottom nav (top ${chromeGeom.railTop})`);

    // Pinned live line disappears when no agent is running, and returns when one runs.
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      window.__savedAgents = s.agents;
      applyBridgeEvent({ type: "hello", connected: s.connected, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: s.asks, agents: [], inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`!document.querySelector("[data-v3-live]")`, "pinned live line disappearing when idle");
    check(true, "pinned live line disappears when no agent is running");
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      applyBridgeEvent({ type: "hello", connected: s.connected, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: s.asks, agents: window.__savedAgents, inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`!!document.querySelector("[data-v3-live]")`, "pinned live line returning");

    // ── pictures: fixed boxes, a tap opens the full one ──
    const thumb = await chrome.page(`(() => { const t = [...document.querySelectorAll("[data-v3-thumb]")].at(-1); const r = t.getBoundingClientRect(); return { w: r.width, h: r.height, ratio: getComputedStyle(t).aspectRatio }; })()`);
    check(thumb.w > 100 && Math.abs(thumb.w / thumb.h - 4 / 3) < 0.05, `picture in a fixed 4:3 box (${Math.round(thumb.w)}×${Math.round(thumb.h)})`);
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
    check(two > one, `composer grows with the text (${Math.round(one)} → ${Math.round(two)} px)`);
    check(big.scrolls && big.h <= big.vh * 0.41 && big.h >= big.vh * 0.3, `composer stops near 40% and scrolls (${Math.round(big.h)} of ${big.vh} px)`);

    // ── a picture through +, then a send that goes to the outbox, no call ──
    const { root: doc } = await chrome.cdp("DOM.getDocument", { depth: 1 });
    const { nodeId } = await chrome.cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "[data-v3-composer] input[type=file]" });
    await chrome.cdp("DOM.setFileInputFiles", { nodeId, files: [picture] });
    await chrome.until(`!!document.querySelector("[data-v3-attachment='image'] img")`, "the picked picture");
    check(true, "+ attaches a picture as a thumbnail");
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

    // ── clicking the pinned live line switches to Agents ──
    await chrome.click("[data-v3-live]");
    await chrome.until(`document.querySelector("[data-v3-tab='agents']").hasAttribute("data-on")`, "Agents tab from pinned live line");
    check(true, "clicking [data-v3-live] switches to Agents tab");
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
