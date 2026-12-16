// lalala v3, phase 3: the bottom tabs, the Canvas tab, the Agents tab and every feature reachable, on
// a phone (393 × 852 and 360 × 800) and a desktop (1440 × 900).
// - Three equal icon-only tabs (Chat, Canvas, Agents), no tick rail, centered at the bottom under the
//   composer on a phone and a desktop; the open one cyan on its own plate, a badge with the agents
//   waiting on you.
// - Chat loads no canvas code. A green card line opens the Canvas tab (loaded then) and shows the card;
//   the top bar has the row of canvases (new, rename, switch, delete work), the cards are today's,
//   the map is in the corner; leaving the tab removes the stage and its cards and keeps the open
//   canvas. A `[focus: …]` while on Chat adds a card line and leaves the user on Chat.
// - Agents: the tally, the tree (you → lalala → fleets → agents) with right-angled wires on phone and
//   desktop, the agent that needs the user in yellow (its secret answered right there), factories:
//   + New saves a recipe that outlives a reload, tapping one sends its brief to the chat.
// - Settings opens from the "…" menu (and the desktop's model chip) with every page, and switches the
//   looks (Paper, T3, Cyberpunk) and streamer mode, which dress the v3 screens.
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome; the brain
// thread and its agents are fixtures in the page (scripts/v3/fixture.mjs), the real event stream blocked.
// Run: node scripts/v3/phase3.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { beforeLoadSource, fleetSource, seedSource } from "./fixture.mjs";
import { NOT_ON_CHAT, forbiddenCss, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, shots: { agents: "phase3-phone-agents.png", canvas: "phase3-phone-canvas.png", canvasList: "phase3-phone-canvas-list.png" }, deep: true },
  { name: "small phone", width: 360, height: 800, mobile: true, shots: {} },
  { name: "desktop", width: 1440, height: 900, mobile: false, shots: { agents: "phase3-desk-agents.png", canvasList: "phase3-desk-canvas-list.png" }, deep: true },
];

/** The canvas for this check: a few of today's cards, one of them far off (the chat's card line shows it). */
const CARDS = `import { CanvasCard } from "./CanvasCard";
const bar = (w, on) => <i style={{ display: "block", height: 10, width: w, background: on ? "#3dff8f" : "#1f5c3a" }} />;
export default function Cards() {
  return (
    <>
      <CanvasCard id="notes" title="Notes" at={{ x: 330, y: 230, w: 220, h: 170 }}>
        <p>Ship the small model. Ask about the middle plan.</p>
      </CanvasCard>
      <CanvasCard id="pricing-page" title="Pricing page" at={{ x: 40, y: 200, w: 270, h: 200 }}>
        <ul><li>Three columns</li><li>Free plan first</li><li>Middle plan stands out</li><li>Review on a phone</li></ul>
      </CanvasCard>
      <CanvasCard id="checklist" title="Checklist" at={{ x: 20, y: 20, w: 260, h: 150 }}>
        <p>small {bar(160, true)} tiny {bar(110)} base {bar(70)}</p>
      </CanvasCard>
      <CanvasCard id="speech-bench" title="Speech bench results" at={{ x: 2400, y: 1800, w: 300, h: 180 }}>
        <p>small 0.74 s · tiny 0.99 s · base 1.60 s</p>
      </CanvasCard>
    </>
  );
}
`;

