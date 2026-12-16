// lalala v3: sub-agents in the Agents tab's tree (Tim, 9 Dec: "why can i not see the sub agents").
// A thread's sub-agents sit under it, as deep as they go, each with its own title, model, state and
// time; a tap opens that sub-agent's thread, not its parent's; a parent held open by its sub-agent
// works (never "queued"); a parent with many sub-agents folds them to a count; the tally counts them.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome. Desktop and phone.
// Run: node scripts/v3/tree.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

/** The bridge's agent list as the shell projection hands it over: parents, sub-agents, a remote one. */
const familySource = `(async () => {
  const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const run = (id, title, status, step, startedAgo, extra = {}) => ({
    id, title, status, step, startedAt: iso(now - startedAgo * 1000), completedAt: status === "completed" ? iso(now - 30_000) : null,
    updatedAt: iso(now), link: null, card: null, parentId: null, model: null, ...extra,
  });
  const agents = [
    run("voice", "voice (lalala.talk)", "running", "Waiting on assassin game plan", 900, { model: "claude-opus-5-5" }),
    run("plan", "assassin game plan", "running", "Editing plan.md", 240, { parentId: "voice", model: "claude-opus-5-5" }),
    run("art", "Concept art", "waiting", "Waiting for secret: fal key", 60, { parentId: "plan", model: "claude-sonnet-5-5" }),
    run("far", "Remote build", "running", "On a linked machine", 120, { parentId: "voice", pending: true, remote: true }),
    run("brief", "Read the brief", "completed", null, 600, { parentId: "voice", model: "claude-haiku-5-5" }),
    run("lead", "beta lead", "running", "Waiting on 6 sub-agents", 1200),
    ...Array.from({ length: 6 }, (_, i) => run("w" + i, "Worker " + (i + 1), i < 4 ? "running" : "completed", i < 4 ? "reading the code" : null, 300 - i * 10, { parentId: "lead" })),
    run("solo", "Fix the login bug", "completed", null, 900),
  ];
  const state = bridgeState();
  applyBridgeEvent({ type: "hello", connected: state.connected, error: null, workspaceRoot: state.workspaceRoot, shell: state.shell, rows: state.rows, context: null, asks: [], agents, inbox: { items: [], digestAt: null } });
  return bridgeState().agents.length;
})()`;

