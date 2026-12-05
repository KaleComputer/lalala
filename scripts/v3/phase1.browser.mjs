// lalala v3, phase 1: the chat-first screen on a phone (393 × 852 and 360 × 800) and a desktop
// (1440 × 900). Chat is the landing screen without sideways overflow; the top bar has the mark,
// LALALA, the "…" menu (Compact chat, Reset chat, Models and connections, Settings) and the yellow
// CALL; the list draws about 60 entries and older ones on scrolling up; the user's words sit right
// on cut plates (pictures as fixed-size thumbnails that open full), the brain's left as bare text
// under a cyan LALALA, with green card and cyan agent lines, a call line, the secret ask and the
// "new since you left" line; the composer grows to about 40% of the screen and then scrolls, takes a
// picture, and a send goes to the outbox without starting a call.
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

    // ── top bar ──
    const top = await chrome.page(`(() => {
      const call = document.querySelector("[data-v3-call]");
      return {
        mark: !!document.querySelector("[data-v3-top] .v3-mark path"),
        name: document.querySelector(".v3-brand b")?.textContent,
        call: call?.textContent.trim().toUpperCase(),
        callBg: call && getComputedStyle(call).backgroundColor,
        menu: !!document.querySelector("[data-v3-menu-button]"),
      };
    })()`);
    check(top.mark && top.name === "LALALA", "top bar: mark and LALALA");
    check(top.call === "CALL" && top.callBg === "rgb(255, 225, 53)", `top bar: yellow CALL (${top.call}, ${top.callBg})`);
    await chrome.click("[data-v3-menu-button]");
    await chrome.until(`!!document.querySelector("[data-v3-menu]")`, "the menu");
    const items = await chrome.page(`[...document.querySelectorAll("[data-v3-menu-item] > span")].map((s) => s.textContent)`);
    check(
      JSON.stringify(items) === JSON.stringify(["Compact chat", "Reset chat", "Models and connections", "Settings"]),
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

    // ── messages ──
    const messages = await chrome.page(`(() => {
      const list = document.querySelector(".v3-msgs").getBoundingClientRect();
      const me = [...document.querySelectorAll("[data-v3-message='user'] .v3-plate")].at(-1).getBoundingClientRect();
      const ai = document.querySelector("[data-v3-message='assistant']:not([data-streaming])");
      const aiText = ai.querySelector("p").getBoundingClientRect();
      const who = ai.querySelector(".v3-who");
      return {
        meRight: list.right - me.right,
        meLeft: me.left - list.left,
        aiLeft: aiText.left - list.left,
        who: who.textContent.trim().split(/\\s/)[0],
        whoColor: getComputedStyle(who).color,
        aiText: ai.querySelector("p").textContent,
        plateCut: getComputedStyle(document.querySelector(".v3-plate")).clipPath !== "none",
      };
    })()`);
    check(messages.meRight < 40 && messages.meLeft > 30, `user words on the right (${Math.round(messages.meLeft)} / ${Math.round(messages.meRight)} px)`);
    check(messages.plateCut, "user plates are cut");
    check(messages.aiLeft < 40 && messages.who === "LALALA" && messages.whoColor === "rgb(38, 243, 236)", `brain's words left under cyan LALALA (${messages.whoColor})`);
    check(!/\[|\]/.test(messages.aiText), `brain's tags never show ("${messages.aiText.slice(0, 50)}…")`);
    const refs = await chrome.page(`(() => {
      const made = [...document.querySelectorAll("[data-v3-ref='card']")].find((ref) => ref.textContent.includes("Speech bench results"));
      const card = made?.querySelector("b");
      const agent = document.querySelector("[data-v3-ref='agent'] b");
      return { card: card && getComputedStyle(card).color, agent: agent && getComputedStyle(agent).color, cardTitle: made?.querySelector("span")?.textContent };
    })()`);
    check(refs.card === "rgb(61, 255, 143)" && refs.cardTitle === "Speech bench results", `green card line (${refs.cardTitle})`);
    check(refs.agent === "rgb(38, 243, 236)", "cyan agent line");
    check(await chrome.page(`!!document.querySelector("[data-v3-divider='call']") && /call/i.test(document.querySelector("[data-v3-divider='call']").textContent)`), "call line");
    check(await chrome.page(`!!document.querySelector("[data-v3-divider='since']")`), "new since you left line");
    check(await chrome.page(`!!document.querySelector("[data-v3-ask] input[type=password]")`), "secret ask (yellow, needs you)");
    check(await chrome.page(`!!document.querySelector("[data-v3-message='assistant'][data-streaming] .v3-caret") && !/\\[/.test(document.querySelector("[data-v3-message='assistant'][data-streaming] p").textContent)`), "streaming reply with cyan cursor, half tag held back");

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