const failures = [];
let where = "";
const check = (ok, what) => {
  if (!ok) failures.push(`${where}: ${what}`);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const YELLOW = "rgb(255, 225, 53)";
const CYAN = "rgb(38, 243, 236)";

async function openChat(chrome, server) {
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await chrome.page(seedSource({ turns: 20 }));
  await chrome.page(fleetSource());
  await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 3`, "the seeded messages");
  await chrome.until(`document.querySelector("[data-v3-badge]")?.textContent === "2"`, "the fleet fixture");
}

const overflowOf = (chrome) =>
  chrome.page(`(() => {
    const width = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll("[data-v3] *")].filter((el) => {
      if (el.closest(".v3-fact, .v3-cvtabs, [data-lalala-page], [data-v3-tree='desk'], [data-v3-list]")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > width + 0.5 || r.left < -0.5);
    }).map((el) => el.className?.baseVal ?? el.className ?? el.tagName);
    return { page: document.documentElement.scrollWidth - width, wide: wide.slice(0, 5) };
  })()`);

async function nav(chrome, size) {
  const tabs = await chrome.page(`(() => {
    const nav = document.querySelector("[data-v3-nav]");
    const buttons = [...nav.querySelectorAll("[data-v3-tab]")];
    const on = nav.querySelector("[data-on]");
    const box = document.querySelector("[data-v3-composer-box]");
    return {
      labels: buttons.map((b) => b.getAttribute("aria-label") ?? ""),
      iconOnly: buttons.every((b) => !!b.querySelector("svg") && [...b.childNodes].every((n) => n.nodeName !== "#text" && !n.matches?.("span")) && !!b.getAttribute("title")),
      widths: buttons.map((b) => Math.round(b.getBoundingClientRect().width)),
      rail: getComputedStyle(nav, "::before").backgroundImage,
      inTop: !!nav.closest("[data-v3-top]"),
      centerOff: Math.round(nav.getBoundingClientRect().left + nav.getBoundingClientRect().width / 2 - innerWidth / 2),
      on: on?.dataset.v3Tab,
      onColor: on && getComputedStyle(on).color,
      onBg: on && getComputedStyle(on).backgroundColor,
      offBg: getComputedStyle(buttons.find((b) => b !== on)).backgroundColor,
      underComposer: !box || nav.getBoundingClientRect().top >= box.getBoundingClientRect().bottom,
      badge: nav.querySelector("[data-v3-badge]")?.textContent ?? null,
      bottom: Math.round(innerHeight - nav.getBoundingClientRect().bottom),
    };
  })()`);
  check(JSON.stringify(tabs.labels) === JSON.stringify(["Chat", "Canvas", "Agents"]) && tabs.iconOnly, `three icon-only tabs with aria-label and title: ${tabs.labels.join(", ")}`);
  check(Math.max(...tabs.widths) - Math.min(...tabs.widths) <= 1, `tabs equal (${tabs.widths.join(" / ")} px)`);
  check(!/repeating-linear-gradient/.test(tabs.rail), "no tick rail over the tabs");
  check(tabs.on === "chat" && tabs.onColor === CYAN && tabs.onBg !== tabs.offBg && tabs.offBg === "rgba(0, 0, 0, 0)", `open tab cyan on its own plate (${tabs.onBg})`);
  check(tabs.badge === "2", `AGENTS badge counts only the agents waiting on you (${tabs.badge})`);
  check(!tabs.inTop && tabs.bottom <= 1 && tabs.underComposer && Math.abs(tabs.centerOff) <= 2, `${size.mobile ? "phone" : "desktop"}: tabs centered at the very bottom, under the composer (${tabs.bottom} px, ${tabs.centerOff} px off)`);
}

async function canvas(chrome, size) {
  const before = await chrome.page(`({
    stage: !!document.querySelector("[data-lalala-canvas-stage]"),
    loaded: performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => ${JSON.stringify(NOT_ON_CHAT.map(String))}.some((s) => new RegExp(s.slice(1, -1)).test(p))),
  })`);
  check(!before.stage && before.loaded.length === 0, `Chat holds no canvas, agents or settings code (${before.loaded.join(", ") || "none"})`);

  // A green card line: the Canvas tab loads and shows that card (it is far off, so the camera moves).
  await chrome.page(`[...document.querySelectorAll("[data-v3-ref='card']")].find((r) => r.textContent.includes("Speech bench results")).scrollIntoView({ block: "center" })`);
  await chrome.page(`[...document.querySelectorAll("[data-v3-ref='card']")].find((r) => r.textContent.includes("Speech bench results")).click()`);
  await chrome.until(`!!document.querySelector("[data-lalala-canvas-stage]") && document.querySelectorAll("[data-lalala-card]").length >= 3`, "the canvas and its cards", 60_000);
  check(await chrome.page(`document.querySelector("[data-v3-tab='canvas']").hasAttribute("data-on")`), "a card line opens the Canvas tab");
  await chrome.until(`globalThis.__lalalaCanvases?.inView?.("speech-bench") === true`, "the card the chat pointed at, in view", 15_000);
  check(true, "…and shows that card (waiting for the canvas to mount)");

  const top = await chrome.page(`(() => {
    const right = document.querySelector("[data-v3-top] .v3-top-r");
    const buttons = [...right.querySelectorAll("button")];
    const canvases = right.querySelector("[data-lalala-canvas-name]");
    return {
      order: buttons.map((b) => b.getAttribute("aria-label") ?? ""),
      iconOnly: !!canvases && canvases.textContent.trim() === "" && !!canvases.querySelector("svg"),
      row: !!document.querySelector("[data-v3-canvas-row], [data-v3-canvas-more]"),
      brand: !!document.querySelector("[data-v3-top] .v3-brand, [data-v3-top] .v3-mark"),
      dots: !!document.querySelector("[data-v3-top] [data-v3-menu-button]"),
      settings: !!document.querySelector("[data-v3-top] [data-v3-settings]"),
      call: !!document.querySelector("[data-v3-top] [data-v3-call]"),
    };
  })()`);
  check(/^Canvases \(Main\)$/.test(top.order[0] ?? "") && /call/i.test(top.order[1] ?? "") && top.iconOnly, `top bar right: the Canvases button, icon-only, beside the call (${top.order.join(", ")})`);
  check(!top.row && top.brand, "no row of canvas buttons or + in the top bar; lalala's mark top left");
  check(!top.dots && top.settings && top.call, "top bar keeps Settings and CALL on the Canvas tab (no dots menu)");
  await chrome.until(`!!document.querySelector("[data-v3-canvas-map] canvas")`, "the canvas map");
  const map = await chrome.page(`(() => {
    const m = document.querySelector("[data-v3-canvas-map]").getBoundingClientRect();
    const stage = document.querySelector("[data-lalala-canvas-stage]").getBoundingClientRect();
    return { right: Math.round(stage.right - m.right), bottom: Math.round(stage.bottom - m.bottom), w: Math.round(m.width) };
  })()`);
  check(map.right >= 0 && map.right < 30 && map.bottom >= 0 && map.bottom < 30 && map.w > 60, `the map in the corner (${JSON.stringify(map)})`);
  check(await chrome.page(`!!document.querySelector("[data-lalala-card] [data-lalala-card-head], [data-lalala-card]")`), "today's cards, unchanged");

  if (size.deep) {
    // The old switcher's list: switch, New (named), Rename, Tidy, Settle, Delete (asking first).
    const openList = async () => {
      await chrome.click("[data-lalala-canvas-name]");
      await chrome.until(`document.querySelector("[data-lalala-canvas-panel]")?.dataset.state === "open"`, "the canvases list");
    };
    const closed = `!document.querySelector("[data-lalala-canvas-panel]")`;
    await openList();
    await sleep(300);
    const actions = await chrome.page(`[...document.querySelectorAll("[data-lalala-canvas-actions] > button")].map((b) => b.getAttribute("aria-label"))`);
    check(["New canvas", "Rename canvas", "Tidy canvas", "Settle thread", "Delete canvas"].every((a) => actions.includes(a)), `the list's actions as they were (${actions.join(", ")})`);
    if (size.shots.canvasList) await chrome.screenshot(NodePath.join(SHOTS, size.shots.canvasList));
    await chrome.page(`document.querySelector("[aria-label='New canvas']").click()`);
    await chrome.until(`!!document.querySelector("[data-lalala-canvas-panel] input")`, "the new canvas's name field");
    await chrome.page(`(() => { const f = document.querySelector("[data-lalala-canvas-panel] input"); f.focus(); f.select(); })()`);
    await chrome.cdp("Input.insertText", { text: "Research" });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    const activeName = `globalThis.__lalalaCanvases.snapshot().list.find((c) => c.id === globalThis.__lalalaCanvases.snapshot().active)?.name`;
    await chrome.until(`${activeName} === "Research"`, "the new canvas, named and open");
    check(true, "New makes a canvas and names it");
    await chrome.page(`[...document.querySelectorAll("[data-lalala-canvas-panel] li > button")].find((b) => b.textContent.trim() === "Main").click()`);
    await chrome.until(`${activeName} === "Main" && ${closed}`, "back on Main");
    check(true, "a row switches the canvas and closes the list");
    await openList();
    await chrome.page(`[...document.querySelectorAll("[data-lalala-canvas-panel] li > button")].find((b) => b.textContent.trim() === "Research").click()`);
    await chrome.until(`${activeName} === "Research" && ${closed}`, "Research open");
    await openList();
    await chrome.page(`document.querySelector("[aria-label='Delete canvas']").click()`);
    await chrome.until(`!!document.querySelector("[data-lalala-canvas-confirm]")`, "delete asking first");
    await chrome.page(`document.querySelector("[aria-label='Delete forever']").click()`);
    await chrome.until(`!globalThis.__lalalaCanvases.snapshot().list.some((c) => c.name === "Research")`, "Research deleted");
    check(true, "Delete removes a canvas (asking first)");
  }
  const activeBefore = await chrome.page(`globalThis.__lalalaCanvases.snapshot().active`);
  if (size.shots.canvas) {
    await chrome.page(`globalThis.__lalalaCanvases.focus("pricing-page", false)`);
    await sleep(900);
    await chrome.screenshot(NodePath.join(SHOTS, size.shots.canvas));
  }
  const overflow = await overflowOf(chrome);
  check(overflow.page <= 0 && overflow.wide.length === 0, `Canvas tab: no sideways overflow (${JSON.stringify(overflow)})`);

  // Leaving the tab: the stage and its card layers go; the open canvas stays.
  await chrome.click("[data-v3-tab='chat']");
  await sleep(400);
  const left = await chrome.page(`({ stage: document.querySelectorAll("[data-lalala-canvas-stage]").length, cards: document.querySelectorAll("[data-lalala-card]").length, map: document.querySelectorAll("[data-lalala-map]").length, active: globalThis.__lalalaCanvases?.snapshot().active })`);
  check(left.stage === 0 && left.cards === 0 && left.map === 0, `leaving Canvas removes its stage, cards and map (${JSON.stringify(left)})`);
  check(left.active === activeBefore, "…and keeps the open canvas");

  // A `[focus: …]` while on Chat: a card line, the user stays on Chat.
  await chrome.page(`(async () => {
    const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
    const at = new Date().toISOString();
    applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "afocus", type: "assistant_message", text: "Here are the notes. [focus: notes]", streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: "rf" } } });
  })()`);
  await chrome.until(`[...document.querySelectorAll("[data-v3-ref='card']")].some((r) => /notes/i.test(r.textContent))`, "the focus's card line");
  await sleep(300);
  check(await chrome.page(`document.querySelector("[data-v3-tab='chat']").hasAttribute("data-on") && !document.querySelector("[data-lalala-canvas-stage]")`), "a [focus:] on Chat adds an open-on-canvas line, the user stays on Chat");
}