const tab = `document.querySelector("[data-v3]").dataset.tab`;
const openTab = (id) => `document.querySelector('[data-v3-tab="${id}"]').click()`;
const row = (id) => `document.querySelector('[data-v3-run="${id}"]')`;
const rowInfo = (id) => `(() => { const el = ${row(id)}; if (!el) return null; const r = el.querySelector(".v3-st").getBoundingClientRect(); return JSON.stringify({ st: el.dataset.st, depth: el.dataset.depth ?? "0", x: Math.round(r.left), text: el.innerText.replace(/\\s+/g, " ").trim() }); })()`;
const info = async (chrome, id) => JSON.parse((await chrome.page(rowInfo(id))) ?? "null");

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 2 }));
    await chrome.page(familySource);
    await chrome.page(openTab("agents"));
    await chrome.until(`${tab} === "agents" && !!${row("voice")}`, "the agents tab");
    await sleep(400);

    const voice = await info(chrome, "voice");
    const plan = await info(chrome, "plan");
    const art = await info(chrome, "art");
    const far = await info(chrome, "far");
    const brief = await info(chrome, "brief");
    check(voice?.st === "run" && /Waiting on assassin game plan/.test(voice.text), `the parent works, waiting on its sub-agent, never queued (${voice?.text})`);
    check(plan?.depth === "1" && plan.x > voice.x && /opus-5-5/.test(plan.text) && /assassin game plan/.test(plan.text), `the sub-agent is its own row under its parent, with its model (${plan?.text})`);
    check(art?.depth === "2" && art.x > plan.x && art.st === "ask", "a sub-agent's sub-agent nests one deeper, needing the user");
    check(far?.depth === "1" && (await chrome.page(`${row("far")}.dataset.remote === ""`)), "a delegate on a linked machine shows too");
    check(brief?.st === "done", "a finished sub-agent stays, dimmed");
    check(!(await chrome.page(`!!${row("w3")}`)) && (await chrome.page(`!!document.querySelector('[data-v3-run-more="lead"]')`)), "six sub-agents fold to three and a count");
    const tally = await chrome.page(`document.querySelector("[data-v3-tally]").innerText.replace(/\\s+/g, " ")`);
    // Tally: running voice, plan, far, lead, w0-w3 = 8; art needs you; brief, w4, w5, solo done.
    check(/8 working/i.test(tally) && /1 needs you/i.test(tally) && /0 queued/i.test(tally) && /4 done/i.test(tally), `the tally counts sub-agents (${tally})`);
    await chrome.screenshot(NodePath.join(SHOTS, `tree-${size.name}.png`));

    await chrome.page(`document.querySelector('[data-v3-run-more="lead"]').click()`);
    await chrome.until(`!!${row("w5")}`, "the unfolded sub-agents", 3_000).catch(() => {});
    check(await chrome.page(`!!${row("w5")}`), "the count unfolds them all");
    await chrome.screenshot(NodePath.join(SHOTS, `tree-${size.name}-unfolded.png`));

    // A tap opens the agent's thread in the chat, to talk with it there (Tim, 16 Dec).
    await chrome.page(`${row("plan")}.click()`);
    await chrome.until(`!!document.querySelector("[data-v3-subthread]") && !!document.querySelector("[data-v3-chat]")`, "a thread", 3_000).catch(() => {});
    check((await chrome.page(`document.querySelector("[data-v3-subthread]")?.dataset.v3Subthread ?? null`)) === "plan", "a tap on the sub-agent opens its own thread in the chat, not the parent's");
    const status = await chrome.page(`document.querySelector("[data-v3-subthread-status]")?.innerText ?? ""`);
    check(/working/i.test(status) && /Editing plan\.md/i.test(status), `its thread shows its own status (${status})`);
    await chrome.screenshot(NodePath.join(SHOTS, `tree-${size.name}-thread.png`));
    await chrome.page(`document.querySelector("[data-v3-subthread-back]").click()`);
    await chrome.until(`!document.querySelector("[data-v3-subthread]")`, "back with the brain", 3_000).catch(() => {});
    await chrome.page(openTab("agents"));
    await chrome.until(`!!${row("plan")}`, "back on the tree", 3_000).catch(() => {});
    await chrome.page(`${row("far")}.click()`);
    await sleep(300);
    check(!(await chrome.page(`!!document.querySelector("[data-v3-subthread]")`)), "a remote one has no thread here to open");

    // The tally's states are filter pills (Tim, 10 Dec): picked ones only; all or none picked shows everything.
    const pill = (count) => `document.querySelector('[data-v3-tally] [data-v3-count="${count}"]')`;
    const press = async (count) => {
      await chrome.page(`${pill(count)}.click()`);
      await sleep(250);
    };
    const shows = (id) => chrome.page(`!!${row(id)}`);
    const context = (id) => chrome.page(`${row(id)}?.dataset.context === ""`);
    await press("needs-you");
    check((await chrome.page(`${pill("needs-you")}.getAttribute("aria-pressed")`)) === "true", "a tapped pill is pressed");
    check((await shows("art")) && !(await shows("solo")) && !(await shows("lead")) && !(await shows("brief")), "needs you: only the agent that needs you");
    check((await context("voice")) && (await context("plan")) && !(await context("art")), "its parents stay, dimmed, to show where it sits");
    await chrome.screenshot(NodePath.join(SHOTS, `tree-${size.name}-filter-ask.png`));
    await press("done");
    check((await shows("art")) && (await shows("solo")) && (await shows("brief")) && (await shows("w5")) && !(await shows("w0")), "needs you + done: both, nothing working");
    await chrome.screenshot(NodePath.join(SHOTS, `tree-${size.name}-filter-ask-done.png`));
    await press("working");
    await press("queued");
    check((await shows("w0")) && (await shows("solo")) && !(await chrome.page(`!!document.querySelector("[data-v3-run][data-context]")`)), "all picked: everything, none dimmed");
    for (const count of ["working", "needs-you", "queued", "done"]) await press(count);
    check((await shows("w0")) && (await shows("art")) && (await chrome.page(`!document.querySelector("[data-v3-tally] [aria-pressed='true']")`)), "none picked: everything");
    await press("queued");
    check((await chrome.page(`!!document.querySelector("[data-v3-filter-empty]")`)) && !(await shows("voice")), "a pill with nothing in it says so");
    await press("queued");
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} finally {
  await server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nok");