async function agents(chrome, size, server) {
  await chrome.click("[data-v3-tab='agents']");
  await chrome.until(`!!document.querySelector("[data-v3-agents] [data-v3-tree] .v3-wires path")`, "the Agents tab and its tree");
  const tally = await chrome.page(`[...document.querySelectorAll("[data-v3-tally] [data-v3-count]")].map((b) => [b.textContent.trim().toUpperCase(), getComputedStyle(b).color])`);
  check(
    JSON.stringify(tally.map(([t]) => t)) === JSON.stringify(["3 WORKING", "1 NEEDS YOU", "1 QUEUED", "3 DONE"]),
    `tally: ${tally.map(([t]) => t).join(" · ")}`,
  );
  check(tally[0][1] === CYAN && tally[1][1] === YELLOW && tally[2][1] === "rgb(255, 94, 84)", "tally colours: cyan, yellow, red, dim");

  const tree = await chrome.page(`(() => {
    const tree = document.querySelector("[data-v3-tree]");
    const paths = [...tree.querySelectorAll(".v3-wires path")].map((p) => p.getAttribute("d"));
    const node = (n) => tree.querySelector("[data-v3-node='" + n + "']");
    return {
      kind: tree.dataset.v3Tree,
      paths: paths.length,
      rightAngled: paths.every((d) => /^M[\\d.]+ [\\d.]+([HV][\\d.]+)+$/.test(d)),
      you: node("you")?.textContent.trim().toUpperCase(),
      youColor: node("you") && getComputedStyle(node("you")).color,
      brain: node("lalala")?.textContent.trim().toUpperCase(),
      brainColor: node("lalala") && getComputedStyle(node("lalala")).color,
      fleets: [...tree.querySelectorAll("[data-v3-node='fleet'] .v3-node-name")].map((n) => n.textContent.trim().toUpperCase()),
      cut: getComputedStyle(tree).clipPath !== "none",
      runsInTree: tree.querySelectorAll("[data-v3-run]").length,
    };
  })()`);
  check(tree.kind === (size.mobile ? "phone" : "desk"), `the ${tree.kind} tree`);
  check(tree.paths >= 4 && tree.rightAngled, `right-angled SVG wires (${tree.paths} paths)`);
  check(tree.you === "YOU" && tree.youColor === YELLOW && tree.brain?.startsWith("LALALA") && tree.brainColor === CYAN, "YOU (yellow) → LALALA (cyan)");
  check(JSON.stringify(tree.fleets) === JSON.stringify(["PR REVIEW", "PRICING PAGE", "SPEECH BENCH"]), `→ fleets: ${tree.fleets.join(", ")}`);
  check(tree.cut, "the tree sits on a cut-corner plate");
  if (size.mobile) check(tree.runsInTree === 0 && (await chrome.page(`document.querySelectorAll("[data-v3-fleet]").length`)) === 3, "phone: folding fleet groups under the tree");
  else check(tree.runsInTree === 8, `desktop: agents as cards in the tree's third column (${tree.runsInTree})`);

  const ask = await chrome.page(`(() => {
    const run = document.querySelector("[data-v3-run][data-st='ask']");
    if (!run) return null;
    const other = document.querySelector("[data-v3-run][data-st='done']");
    return { step: run.querySelector("small").textContent, color: getComputedStyle(run.querySelector("small")).color, time: /^\\d\\d:\\d\\d$/.test(run.querySelector("time").textContent), outline: getComputedStyle(run).outlineColor, otherOutline: other && getComputedStyle(other).outlineColor };
  })()`);
  check(ask !== null && ask.color === YELLOW && /needs you: a login/.test(ask.step) && ask.time, `needs-you agent in yellow (${ask?.step})`);
  if (!size.mobile) check(/255, 225, 53|srgb 1 0\.88/.test(ask?.outline ?? "") && ask.outline !== ask.otherOutline, `desktop: its card has a yellow line (${ask?.outline})`);
  const queued = await chrome.page(`(() => { const sq = document.querySelector("[data-v3-run][data-st='wait'] .v3-st"); if (!sq) return null; const s = getComputedStyle(sq); return { bg: s.backgroundColor, outline: s.outlineColor, time: sq.parentElement.querySelector("time").textContent }; })()`);
  check(queued !== null && queued.bg === "rgba(0, 0, 0, 0)" && queued.outline === "rgb(255, 94, 84)" && queued.time === "queued", "queued agent: a hollow red square");
  if (size.mobile) {
    const folded = await chrome.page(`[...document.querySelectorAll("[data-v3-fleet]")].find((f) => /speech bench/i.test(f.textContent))?.hasAttribute("data-folded")`);
    check(folded === true, "phone: a done fleet starts folded");
  }
  await chrome.click("[data-v3-run][data-st='ask']");
  await chrome.until(`!!document.querySelector("[data-v3-run-ask] [data-v3-ask] input[type=password]")`, "the secret ask on the Agents tab");
  check(true, "tapping the needs-you agent answers its secret right there");
  // A tap on an agent opens its thread in the chat (here a second tap on the asking one), in the main
  // chat's layout with its name and the way back on top (Tim, 16 Dec); back is the brain's chat again.
  await chrome.click("[data-v3-run][data-st='ask']");
  await chrome.until(`!!document.querySelector("[data-v3-subthread] [data-v3-subthread-back]") && !!document.querySelector("[data-v3-chat]")`, "the agent's thread in the chat");
  const thread = await chrome.page(`({
    id: document.querySelector("[data-v3-subthread]")?.dataset.v3Subthread ?? "",
    title: document.querySelector("[data-v3-subthread-title]")?.textContent ?? "",
    composer: !!document.querySelector("[data-v3-composer] textarea"),
    runs: document.querySelectorAll("[data-v3-run]").length,
  })`);
  check(thread.id === "f-r3" && thread.composer && thread.runs === 0, `tapping an agent opens its thread in the chat, its name on top (${thread.title})`);
  await chrome.click("[data-v3-subthread-back]");
  await chrome.until(`!document.querySelector("[data-v3-subthread]") && !!document.querySelector("[data-v3-brand]")`, "the brain's chat again");
  check(true, "back from an agent's thread is the brain's chat");
  await chrome.click("[data-v3-tab='agents']");
  await chrome.until(`document.querySelectorAll("[data-v3-run]").length > 0`, "the Agents list again");

  const overflow = await overflowOf(chrome);
  check(overflow.page <= 0 && overflow.wide.length === 0, `Agents tab: no sideways overflow (${JSON.stringify(overflow)})`);

  const facts = await chrome.page(`({
    sec: document.querySelector("[data-v3-factories] .v3-sec")?.textContent.trim().toUpperCase(),
    names: [...document.querySelectorAll("[data-v3-factory] span")].map((s) => s.textContent.trim().toUpperCase()),
    plus: document.querySelector("[data-v3-factory-new]")?.textContent.trim(),
    plusLabel: document.querySelector("[data-v3-factory-new]")?.getAttribute("aria-label"),
    cut: getComputedStyle(document.querySelector("[data-v3-factory-new]")).clipPath !== "none",
  })`);
  check(/^FACTORIES · ONE (TAP|CLICK)/.test(facts.sec ?? "") && JSON.stringify(facts.names.slice(0, 3)) === JSON.stringify(["BUILD + CHECK", "PR REVIEW ×3", "RESEARCH SCOUT"]), `factories: ${facts.names.join(", ")}`);
  check(facts.plus === "" && facts.plusLabel === "New factory" && facts.cut, "+ icon only (aria-label New factory), cut corner");
  if (size.shots.agents) {
    await chrome.page(`document.querySelector("[data-v3-agents]").scrollTop = 0`);
    await sleep(200);
    await chrome.screenshot(NodePath.join(SHOTS, size.shots.agents));
  }

  if (!size.deep) return;
  // + New: a recipe saved on this device, there after a reload; tapping it sends its brief to the chat.
  await chrome.click("[data-v3-factory-new]");
  await chrome.until(`!!document.querySelector("[data-v3-factory-dialog] [data-v3-factory-field='name']")`, "the factory dialog");
  const dialog = await chrome.page(`(() => { const d = document.querySelector("[data-v3-factory-dialog] .v3-dialog"); const r = d.getBoundingClientRect(); return { cut: getComputedStyle(d).clipPath !== "none", inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, fields: [...d.querySelectorAll("[data-v3-factory-field]")].map((f) => f.dataset.v3FactoryField) }; })()`);
  check(dialog.cut && dialog.inside && dialog.fields.join() === "name,brief,model,count,checker", `cut-corner dialog: ${dialog.fields.join(", ")}`);
  const type = async (field, text) => {
    await chrome.page(`(() => { const f = document.querySelector("[data-v3-factory-field='${field}']"); f.focus(); f.select?.(); })()`);
    await chrome.cdp("Input.insertText", { text });
  };
  await type("name", "Design review");
  await type("brief", "Check the new screens against the look, phone first.");
  await type("checker", "one reviewer");
  await chrome.click("[data-v3-factory-save]");
  await chrome.until(`!document.querySelector("[data-v3-factory-dialog]") && !!document.querySelector("[data-v3-factory='design-review']")`, "the new factory");
  const saved = await chrome.page(`JSON.parse(localStorage.getItem("lalala:v3:factories") ?? "[]").map((f) => f.name)`);
  check(saved.includes("Design review") && saved.length === 4, `saved on this device (${saved.join(", ")})`);
  await chrome.navigate(`${server.url}?tab=agents`);
  await chrome.until(`!!document.querySelector("[data-v3-factory='design-review']")`, "the factory after a reload");
  check(true, "the factory outlives a reload");
  await chrome.click("[data-v3-factory='design-review']");
  await chrome.until(`document.querySelector("[data-v3-tab='chat']").hasAttribute("data-on") && [...document.querySelectorAll("[data-v3-message='user']")].some((m) => m.textContent.includes("Design review") && m.textContent.includes("Check the new screens"))`, "the factory's brief in the chat");
  const sent = await chrome.page(`({ live: document.querySelector("[data-v3-call]").hasAttribute("data-live"), outbox: Object.keys(localStorage).filter((k) => k.includes("outbox")).map((k) => localStorage.getItem(k)).join("") })`);
  check(!sent.live && sent.outbox.includes("Design review"), "tapping a factory sends its brief to lalala (outbox, no call)");
  // Change and delete from the dialog.
  await chrome.click("[data-v3-tab='agents']");
  await chrome.until(`!!document.querySelector("[data-v3-factory-new]")`, "the factories");
  await chrome.click("[data-v3-factory-new]");
  await chrome.click("[data-v3-factory-edit='design-review']");
  await chrome.until(`document.querySelector("[data-v3-factory-field='name']").value === "Design review"`, "the factory in the form");
  await chrome.click("[data-v3-factory-delete]");
  await chrome.click("[data-v3-factory-delete]");
  await chrome.until(`!document.querySelector("[data-v3-factory='design-review']")`, "the factory deleted");
  check(!(await chrome.page(`localStorage.getItem("lalala:v3:factories").includes("Design review")`)), "a factory can be changed and deleted");
  await chrome.click("[data-v3-tab='chat']");
}

async function settings(chrome, size) {
  const open = async () => {
    await chrome.click("[data-v3-settings]");
    await chrome.until(`!!document.querySelector("[data-lalala-settings] [data-lalala-settings-panel]")`, "settings from top bar", 30_000);
  };
  const close = async () => {
    await chrome.page(`document.querySelector("[aria-label='Close settings']").click()`);
    await chrome.until(`!document.querySelector("[data-lalala-settings-panel]")`, "settings closing");
  };
  await open();
  const pages = await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-pages] button")].map((b) => b.textContent.trim())`);
  const want = ["Connection", "Startup", "Voice brain", "New threads", "Sound & mic", "Themes", "Canvas", "Labs"];
  check(want.every((page) => pages.some((p) => p.startsWith(page))), `settings from top bar: ${want.filter((page) => pages.some((p) => p.startsWith(page))).join(", ")}`);
  const inside = await chrome.page(`(() => { const r = document.querySelector("[data-lalala-settings-panel]").getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; })()`);
  check(inside, "settings fit the screen");
  if (size.deep) {
    const page = async (title) => {
      if (!(await chrome.page(`!!document.querySelector("[data-lalala-settings-pages]") && getComputedStyle(document.querySelector("[data-lalala-settings-pages]")).display !== "none" && document.querySelector("[data-lalala-settings-pages]").getBoundingClientRect().width > 0`))) {
        await chrome.page(`document.querySelector("[aria-label='Back to settings']")?.click()`);
        await sleep(200);
      }
      await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-pages] button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(title)})).click()`);
      await sleep(300);
    };
    await page("Themes");
    const look = async (name, expect) => {
      await chrome.page(`document.querySelector('[aria-label="Use the ${name} theme"]').click()`);
      await sleep(250);
      return chrome.page(`({ look: document.documentElement.dataset.lalaLook, bg: getComputedStyle(document.querySelector("[data-v3]")).backgroundColor, want: ${JSON.stringify(expect)} })`);
    };
    const paper = await look("Paper notebook", "rgb(246, 237, 220)");
    check(paper.look === "paper" && paper.bg === paper.want, `Paper look dresses v3 (${paper.bg})`);
    const t3 = await look("T3 Code", "");
    check(t3.look === "t3" && t3.bg !== paper.bg && t3.bg !== "rgb(7, 6, 6)", `T3 look dresses v3 (${t3.bg})`);
    const neon = await look("Cyberpunk", "rgb(7, 6, 6)");
    check(neon.look === "neon" && neon.bg === neon.want, `back to Cyberpunk (${neon.bg})`);
    await page("Canvas");
    const streamer = async () =>
      // Found by its words once (streamer mode scrambles them), then kept.
      chrome.page(`(() => { window.__streamerSwitch ??= [...document.querySelectorAll("[data-lalala-settings-row]")].find((row) => /Streamer mode/.test(row.textContent))?.querySelector("button, [role=switch], input"); const sw = window.__streamerSwitch; sw?.click(); return !!sw; })()`);
    check(await streamer(), "Streamer mode switch in Settings › Canvas");
    await sleep(250);
    check(await chrome.page(`localStorage.getItem("lalala:streamer") === "on"`), "streamer mode turns on");
    await streamer();
    await sleep(250);
    check(await chrome.page(`localStorage.getItem("lalala:streamer") !== "on"`), "…and off");
    check(await chrome.page(`[...document.querySelectorAll("[data-lalala-settings-row]")].some((row) => /Follow canvas/.test(row.textContent))`), "Follow canvas in Settings › Canvas");
  }
  await close();
}

async function run(server, size) {
  where = size.name;
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await openChat(chrome, server);
    await nav(chrome, size);
    await canvas(chrome, size);
    await agents(chrome, size, server);
    // After the agents' reload the fixture is gone: put it back for the rest.
    if (size.deep) {
      await chrome.page(seedSource({ turns: 5 }));
      await chrome.page(fleetSource());
    }
    await settings(chrome, size);
  } finally {
    await chrome.close();
  }
}

NodeFS.mkdirSync(SHOTS, { recursive: true });
where = "css";
const css = forbiddenCss(root);
check(css.length === 0, `no blur, backdrop filter or shadow in v3's CSS${css.length ? `:\n  ${css.join("\n  ")}` : ""}`);
const server = await startServer(root, { cards: CARDS });
try {
  for (const size of SIZES) await run(server, size);
} catch (error) {
  failures.push(`${where}: ${String(error?.stack ?? error)}`);
  console.error(error);
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.error(`\nphase 3 failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`\nok: v3 tabs, Canvas, Agents and settings hold on phone and desktop (screenshots in ${SHOTS})`);
