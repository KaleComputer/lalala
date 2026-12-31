// lalala v3's chat text: the user's own words without what the page adds for the brain, and the
// brain's replies without their tags (a half tag still streaming never shows).
import assert from "node:assert/strict";
import { test } from "node:test";

import { chatLinks, chatReplyText, chatUserText } from "../../src/voice/chatText.ts";
import {
  buildOffsets,
  computeRange,
  patchOffsetsFrom,
  rangeCoversViewport,
} from "../../src/voice/v3/virtualList.ts";
import { computeIosViewportState } from "../../src/voice/v3/iosViewport.ts";
import { activeCaptionAt, measureSpeechBounds, wordIndexAt, wordSpans } from "../../src/voice/onAir.ts";

test("the user's words lose the rules link and the page's tags", () => {
  assert.equal(
    chatUserText(
      '[lalala voice rules](t3-context://v1/terminal/lalala-brief-abc)\n\nhello there\n\n[unheard: "x"]\n[unanswered: "y"]\n[held: 2]\n[inbox: 1 unread · k3 Agent: done]\n[every turn: be short]\n[canvas: Ideas (id c1) · follow on · delegates: default effort=high]',
    ),
    "hello there",
  );
  assert.equal(chatUserText("what's up\n\n[canvas: none · follow off · delegates: default]"), "what's up");
  assert.equal(chatUserText("rules\n---\n\nThe user says: inline brief\n\n[canvas: none]"), "inline brief");
  assert.equal(chatUserText("keep [brackets] the user typed"), "keep [brackets] the user typed");
  // Brackets the user typed stay, even ones that look like the page's tags; only the page's block goes.
  const block = '\n\n[topics: 2 open · 1 a open]\n[canvas: none · follow off · delegates: default]';
  assert.equal(chatUserText("see [topics: x] and [canvas: y] here" + block), "see [topics: x] and [canvas: y] here");
  assert.equal(chatUserText("a [held: 2] line\n\n[inbox: z]" + block), "a [held: 2] line\n\n[inbox: z]");
  assert.equal(chatUserText(block), "");
});

test("the brain's replies lose their tags; a tag still coming in is held back", () => {
  assert.equal(chatReplyText("[new topic] [about: speech-bench] Beta lead: done. [focus: x]"), "Beta lead: done.");
  assert.equal(chatReplyText('Made it. [card id="bench" title="Bench"]'), "Made it.");
  assert.equal(chatReplyText("Yes it is [new to", true), "Yes it is");
  assert.equal(chatReplyText("A list [1] stays"), "A list [1] stays");
});

test("virtualList keeps rendered slice bounded across 1,000 entries and updates offsets incrementally", () => {
  const entries = Array.from({ length: 1000 }, (_, i) => ({
    kind: i % 2 === 0 ? "user" : "assistant",
    id: `m${i}`,
    at: 1_700_000_000_000 + i * 60_000,
    text: `Message number ${i} with enough words to wrap cleanly on mobile screens.`,
    attachments: [],
    pending: null,
    streaming: false,
    cards: [],
  }));
  const measured = new Map();
  const offsets = buildOffsets(entries, measured, 393, 18);
  assert.equal(offsets.length, 1001);
  assert.ok(offsets[1000] > 50_000);

  const bottom = computeRange(offsets, offsets[1000] - 650, 650);
  assert.equal(bottom.end, 1000);
  assert.equal(bottom.bottomPad, 0);
  assert.ok(bottom.end - bottom.start >= 18 && bottom.end - bottom.start <= 45);
  assert.ok(rangeCoversViewport(offsets, bottom, offsets[1000] - 650, 650));

  const top = computeRange(offsets, 0, 650);
  assert.equal(top.start, 0);
  assert.equal(top.topPad, 0);
  assert.ok(top.end - top.start >= 18 && top.end - top.start <= 45);
  assert.equal(rangeCoversViewport(offsets, bottom, 0, 650), false);

  // Patching a measured height propagates cleanly to all following offsets.
  const prevTotal = offsets[1000];
  const prevRow0 = offsets[1] - offsets[0];
  measured.set("m0", prevRow0 + 40);
  patchOffsetsFrom(offsets, entries, measured, 393, 18, 0);
  assert.equal(offsets[1], prevRow0 + 40);
  assert.equal(offsets[1000], prevTotal + 40);
});
// ── the rest of v3's pure parts: the chat's list, fleets, factories, the call's
// clock, route and wave. The app's modules load through scripts/v3/resolve.mjs (Vite's resolution).
await import("./resolve.mjs");
const { chatEntries, replyCards } = await import("../../src/voice/v3/chatModel.ts");
const { groupFleets, splitTitle, tallyFleets, runTime, runClock, deskTree, phoneTree, treeRows, allRuns, filterFleets } = await import("../../src/voice/v3/fleets.ts");
const factories = await import("../../src/voice/v3/factories.ts");
const { callClock, callConnected, callState, routeOf, shortMicName } = await import("../../src/voice/v3/callFormat.ts");
const { roomNote, presenceState, INFO_MOTION, downloadFill } = await import("../../src/voice/voiceRoomState.ts");
const voiceErrors = await import("../../src/voice/voiceErrors.ts");
const {
  chatThumbUrl,
  rememberThumb,
  findLocalFallbackUrl,
  releaseUnsentImageUrl,
  rememberSentImages,
  retainLocalImageUrl,
  rememberImageRatio,
  rememberImageDensity,
  imageWidth,
  imagePixelWidth,
  needsOriginal,
} = await import("../../src/voice/v3/imageCache.ts");
const { pngPixelDensity, readImageDensity } = await import("../../src/voice/v3/imageDensity.ts");

const NOW = Date.parse("2026-12-05T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const row = (id, type, text, at, extra = {}) => ({
  visibility: "local",
  item: { id, type, text, streaming: false, parentItemId: null, startedAt: iso(at), updatedAt: iso(at), runId: `r-${id}`, ...extra },
});
const input = (over = {}) => ({ rows: [], held: [], heldLong: false, calls: [], compacting: false, lastSeenAt: null, now: NOW, ...over });

test("chat: the user's words and the brain's replies, in time order, tags gone, cards as lines", () => {
  const entries = chatEntries(input({
    rows: [
      row("a1", "assistant_message", "[new topic] Done. [card id=\"bench\" title=\"Bench\"] [focus: notes#2]", NOW - 50_000),
      row("u1", "user_message", "how is the bench?", NOW - 60_000, { messageId: "m1", attachments: [] }),
      row("u2", "user_message", "/compact", NOW - 40_000, { attachments: [] }),
      row("a2", "assistant_message", "...", NOW - 30_000),
      row("a3", "assistant_message", "sub", NOW - 20_000, { parentItemId: "x" }),
      row("c1", "compaction", "", NOW - 10_000),
    ],
  }));
  const kinds = entries.map((entry) => entry.kind);
  assert.deepEqual(kinds, ["day", "user", "assistant", "compaction"], "the brain's \"...\" shows nothing");
  assert.equal(entries[1].text, "how is the bench?");
  assert.equal(entries[2].text, "Done.");
  assert.deepEqual(entries[2].cards.map((card) => card.id), ["bench", "notes"]);
  assert.equal(entries[0].label, "Today");
});

test("chat: outbox words not on the thread yet, at the end; held when they wait too long", () => {
  const rows = [row("u1", "user_message", "sent", NOW - 5_000, { messageId: "m1", attachments: [] })];
  const held = [
    { id: "h1", messageId: "m1", text: "sent", at: NOW - 6_000, images: [], recording: null },
    { id: "h2", messageId: "m2", text: "still going", at: NOW - 1_000, images: [], recording: null },
  ];
  const sending = chatEntries(input({ rows, held }));
  assert.deepEqual(sending.filter((e) => e.kind === "user").map((e) => [e.text, e.pending]), [["sent", null], ["still going", "queued"]]);
  const stuck = chatEntries(input({ rows, held, heldLong: true }));
  assert.equal(stuck.at(-1).pending, "held");
});

test("chat: 'new since you left' before lalala's first reply after the last visit; outside wakes stay out; calls as lines", () => {
  const rows = [
    row("u1", "user_message", "before", NOW - 3_600_000, { messageId: "m1", attachments: [] }),
    row("n1", "notification", "", NOW - 600_000, { trigger: { kind: "delegated", outcome: "completed", lead: "Fix merged" } }),
    row("a1", "assistant_message", "Here it is.", NOW - 500_000),
  ];
  const entries = chatEntries(input({ rows, lastSeenAt: NOW - 1_800_000, calls: [{ id: "c", startedAt: NOW - 3_700_000, endedAt: NOW - 3_500_000 }] }));
  const kinds = entries.map((e) => e.kind);
  assert.equal(kinds[kinds.indexOf("since") + 1], "assistant");
  assert.ok(!entries.some((e) => e.id === "n1"), "an agent's result is the Agents tab's, not the chat's");
  const call = entries.find((e) => e.kind === "call" && e.edge === "end");
  assert.equal(call.turns, 1);
  assert.equal(call.minutes, 3);
  assert.deepEqual(replyCards("[about: speech-bench]").map((c) => c.title), ["speech bench"]);
});

test("chat: a call is two lines: started before its first message, ended after its last (and a late reply)", () => {
  const start = NOW - 600_000;
  const end = NOW - 480_000;
  const entries = chatEntries(input({
    rows: [
      row("u0", "user_message", "before", start - 60_000, { messageId: "m0", attachments: [] }),
      row("a0", "assistant_message", "Sure.", start - 50_000),
      row("u1", "user_message", "in the call", start + 10_000, { messageId: "m1", attachments: [] }),
      row("a1", "assistant_message", "On it.", start + 15_000),
      row("u2", "user_message", "last words", end - 5_000, { messageId: "m2", attachments: [] }),
      row("a2", "assistant_message", "Done, sent.", end + 20_000),
      row("u3", "user_message", "typed later", end + 300_000, { messageId: "m3", attachments: [] }),
    ],
    calls: [{ id: "c1", startedAt: start, endedAt: end }],
  }));
  const order = entries.filter((e) => e.kind !== "day").map((e) => (e.kind === "call" ? `call-${e.edge}` : e.id));
  assert.deepEqual(order, ["u0", "a0", "call-start", "u1", "a1", "u2", "a2", "call-end", "u3"]);
  const ended = entries.find((e) => e.kind === "call" && e.edge === "end");
  assert.equal(ended.minutes, 2);
  assert.equal(ended.turns, 2);
});

test("chat: calls from before the loaded rows wait for their page; none shows bare with 0 turns (Tim, 10 Dec)", () => {
  const rows = [
    row("u1", "user_message", "today's words", NOW - 600_000, { messageId: "m1", attachments: [] }),
    row("a1", "assistant_message", "Sure.", NOW - 590_000),
  ];
  const calls = [
    { id: "old", startedAt: NOW - 90_000_000, endedAt: NOW - 89_000_000 },
    { id: "edge", startedAt: NOW - 700_000, endedAt: NOW - 500_000 },
  ];
  const ids = (entries) => entries.filter((e) => e.kind === "call").map((e) => e.id);
  // More history to come: neither the old call nor the one reaching past the first row shows yet.
  assert.deepEqual(ids(chatEntries(input({ rows, calls, older: true }))), []);
  // The whole thread is here: a call that began just before the first words shows, counted right;
  // one that ended before the thread began (an earlier brain thread) never does.
  const whole = chatEntries(input({ rows, calls, older: false }));
  assert.deepEqual(ids(whole), ["call:edge", "call-end:edge"]);
  assert.equal(whole.find((e) => e.id === "call-end:edge").turns, 1);
  // The older page came: the old call shows with its own turns.
  const older = [
    row("u0", "user_message", "yesterday in the call", NOW - 89_500_000, { messageId: "m0", attachments: [] }),
    row("u0b", "user_message", "and more", NOW - 89_400_000, { messageId: "m0b", attachments: [] }),
  ];
  const paged = chatEntries(input({ rows: [row("z", "user_message", "first ever", NOW - 95_000_000, { messageId: "mz", attachments: [] }), ...older, ...rows], calls, older: false }));
  assert.equal(paged.find((e) => e.id === "call-end:old").turns, 2);
});

test("bridge: an older page goes before the rows held, once, and says whether more is left", async () => {
  const { reduceBridgeState, INITIAL_BRIDGE_STATE } = await import("../../src/t3/bridgeState.ts");
  const hello = reduceBridgeState(INITIAL_BRIDGE_STATE, { type: "hello", connected: true, rows: [row("b", "user_message", "b", NOW)], older: true });
  assert.equal(hello.older, true);
  const paged = reduceBridgeState(hello, { type: "older", rows: [row("a", "user_message", "a", NOW - 1), row("b", "user_message", "b", NOW)], older: false });
  assert.deepEqual(paged.rows.map((r) => r.item.id), ["a", "b"]);
  assert.equal(paged.older, false);
  assert.equal(reduceBridgeState(paged, { type: "older", rows: [], older: false }), paged);
});

test("chat: a reply links to the agents its turn started or messaged on this machine; other turns' replies don't", () => {
  const entries = chatEntries(input({
    rows: [
      row("a0", "assistant_message", "Earlier.", NOW - 90_000, { runId: "r0" }),
      row("a1", "assistant_message", "Yes, added: tap an agent in the list.", NOW - 60_000, { runId: "r1" }),
      row("t1", "dynamic_tool", "", NOW - 59_000, { runId: "r1", agentThreads: [{ id: "child-1", title: "Agents list" }] }),
      row("t2", "dynamic_tool", "", NOW - 58_000, { runId: "r1", agentThreads: [{ id: "lead", title: null }] }),
      row("t3", "dynamic_tool", "", NOW - 57_000, { runId: "r1", agentThreads: [{ id: "child-1", title: null, environmentId: "here" }] }),
      // On another machine: can't be opened from here, so no link.
      row("t4", "dynamic_tool", "", NOW - 56_000, { runId: "r1", agentThreads: [{ id: "far", title: null, environmentId: "other" }] }),
    ],
    localEnvironmentId: "here",
  }));
  const byId = Object.fromEntries(entries.filter((e) => e.kind === "assistant").map((e) => [e.id, e.agents]));
  assert.deepEqual(byId.a0, []);
  assert.deepEqual(byId.a1, [{ id: "child-1", title: "Agents list" }, { id: "lead", title: null }]);
  assert.equal(entries.filter((e) => e.kind !== "day").length, 2, "tool calls are no chat lines of their own");
});

test("chat: only the user's words and lalala's replies; outside wakes and agents are the Agents tab's", () => {
  const entries = chatEntries(input({
    rows: [
      row("u1", "user_message", "hi", NOW - 60_000, { messageId: "m1", attachments: [] }),
      row("w1", "user_message", "from the lead, for tim", NOW - 50_000, { trigger: { kind: "message", threadId: "t1", lead: "from the lead, for tim" } }),
      row("a1", "assistant_message", "Hello.", NOW - 40_000),
    ],
  }));
  assert.deepEqual(entries.filter((e) => e.kind !== "day").map((e) => [e.kind, e.id]), [["user", "u1"], ["assistant", "a1"]]);
});

test("chat: the whole voice thread as T3 shows it: Telegram in, what the brain sent out; silent turns show nothing", () => {
  const entries = chatEntries(input({
    rows: [
      row("u1", "user_message", "[telegram] are the builds green?", NOW - 60_000, { messageId: "m1", attachments: [] }),
      row("c1", "command_execution", "", NOW - 58_000, { sent: { text: "Yes, all green.", file: false } }),
      row("c2", "command_execution", "", NOW - 57_000, { sent: null }),
      row("a1", "assistant_message", "...", NOW - 56_000),
      row("a2", "assistant_message", "..", NOW - 55_000, { streaming: true }),
      row("a3", "assistant_message", "\u2063...", NOW - 54_000),
      row("a4", "assistant_message", '"..."', NOW - 53_000),
      row("a5", "assistant_message", "\u2063[new topic] …", NOW - 52_000),
      row("a6", "assistant_message", "\u2063Done.", NOW - 51_000),
    ],
  }));
  const shown = entries.filter((e) => e.kind !== "day");
  // Tim, 14 Dec: "get rid of these dots": no dot bubble, streaming, quoted or topic-marked.
  assert.deepEqual(shown.map((e) => [e.kind, e.id]), [["user", "u1"], ["sent", "c1"], ["assistant", "a6"]]);
  assert.equal(shown[0].text, "are the builds green?");
  assert.equal(shown[0].via, "telegram");
  assert.equal(shown[1].text, "Yes, all green.");
});

test("sent: the message a send command carried, flags and files aside; other commands send nothing", async () => {
  const { sentMessage } = await import("../../src/voice/sentCommand.ts");
  const cmds = ["send-me"];
  assert.deepEqual(sentMessage('~/.local/bin/send-me "Done, it\'s merged."', cmds), { text: "Done, it's merged.", file: false });
  assert.deepEqual(sentMessage(`send-me --quiet 'CI is red: "lint"'`, cmds), { text: 'CI is red: "lint"', file: false });
  assert.deepEqual(sentMessage('send-me "a \\"quoted\\" word" && echo ok', cmds), { text: 'a "quoted" word', file: false });
  assert.deepEqual(sentMessage('send-me --photo /tmp/shot.png "The new chat"', cmds), { text: "The new chat", file: true, path: "/tmp/shot.png" });
  assert.deepEqual(sentMessage('send-me-video /tmp/clip.mp4 "Clip"', cmds), { text: "Clip", file: true, path: "/tmp/clip.mp4" });
  assert.deepEqual(sentMessage("cd /tmp; send-me two words", cmds), { text: "two words", file: false });
  assert.equal(sentMessage('echo "send-me hi"', cmds), null, "inside another command's quotes");
  assert.equal(sentMessage('resend-me "x"', cmds), null);
  assert.equal(sentMessage('send-me "x"', []), null, "no send commands set");
  assert.equal(sentMessage("send-me", cmds), null);
});

const agent = (id, title, status, step = null, startedAgo = 60, doneAgo = null) => ({
  id, title, status, step, startedAt: iso(NOW - startedAgo * 1000), completedAt: doneAgo === null ? null : iso(NOW - doneAgo * 1000), updatedAt: iso(NOW), link: null, card: null,
});

test("fleets: a job's agents group by their titles; an agent alone is a fleet of one", () => {
  assert.deepEqual(splitTitle("Pricing page · builder"), { job: "Pricing page", part: "Builder" });
  assert.deepEqual(splitTitle("PR review: reviewer 2"), { job: "PR review", part: "Reviewer 2" });
  assert.deepEqual(splitTitle("speech-bench-tiny-model"), { job: "speech bench", part: "Tiny model" });
  assert.deepEqual(splitTitle("Summary"), { job: null, part: "Summary" });
  const fleets = groupFleets(
    [
      agent("b", "Pricing page · builder", "running", "editing the layout", 134),
      agent("r", "Pricing page · reviewer", "waiting", "waits for the builder", 120),
      agent("x", "Fix the login bug", "completed", null, 900, 300),
      agent("p3", "PR review · reviewer 3", "waiting", "waiting", 31),
      agent("p1", "PR review · reviewer 1", "running", "reading the diff", 48),
    ],
    [{ threadId: "p3", turnItemId: "k", thread: "PR review · reviewer 3", label: "a login", reason: "", placeholder: null, file: false }],
  );
  assert.deepEqual(fleets.map((f) => [f.name, f.state, f.runs.map((r) => r.title)]), [
    ["PR review", "ask", ["Reviewer 1", "Reviewer 3"]],
    ["Pricing page", "run", ["Builder", "Reviewer"]],
    ["Fix the login bug", "done", ["Fix the login bug"]],
  ]);
  assert.equal(fleets[0].runs[1].step, "needs you: a login");
  assert.deepEqual(tallyFleets(fleets), { working: 2, needsYou: 1, queued: 1, done: 1, failed: 0 });
});

test("fleets: a secret from a thread not in the list needs the user too; waiting on approval needs them", () => {
  const fleets = groupFleets([agent("w", "Deploy", "waiting", "Waiting for approval")], [
    { threadId: "gone", turnItemId: "k2", thread: "Staging secrets", label: "an API key", reason: "", placeholder: null, file: false },
  ]);
  assert.deepEqual(fleets.map((f) => [f.name, f.runs[0].state]).toSorted(), [["Deploy", "ask"], ["Staging secrets", "ask"]]);
  assert.equal(fleets.find((f) => f.name === "Staging secrets").runs[0].step, "needs you: an API key");
  assert.ok(fleets.every((f) => f.state === "ask"));
  assert.deepEqual(groupFleets([], []), []);
});

test("fleets: tabular times, queued and done", () => {
  const [fleet] = groupFleets([agent("a", "Job · one", "running", null, 134), agent("b", "Job · two", "completed", null, 600, 79), agent("c", "Job · three", "waiting", "queued", 5)], []);
  const byTitle = Object.fromEntries(fleet.runs.map((run) => [run.title, runTime(run, NOW)]));
  assert.deepEqual(byTitle, { One: "02:14", Two: "08:41", Three: "queued" });
  assert.equal(runClock(3_725_000), "1:02:05");
});

test("fleets: sub-agents nest under the thread that started them, each with its own state", () => {
  const fleets = groupFleets(
    [
      { ...agent("voice", "voice (lalala.talk)", "running", "Waiting on assassin game plan", 300) },
      { ...agent("plan", "assassin game plan", "running", "Editing plan.md", 120), parentId: "voice", model: "claude-opus-5-5" },
      { ...agent("art", "Concept art", "waiting", "Waiting for secret: fal key", 60), parentId: "plan" },
      { ...agent("old", "Read the brief", "completed", null, 900, 600), parentId: "voice" },
      { ...agent("far", "Remote build", "running", "On a linked machine", 30), parentId: "voice", remote: true },
      { ...agent("lost", "Orphan worker", "running", null, 10), parentId: "nobody" },
    ],
    [],
  );
  const voice = allRuns(fleets).find((run) => run.id === "voice");
  assert.equal(voice.state, "run", "the parent's own state, not its children's");
  assert.deepEqual(voice.children.map((run) => [run.id, run.state]), [["plan", "run"], ["far", "run"], ["old", "done"]]);
  assert.deepEqual(voice.children[0].children.map((run) => [run.id, run.state]), [["art", "ask"]]);
  assert.equal(voice.children[0].model, "claude-opus-5-5");
  assert.equal(voice.children[1].remote, true);
  assert.ok(fleets.some((fleet) => fleet.runs[0].id === "lost"), "a sub-agent whose parent isn't listed stands alone");
  assert.equal(fleets.find((fleet) => fleet.runs[0].id === "voice").state, "ask", "the fleet shows its most pressing run");
  assert.deepEqual(tallyFleets(fleets), { working: 4, needsYou: 1, queued: 0, done: 1, failed: 0 });

  const rows = treeRows(fleets.find((fleet) => fleet.runs[0].id === "voice").runs, new Set());
  assert.deepEqual(rows.map((row) => [row.kind === "run" ? row.run.id : "more", row.depth, row.parent]), [
    ["voice", 0, -1], ["plan", 1, 0], ["art", 2, 1], ["far", 1, 0], ["old", 1, 0],
  ]);
  const desk = deskTree([{ runs: rows }], 1380);
  assert.equal(desk.runs[0][2].x > desk.runs[0][1].x && desk.runs[0][1].x > desk.runs[0][0].x, true, "indented by depth");
  assert.equal(desk.wires.length, 1 + 4 + 1 + 1, "fleet→top run, one per sub-agent, you→lalala, lalala→fleet");
  for (const d of desk.wires) assert.match(d, /^M\d+(\.\d+)? \d+(\.\d+)?([HV]\d+(\.\d+)?)+$/);
});

test("fleets: the tally's pills filter: picked states only, parents kept dim for their sub-agents; none or all is everything (Tim, 10 Dec)", () => {
  const fleets = groupFleets(
    [
      agent("voice", "voice (lalala.talk)", "running", null, 300),
      { ...agent("plan", "assassin game plan", "running", null, 120), parentId: "voice" },
      { ...agent("art", "Concept art", "waiting", "Waiting for secret: fal key", 60), parentId: "plan" },
      { ...agent("old", "Read the brief", "completed", null, 900, 600), parentId: "voice" },
      agent("q", "Queued job", "waiting", "queued", 30),
      agent("solo", "Fix the login bug", "completed", null, 900, 300),
    ],
    [],
  );
  assert.equal(filterFleets(fleets, new Set()), fleets, "nothing picked: everything, as it was");
  assert.deepEqual(filterFleets(fleets, new Set(["run", "ask", "wait", "done"])), fleets, "all picked: everything");
  const ask = filterFleets(fleets, new Set(["ask"]));
  assert.deepEqual(allRuns(ask).map((run) => [run.id, run.context === true]), [["voice", true], ["plan", true], ["art", false]]);
  assert.equal(ask[0].state, "ask");
  const done = filterFleets(fleets, new Set(["done", "wait"]));
  assert.deepEqual(allRuns(done).map((run) => run.id).toSorted(), ["old", "q", "solo", "voice"]);
  assert.equal(done.find((fleet) => fleet.runs[0].id === "voice").state, "done", "a fleet's state from its matching runs only");
  assert.deepEqual(filterFleets(fleets, new Set(["fail"])), [], "nothing matches: no fleets");
});

test("fleets: a parent with many sub-agents folds them to a count, unless unfolded or one is open", () => {
  const kids = Array.from({ length: 7 }, (_, i) => ({ ...agent(`k${i}`, `Worker ${i}`, "running", null, 100 - i), parentId: "lead" }));
  const fleets = groupFleets([agent("lead", "Lead", "running", null, 200), ...kids], []);
  const folded = treeRows(fleets[0].runs, new Set());
  assert.equal(folded.filter((row) => row.kind === "run").length, 1 + 3);
  assert.deepEqual(folded.at(-1), { kind: "more", of: "lead", hidden: 4, depth: 1, parent: 0 });
  const open = treeRows(fleets[0].runs, new Set(["lead"]));
  assert.equal(open.filter((row) => row.kind === "run").length, 1 + 7);
  assert.equal(open.at(-1).hidden, 0);
  assert.equal(treeRows(fleets[0].runs, new Set(), "k6").filter((row) => row.kind === "run").length, 1 + 7, "the open one stays in view");
});

test("fleets: the trees' wires are right-angled and join every fleet and agent", () => {
  const desk = deskTree([{ runs: [1, 2] }, { runs: [1, 2, 3] }, { runs: [1] }], 1380);
  assert.equal(desk.fleets.length, 3);
  assert.deepEqual(desk.runs.map((runs) => runs.length), [2, 3, 1]);
  assert.equal(desk.wires.length, 2 + 3 + 1 + 1 + 3);
  for (const d of desk.wires) assert.match(d, /^M\d+(\.\d+)? \d+(\.\d+)?([HV]\d+(\.\d+)?)+$/);
  const right = Math.max(...desk.runs.flat().map((box) => box.x + box.w));
  assert.ok(right <= desk.width);
  const phone = phoneTree(6, 369);
  assert.equal(phone.more, 2);
  assert.equal(phone.fleets.length, 5);
  assert.ok(phone.fleets.every((box) => box.x + box.w <= 369));
  for (const d of phone.wires) assert.match(d, /^M\d+(\.\d+)? \d+(\.\d+)?([HV]\d+(\.\d+)?)+$/);
});

const memory = () => {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), map };
};

test("factories: three defaults, saved and read back per device, bad entries dropped", () => {
  const store = memory();
  assert.deepEqual(factories.readFactories(store).map((f) => f.name), ["Build + check", "PR review ×3", "Research scout"]);
  assert.deepEqual(factories.readFactories(null).length, 3);
  const mine = { id: factories.factoryId("Design review", ["design-review"]), name: "Design review", brief: "Check the screens", model: "Opus", count: 2, checker: "" };
  assert.equal(mine.id, "design-review-2");
  const list = factories.saveFactory(factories.readFactories(store), mine);
  factories.writeFactories(store, list);
  assert.equal(JSON.parse(store.map.get(factories.FACTORIES_KEY)).length, 4);
  assert.deepEqual(factories.readFactories(store).at(-1), mine);
  const changed = factories.saveFactory(list, { ...mine, count: 40 });
  assert.equal(changed.length, 4);
  factories.writeFactories(store, factories.removeFactory(changed, "build-check"));
  assert.deepEqual(factories.readFactories(store).map((f) => f.id), ["pr-review-3", "research-scout", "design-review-2"]);
  store.setItem(factories.FACTORIES_KEY, JSON.stringify([{ name: "" }, { name: "X", brief: "y", count: 99 }, 7]));
  assert.deepEqual(factories.readFactories(store).map((f) => [f.name, f.count]), [["X", 12]]);
  store.setItem(factories.FACTORIES_KEY, "{not json");
  assert.equal(factories.readFactories(store).length, 3);
  assert.equal(factories.factoryId("PR review ×3"), "pr-review-3");
});

test("factories: a recipe as the words sent to lalala", () => {
  const brief = factories.factoryBrief({ id: "x", name: "Design review", brief: "Check the screens", model: "Opus 5.5", count: 2, checker: "one reviewer." });
  assert.equal(brief, "Start a fleet from my “Design review” factory: Check the screens. 2 agents on Opus 5.5. Checked by one reviewer. Name each agent's thread “<job> · <part>” so they show as one fleet.");
  assert.match(factories.factoryBrief({ ...factories.DEFAULT_FACTORIES[0], count: 1 }), /: Ask me what to build.*1 agent\. Checked by/);
});

test("call: the time starts only once the mic is granted and the call runs (Tim, 15 Dec)", () => {
  assert.equal(callConnected({ phase: "off", starting: false }), false);
  assert.equal(callConnected({ phase: "off", starting: true }), false);
  assert.equal(callConnected({ phase: "listening", starting: true }), false);
  assert.equal(callConnected({ phase: "listening", starting: false }), true);
  assert.equal(callConnected({ phase: "speaking", starting: false }), true);
});

test("call: the clock, the state in one word, the audio route", () => {
  assert.equal(callClock(0), "00:00");
  assert.equal(callClock(-5), "00:00");
  assert.equal(callClock(19_400), "00:19");
  assert.equal(callClock(61 * 60_000 + 2_000), "61:02");
  const engine = (bar, extra = {}) => ({ bar: { state: "idle", paused: false, reconnecting: false, ...bar }, starting: false, phase: "on", muted: false, ...extra });
  assert.equal(callState(engine({ state: "speaking" })), "SPEAKING");
  assert.equal(callState(engine({ state: "error", reconnecting: true })), "RECONNECTING");
  assert.equal(callState(engine({}, { muted: true })), "MUTED");
  assert.equal(callState(engine({}, { starting: true })), "CONNECTING");
  const errorEngine = (message, reconnecting = false) => ({ starting: false, phase: "listening", muted: false, bar: { state: "error", message, reconnecting, paused: false } });
  assert.equal(callState(errorEngine(voiceErrors.OFFLINE_TEXT)), "OFFLINE");
  assert.equal(callState(errorEngine(voiceErrors.HELD_TEXT)), "HOLDING");
  assert.equal(callState(errorEngine("x", true)), "RECONNECTING");
  assert.equal(callState(errorEngine("Speech recognition failed")), "ERROR");
  assert.equal(shortMicName("AirPods Pro (Bluetooth) (05ac:200e)"), "AirPods Pro");
  assert.deepEqual(routeOf("MacBook Pro Microphone (Built-in)", false), { icon: "volume-2", name: "Speaker" });
  assert.equal(routeOf("AirPods Pro", false).icon, "bluetooth");
  assert.equal(routeOf(null, false).name, "Audio");
});

test("call: the room says every state the device bar says (one note derivation)", () => {
  const base = { state: "listening", message: null, live: true };
  const held = { words: 2, recordings: 1, latest: "and the pricing page" };
  assert.equal(roomNote(base, 0), null);
  assert.deepEqual(roomNote({ ...base, reconnecting: true }, 0), { kind: "reconnecting" });
  assert.deepEqual(roomNote({ ...base, state: "error", message: voiceErrors.UNREACHABLE_TEXT }, 0), { kind: "reconnecting" });
  assert.deepEqual(roomNote({ ...base, state: "error", message: voiceErrors.OFFLINE_TEXT, held }, 0), { kind: "holding", offline: true, held });
  assert.deepEqual(roomNote({ ...base, state: "error", message: voiceErrors.HELD_TEXT, held }, 0), { kind: "holding", offline: false, held });
  const error = roomNote({ ...base, state: "error", message: "Speech recognition failed" }, 0);
  assert.equal(error.kind, "error");
  assert.ok(error.error.tag.length > 0);
  assert.equal(roomNote({ ...base, state: "error", message: voiceErrors.SIGNED_OUT_TEXT, held }, 0).held, held);
  const models = [{ name: "Parakeet 110M", loaded: 30e6, total: 100e6, done: false }];
  assert.deepEqual(roomNote({ ...base, state: "connecting", models }, 0), { kind: "models", models });
  assert.deepEqual(roomNote({ ...base, state: "connecting", models: [] }, 0), { kind: "loading" });
  assert.deepEqual(roomNote({ ...base, state: "connecting", paused: true }, 0), { kind: "paused" });
  assert.deepEqual(roomNote({ ...base, state: "off", tapToStart: true }, 0), { kind: "tap" });
  assert.deepEqual(roomNote({ ...base, state: "speaking" }, 900), { kind: "topic", ms: 900 });
  assert.deepEqual(roomNote({ ...base, state: "connecting" }, 0), { kind: "connecting", text: "Connecting" });
  assert.deepEqual(presenceState("error", true), { line: "error", voice: "reconnecting" });
  assert.deepEqual(presenceState("hearing", true), { line: "listening", voice: "listening" });
  assert.equal(INFO_MOTION.models, "scan");
  assert.equal(downloadFill(models), 0.3);
  assert.equal(downloadFill([]), null);
});

const { replyAudio, resolveAudioUrl, stripAudioTags } = await import("../../src/voice/audioTags.ts");
const { speakableText, takeSentences } = await import("../../src/voice/speechText.ts");
const { parseByteRange, resolveAudioFile, serveAudioFile } = await import("../../vite/audioFile.mjs");
const NodeFS = await import("node:fs");
const NodeHttp = await import("node:http");
const NodeOS = await import("node:os");
const NodePath = await import("node:path");

test("inline audio: parses [audio] tags and markdown audio embeds, strips from text and speech", () => {
  const sample =
    'Compare these two. [audio src="/tmp/sample_a.mp3" label="Take A"] ![Take B](https://cdn.example.com/b.wav) ![photo](pic.png)';
  const clips = replyAudio(sample);
  assert.equal(clips.length, 2);
  assert.equal(clips[0].label, "Take A");
  assert.equal(clips[0].url, "/__lalala/audio?path=%2Ftmp%2Fsample_a.mp3");
  assert.equal(clips[1].label, "Take B");
  assert.equal(clips[1].url, "https://cdn.example.com/b.wav");

  // Concise tag and fallback label from filename.
  const bare = replyAudio("[audio: /tmp/calm_breath.ogg]");
  assert.equal(bare.length, 1);
  assert.equal(bare[0].label, "calm breath");
  assert.equal(resolveAudioUrl("file:///tmp/x.mp3"), "/__lalala/audio?path=%2Ftmp%2Fx.mp3");

  // Plain text and streaming holdback never expose raw audio tags.
  assert.equal(chatReplyText(sample), "Compare these two. ![photo](pic.png)");
  assert.equal(chatReplyText('Here it is [audio src="/tmp/very_long_clip.mp3" lab', true), "Here it is");
  assert.equal(stripAudioTags('Listen [audio src="/tmp/a.mp3" label="A"]', false).trim(), "Listen");
  assert.equal(stripAudioTags('Listen [audio src="/tmp/a.mp3"', true).trim(), "Listen");

  // Multi-line [new topic] + parenthesized labels stream cleanly to TTS with zero audio-tag leakage.
  const multi =
    '[new topic] Voice clips: three takes.\n' +
    '[audio src="/tmp/a.mp3" label="Line one (neutral) · Take A"]\n' +
    '[audio src="/tmp/b.mp3" label="Line one (neutral) · Take B"]';
  assert.equal(chatReplyText(multi, false), "Voice clips: three takes.");
  assert.equal(replyAudio(multi).length, 2);
  assert.equal(speakableText(multi), "[new topic] Voice clips: three takes.");
  let queued = 0;
  const spoken = [];
  for (let i = 1; i <= multi.length; i += 1) {
    const streaming = i < multi.length;
    const marked = stripAudioTags(multi.slice(0, i), streaming).replace(/\s*\[new topic\]\s*/gi, "\n\n\u2063");
    const { sentences, consumed } = takeSentences(marked.slice(queued), !streaming);
    queued += consumed;
    for (const sentence of sentences) {
      const clean = speakableText(sentence.replaceAll("\u2063", ""));
      if (clean) spoken.push(clean);
    }
  }
  assert.deepEqual(spoken, ["Voice clips: three takes."]);

  // Chat model keeps audio-only assistant replies, and an outside wake's audio as bare clips.
  const entries = chatEntries(input({
    rows: [
      row("a-aud", "assistant_message", '[audio src="/tmp/only.mp3" label="Only clip"]', NOW - 20_000),
      row("m-aud", "user_message", 'New clips [audio src="/tmp/agent.wav" label="Agent take"]', NOW - 10_000, {
        trigger: { kind: "message", threadId: "t1", outcome: null, lead: 'New clips [audio src="/tmp/agent.wav" label="Agent take"]' },
      }),
    ],
  }));
  const assistant = entries.find((e) => e.id === "a-aud");
  assert.equal(assistant.kind, "assistant");
  assert.equal(assistant.text, "");
  assert.equal(assistant.audio.length, 1);
  assert.equal(assistant.audio[0].label, "Only clip");

  const result = entries.find((e) => e.id === "m-aud");
  assert.equal(result.kind, "assistant");
  assert.equal(result.text, "");
  assert.equal(result.audio.length, 1);
  assert.equal(result.audio[0].label, "Agent take");
});

test("audioFile route: serves audio with byte ranges and blocks non-audio or out-of-root files", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-audio-test-"));
  const wav = NodePath.join(dir, "tone.wav");
  const txt = NodePath.join(dir, "secret.txt");
  const payload = Buffer.alloc(128, 0x41);
  NodeFS.writeFileSync(wav, payload);
  NodeFS.writeFileSync(txt, "not audio");

  assert.deepEqual(parseByteRange("bytes=0-15", 128), { start: 0, end: 15 });
  assert.deepEqual(parseByteRange("bytes=100-", 128), { start: 100, end: 127 });
  assert.deepEqual(parseByteRange("bytes=-10", 128), { start: 118, end: 127 });
  assert.equal(parseByteRange("bytes=200-300", 128).invalid, true);

  assert.equal(resolveAudioFile(txt, { allowedRoots: [dir] }).status, 403);
  assert.equal(resolveAudioFile(NodePath.join(dir, "missing.mp3"), { allowedRoots: [dir] }).status, 404);
  assert.equal(resolveAudioFile(wav, { allowedRoots: [NodePath.join(dir, "sub")] }).status, 403);

  const server = NodeHttp.createServer((req, res) => serveAudioFile(req, res, { allowedRoots: [dir] }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/__lalala/audio?path=${encodeURIComponent(wav)}`;
  try {
    const full = await fetch(base);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "audio/wav");
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.equal((await full.arrayBuffer()).byteLength, 128);

    const head = await fetch(base, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), "128");

    const partial = await fetch(base, { headers: { range: "bytes=10-25" } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes 10-25/128");
    assert.equal((await partial.arrayBuffer()).byteLength, 16);

    const badRange = await fetch(base, { headers: { range: "bytes=500-600" } });
    assert.equal(badRange.status, 416);

    const blocked = await fetch(`http://127.0.0.1:${port}/__lalala/audio?path=${encodeURIComponent(txt)}`);
    assert.equal(blocked.status, 403);
  } finally {
    server.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

test("imageCache: a picture's thumbnail once the harness made one, and reuses decoded local blob URLs", () => {
  assert.equal(chatThumbUrl("blob:http://127.0.0.1/full"), "blob:http://127.0.0.1/full");
  rememberThumb("blob:http://127.0.0.1/full", "blob:http://127.0.0.1/thumb");
  assert.equal(chatThumbUrl("blob:http://127.0.0.1/full"), "blob:http://127.0.0.1/thumb");
  assert.equal(chatThumbUrl("data:image/png;base64,abc"), "data:image/png;base64,abc");
  assert.equal(chatThumbUrl("blob:http://127.0.0.1/1"), "blob:http://127.0.0.1/1");

  const file = new File([new Uint8Array([1, 2, 3, 4])], "photo.jpg", { type: "image/jpeg" });
  const first = retainLocalImageUrl(file);
  const second = retainLocalImageUrl(file);
  assert.equal(first, second);
  rememberSentImages([file]);
  assert.equal(findLocalFallbackUrl("photo.jpg", 4), first);
  assert.equal(findLocalFallbackUrl("other.jpg", 4), null);
  releaseUnsentImageUrl(file, first);
});

// A PNG with a pHYs chunk of `ppm` pixels per meter (a Mac retina screenshot: 5669, i.e. 144 dpi).
const png = (ppm, { unit = 1, before = [] } = {}) => {
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    return out;
  };
  const phys = new Uint8Array(9);
  new DataView(phys.buffer).setUint32(0, ppm);
  new DataView(phys.buffer).setUint32(4, ppm);
  phys[8] = unit;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", new Uint8Array(13)),
    ...before.map((type) => chunk(type, new Uint8Array(40))),
    ...(ppm === null ? [] : [chunk("pHYs", phys)]),
    chunk("IDAT", new Uint8Array(4)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return bytes;
};

test("chat pictures: a retina screenshot draws at its on-screen size, never blown up past its pixels (Tim, 18 Dec)", async () => {
  // Mac and iPhone screenshots say 144 dpi: two pixels per CSS pixel.
  assert.equal(pngPixelDensity(png(5669)), 2);
  assert.equal(pngPixelDensity(png(5669, { before: ["iCCP", "eXIf"] })), 2);
  assert.equal(pngPixelDensity(png(8504)), 3);
  // 72 dpi, no pHYs, an aspect-only unit, a 300 dpi print export, not a PNG: drawn at its pixels.
  assert.equal(pngPixelDensity(png(2835)), 1);
  assert.equal(pngPixelDensity(png(null)), 1);
  assert.equal(pngPixelDensity(png(5669, { unit: 0 })), 1);
  assert.equal(pngPixelDensity(png(11811)), 1);
  assert.equal(pngPixelDensity(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0])), 1);
  assert.equal(pngPixelDensity(png(5669).slice(0, 40)), 1);
  assert.equal(await readImageDensity(new Blob([png(5669)])), 2);

  // Tim's 782 × 387 screenshot: 391 CSS pixels wide, not the chat's whole width.
  const shot = "blob:http://127.0.0.1/retina-shot";
  rememberImageRatio(shot, 782, 387, { original: true });
  assert.equal(imageWidth(shot), 782);
  rememberImageDensity(shot, 2);
  assert.equal(imageWidth(shot), 391);
  assert.equal(imagePixelWidth(shot), 782);
  // A plain picture keeps its pixel width.
  rememberImageRatio("blob:http://127.0.0.1/plain", 500, 300, { original: true });
  rememberImageDensity("blob:http://127.0.0.1/plain", 1);
  assert.equal(imageWidth("blob:http://127.0.0.1/plain"), 500);

  // A 640 px thumbnail drawn 391 CSS px wide on a 2x screen needs 782 px: the original draws instead.
  assert.equal(needsOriginal({ shownPx: 640, drawnCssPx: 391, devicePixelRatio: 2, originalPx: 782 }), true);
  // The original on screen already, or enough pixels for the box: nothing to swap.
  assert.equal(needsOriginal({ shownPx: 782, drawnCssPx: 391, devicePixelRatio: 2, originalPx: 782 }), false);
  assert.equal(needsOriginal({ shownPx: 640, drawnCssPx: 300, devicePixelRatio: 2, originalPx: 2000 }), false);
  assert.equal(needsOriginal({ shownPx: 640, drawnCssPx: 391, devicePixelRatio: 1, originalPx: 782 }), false);
  assert.equal(needsOriginal({ shownPx: 0, drawnCssPx: 391, devicePixelRatio: 2, originalPx: 782 }), false);
});

test("chat pictures: the picture box is its own width capped at the column, never stretched to it", () => {
  const css = NodeFS.readFileSync(new URL("../../src/voice/v3/v3.css", import.meta.url), "utf8");
  const rule = (selector) => {
    const at = css.indexOf(`\n${selector} {`);
    assert.notEqual(at, -1, `${selector} missing`);
    return css.slice(at, css.indexOf("}", at));
  };
  const pic = rule(".v3-pic");
  assert.match(pic, /width: var\(--v3-pic-w, 100%\);/);
  assert.match(pic, /max-width: 100%;/);
  // Every picture's size known: the plate shrinks to them instead of filling the column.
  assert.match(rule(".v3-plate[data-pics]:not(:has(.v3-pic:not([data-native])))"), /width: fit-content;/);
});

test("iosViewport: detects software keyboard resize, tracks visual offset, and ignores chrome bars or pinch-zoom", () => {
  // Normal state (keyboard closed)
  assert.deepEqual(computeIosViewportState({ innerHeight: 714, visualHeight: 714, visualOffsetTop: 0, scale: 1 }), {
    keyboardOpen: false,
    heightPx: null,
    offsetTopPx: 0,
  });
  // Small Safari address-bar shift (< 100px) should not hide nav bar
  assert.deepEqual(computeIosViewportState({ innerHeight: 714, visualHeight: 650, visualOffsetTop: 0, scale: 1 }), {
    keyboardOpen: false,
    heightPx: null,
    offsetTopPx: 0,
  });
  // Real iOS software keyboard opens (~336px) with visualViewport pan
  assert.deepEqual(computeIosViewportState({ innerHeight: 714, visualHeight: 378, visualOffsetTop: 142.4, scale: 1 }), {
    keyboardOpen: true,
    heightPx: 378,
    offsetTopPx: 142,
  });
  // Pinch-zoom must not trigger keyboard layout mode
  assert.deepEqual(computeIosViewportState({ innerHeight: 714, visualHeight: 357, visualOffsetTop: 80, scale: 2 }), {
    keyboardOpen: false,
    heightPx: null,
    offsetTopPx: 0,
  });
});

test("onAir: multi-sentence caption and word highlight track AudioContext clock, never jumping ahead when scheduled early", () => {
  const s1 = "First sentence plays now.";
  const s2 = "Second sentence follows right after.";
  const s3 = "Third finishes it.";
  const spans1 = wordSpans(s1);
  assert.equal(spans1.map((w) => w.token).join(""), s1);
  assert.equal(spans1.length, 4);
  assert.equal(wordIndexAt(spans1, 0), 0);
  assert.equal(wordIndexAt(spans1, 0.99), 3);

  // Leading and trailing silence are trimmed cleanly from PCM bounds.
  const pcm = new Float32Array(24_000); // 1.0 s at 24 kHz
  for (let i = 2_400; i < 21_600; i += 1) pcm[i] = 0.25; // active 0.1 s .. 0.9 s
  const bounds = measureSpeechBounds(pcm, 24_000);
  assert.ok(Math.abs(bounds.speechStartS - 0.1) < 0.005);
  assert.ok(Math.abs(bounds.speechTrailS - 0.1) < 0.005);

  // All 3 sentences are scheduled ahead onto AudioContext at t=0.1..7.5 s.
  const timeline = [
    { text: s1, startAt: 1.0, endAt: 3.0, speechStartS: 0.1, speechTrailS: 0.1, words: wordSpans(s1) },
    { text: s2, startAt: 3.0, endAt: 5.5, speechStartS: 0.1, speechTrailS: 0.1, words: wordSpans(s2) },
    { text: s3, startAt: 5.5, endAt: 7.0, speechStartS: 0.05, speechTrailS: 0.05, words: wordSpans(s3) },
  ];

  // Topic chime before sentence 1 starts: nothing shown yet.
  assert.equal(activeCaptionAt(timeline, 0.5), null);

  // Early in sentence 1: sentence 1 is current, previous is null (never jumped ahead to sentence 2!).
  const t1Start = activeCaptionAt(timeline, 1.15);
  assert.equal(t1Start?.state.previous, null);
  assert.equal(t1Start?.state.current, s1);
  assert.equal(t1Start?.state.wordIndex, 0);
  assert.equal(t1Start?.state.active, true);

  // Mid-way through sentence 1: word index advances monotonically within sentence 1.
  const t1Mid = activeCaptionAt(timeline, 2.0);
  const t1End = activeCaptionAt(timeline, 2.85);
  assert.equal(t1Mid?.state.current, s1);
  assert.equal(t1End?.state.current, s1);
  assert.ok(t1Mid.state.wordIndex > t1Start.state.wordIndex);
  assert.ok(t1End.state.wordIndex >= t1Mid.state.wordIndex);

  // Sentence 2 begins at t=3.0: sentence 1 becomes previous (dim), sentence 2 starts at word 0.
  const t2Start = activeCaptionAt(timeline, 3.05);
  assert.equal(t2Start?.state.previous, s1);
  assert.equal(t2Start?.state.current, s2);
  assert.equal(t2Start?.state.wordIndex, 0);

  // Sentence 3 begins at t=5.5: sentence 2 becomes previous, sentence 3 tracks to its last word.
  const t3End = activeCaptionAt(timeline, 6.9);
  assert.equal(t3End?.state.previous, s2);
  assert.equal(t3End?.state.current, s3);
  assert.equal(t3End?.state.wordIndex, 2);
});

test("chat links: bare, <…> and markdown http(s) links become links; the sentence's punctuation stays out", () => {
  assert.deepEqual(chatLinks("Here: https://claude.ai/artifact/R3yKv96CiauPjWKND2PwWA."), [
    { text: "Here: " },
    { text: "https://claude.ai/artifact/R3yKv96CiauPjWKND2PwWA", href: "https://claude.ai/artifact/R3yKv96CiauPjWKND2PwWA" },
    { text: "." },
  ]);
  assert.deepEqual(chatLinks("See [the doc](https://example.com/a?b=1#c) now"), [
    { text: "See " },
    { text: "the doc", href: "https://example.com/a?b=1#c" },
    { text: " now" },
  ]);
  assert.deepEqual(chatLinks("(at https://example.com/x) and <http://a.io/y>"), [
    { text: "(at " },
    { text: "https://example.com/x", href: "https://example.com/x" },
    { text: ") and " },
    { text: "http://a.io/y", href: "http://a.io/y" },
  ]);
  assert.deepEqual(chatLinks("[Foo](https://en.wikipedia.org/wiki/Foo_(bar))"), [
    { text: "Foo", href: "https://en.wikipedia.org/wiki/Foo_(bar)" },
  ]);
  assert.deepEqual(chatLinks("https://en.wikipedia.org/wiki/Foo_(bar), ok"), [
    { text: "https://en.wikipedia.org/wiki/Foo_(bar)", href: "https://en.wikipedia.org/wiki/Foo_(bar)" },
    { text: ", ok" },
  ]);
  // Not http(s): stays words (no javascript:, file or t3-context links).
  assert.deepEqual(chatLinks("[x](javascript:alert(1)) [y](t3-context://v1/a) ftp://h/z https:// done"), [
    { text: "[x](javascript:alert(1)) [y](t3-context://v1/a) ftp://h/z https:// done" },
  ]);
  assert.deepEqual(chatLinks("no links here"), [{ text: "no links here" }]);
});

test("markdown replies: tags go without breaking a list's indent or a code block's columns; speech reads no symbols", async () => {
  assert.equal(
    chatReplyText("[new topic] [about: c1] Beta lead: fix is in.\n- **Every cloud request:** alerts\n  - nested [tidy] item\n\n```\na    b\n```"),
    "Beta lead: fix is in.\n- **Every cloud request:** alerts\n  - nested item\n\n```\na    b\n```",
  );
  assert.equal(chatReplyText("[new topic]\n[about: c1]\n[focus: c1] one [settle] two"), "one two");
  const { speakableText } = await import("../../src/voice/speechText.ts");
  assert.equal(
    speakableText("A worker is building the fix:\n- **Every cloud request:** any rise raises an alert.\n1. `kale` [docs](https://x.y)"),
    "A worker is building the fix: Every cloud request: any rise raises an alert. kale docs",
  );
});

test("brain focus: a new [focus:] opens its card; history, repeats and other tags never do", async () => {
  const brainFocus = await import("../../src/voice/v3/brainFocus.ts");
  const { newFocusSeen } = brainFocus;
  const nextFocus = (...args) => brainFocus.nextFocus(...args)?.card ?? null;
  const now = Date.parse("2026-12-09T12:00:00Z");
  const iso = (ms) => new Date(ms).toISOString();
  const row = (id, text, at = now, extra = {}) => ({
    visibility: "local",
    item: { id, type: "assistant_message", text, parentItemId: null, updatedAt: iso(at), ...extra },
  });
  const shell = { id: "brain" };
  const seen = newFocusSeen();
  assert.equal(nextFocus(seen, { shell: null, rows: [] }, now), null);
  assert.equal(nextFocus(seen, { shell, rows: [] }, now), null);
  // The page's first rows are what was already there: never moves.
  const history = [row("a1", "Old. [focus: old-card]", now - 600_000), row("a2", "Recent. [focus: recent]", now - 5_000)];
  assert.equal(nextFocus(seen, { shell, rows: history }, now), null);
  // A new reply with a focus tag (streaming too) opens it, with its #item.
  const streaming = row("a3", "Here. [focus: open-questions#q7] And", now, { streaming: true });
  assert.equal(nextFocus(seen, { shell, rows: [...history, streaming] }, now), "open-questions#q7");
  // The same tag again (the reply growing) does nothing; a second tag in it does.
  const grown = row("a3", "Here. [focus: open-questions#q7] And more.", now);
  assert.equal(nextFocus(seen, { shell, rows: [...history, grown] }, now), null);
  const twice = row("a3", "Here. [focus: open-questions#q7] And [focus: topics]", now);
  assert.equal(nextFocus(seen, { shell, rows: [...history, twice] }, now), "topics");
  // About, card tags, a worker's nested reply and the user's words are not focus.
  const others = [
    row("a4", "[new topic] [about: bench] done"),
    row("a5", "[focus: nested]", now, { parentItemId: "x" }),
    { visibility: "local", item: { id: "u1", type: "user_message", text: "[focus: mine]", parentItemId: null, updatedAt: iso(now) } },
  ];
  assert.equal(nextFocus(seen, { shell, rows: [...history, twice, ...others] }, now), null);
  // History arriving late (a reconnect's older rows) never moves either.
  assert.equal(nextFocus(seen, { shell, rows: [row("a0", "[focus: ancient]", now - 3_600_000), ...history, twice] }, now), null);
  // Another brain thread: its rows seed again.
  assert.equal(nextFocus(seen, { shell: { id: "brain-2" }, rows: [row("b1", "[focus: x]")] }, now), null);
  assert.equal(nextFocus(seen, { shell: { id: "brain-2" }, rows: [row("b1", "[focus: x]"), row("b2", "[focus: y]")] }, now), "y");
  // `[show: …]` (the user asked) is a focus that opens its card's canvas: `go`.
  const shown = row("b3", "[show: blind-voice-pick] There.");
  assert.deepEqual(brainFocus.nextFocus(seen, { shell: { id: "brain-2" }, rows: [row("b1", "[focus: x]"), row("b2", "[focus: y]"), shown] }, now), { card: "blind-voice-pick", go: true });
  const focused = row("b4", "[focus: blind-voice-pick] There.");
  assert.deepEqual(brainFocus.nextFocus(seen, { shell: { id: "brain-2" }, rows: [row("b1", "[focus: x]"), row("b2", "[focus: y]"), shown, focused] }, now), { card: "blind-voice-pick", go: false });
});

test("media follows the user: the channel of their latest own message, pictures inline, none spoken", async () => {
  const { messageChannel, channelAt, replyImages, resolveImageUrl, isLocalPath } = await import("../../src/voice/mediaRoute.ts");
  assert.equal(messageChannel("show me the mockup\n\n[canvas: Main (id c1) · follow off · delegates: default]"), "app");
  assert.equal(messageChannel("[telegram] send me the design"), "telegram");
  assert.equal(messageChannel("[new topic] worker: done"), null, "a wake never moves the channel");
  assert.equal(messageChannel(undefined), null);

  const row = (type, channel, at) => ({ item: { type, channel, startedAt: new Date(at).toISOString() } });
  const rows = [row("user_message", "app", 1_000), row("user_message", "telegram", 3_000), row("user_message", null, 4_000)];
  assert.equal(channelAt(rows), "telegram");
  assert.equal(channelAt(rows, 2_000), "app", "as of a reply that started before the Telegram message");
  assert.equal(channelAt([]), null);

  const reply = "Here it is. ![Home screen, new](/tmp/design/home.png) and ![web](https://cdn.example.com/x.png) ![clip](/tmp/a.mp3) ![again](/tmp/design/home.png) ![t](~/shots/t.webp)";
  assert.deepEqual(replyImages(reply), [
    { alt: "Home screen, new", path: "/tmp/design/home.png" },
    { alt: "t", path: "~/shots/t.webp" },
  ]);
  assert.equal(resolveImageUrl("/tmp/design/home.png"), "/__lalala/image?path=%2Ftmp%2Fdesign%2Fhome.png");
  assert.equal(resolveImageUrl("file:///tmp/a%20b.jpg"), "/__lalala/image?path=%2Ftmp%2Fa%20b.jpg");
  assert.equal(resolveImageUrl("https://cdn.example.com/x.png"), "https://cdn.example.com/x.png");
  assert.equal(resolveImageUrl("/tmp/notes.txt"), "", "only pictures");
  assert.equal(resolveImageUrl("/tmp/icon.svg"), "", "never svg");
  const { retryImageUrl } = await import("../../src/voice/mediaRoute.ts");
  assert.equal(retryImageUrl("/__lalala/image?path=%2Ftmp%2Fa.png", 0), "/__lalala/image?path=%2Ftmp%2Fa.png", "first try as is");
  assert.equal(retryImageUrl("/__lalala/image?path=%2Ftmp%2Fa.png", 2), "/__lalala/image?path=%2Ftmp%2Fa.png&retry=2", "a retry asks the server again");
  assert.equal(retryImageUrl("https://cdn.example.com/x.png?sig=1", 3), "https://cdn.example.com/x.png?sig=1", "a signed link never changes");
  assert.equal(isLocalPath("/__lalala/image?path=x"), false);

  // The chat keeps the picture for markdown; speech never says it, the words around it stay.
  assert.equal(chatReplyText("Done. ![Home screen](/tmp/home.png)"), "Done. ![Home screen](/tmp/home.png)");
  assert.equal(speakableText("Here is the new home screen. ![Home screen, new](/tmp/home.png)"), "Here is the new home screen.");
  assert.equal(speakableText("See [the doc](https://example.com)."), "See the doc.");
  // The built-in brief says so, for every user.
  const brain = NodeFS.readFileSync(new URL("../../src/voice/brain.md", import.meta.url), "utf8");
  assert.match(brain, /Media follows the user\./);
  assert.match(brain, /never to two channels/);
  assert.match(brain, /!\[what it shows\]\(\/absolute\/path\/picture\.png\)/);
});

test("media follows the user: the server sends a reply's pictures to Telegram only when the user last wrote from there", async () => {
  const { createMediaSend, mediaCommand, localFile } = await import("../../vite/mediaSend.mjs");
  assert.equal(mediaCommand(""), null);
  assert.deepEqual(mediaCommand("  /opt/bin/send-me   --photo "), ["/opt/bin/send-me", "--photo"]);
  assert.equal(localFile("file:///tmp/a%20b.png", "/w"), "/tmp/a b.png");
  assert.equal(localFile("shots/x.png", "/w"), "/w/shots/x.png");

  const t = (ms) => new Date(ms).toISOString();
  const user = (id, channel, at) => ({ item: { id, type: "user_message", channel, parentItemId: null, startedAt: t(at), updatedAt: t(at) } });
  const reply = (id, text, at, streaming = false) => ({
    item: { id, type: "assistant_message", text, streaming, parentItemId: null, startedAt: t(at), updatedAt: t(at + 500) },
  });
  const runs = [];
  // Pictures go one after the other (albums: scripts/media-album).
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  const media = createMediaSend({ command: ["/opt/bin/send-me", "--photo"], album: null, workspaceRoot: "/w", startedAt: 10_000, run: (file, args) => runs.push([file, ...args]) });
  assert.equal(media.configured, true);

  const rows = [
    reply("old", "![old](/tmp/old.png)", 1_000),
    user("u1", "app", 11_000),
    reply("r1", "Here. ![Home](/tmp/home.png)", 12_000),
  ];
  media.take(rows);
  assert.deepEqual(runs, [], "answered in the app: the chat shows it, nothing goes to Telegram; an old reply never goes");

  rows.push(user("u2", "telegram", 13_000), reply("r2", "Sent. ![Home v2](/tmp/home2.png) ![Menu](/tmp/menu.jpg)", 14_000, true));
  media.take(rows);
  assert.deepEqual(runs, [], "never while the reply still streams");
  rows[4] = reply("r2", "Sent. ![Home v2](/tmp/home2.png) ![Menu](/tmp/menu.jpg)", 14_000);
  rows.push(user("wake", null, 15_000), reply("r3", "Results are in, nothing to show.", 15_500));
  media.take(rows);
  media.take(rows);
  await settled();
  assert.deepEqual(runs, [
    ["/opt/bin/send-me", "--photo", "/tmp/home2.png", "Home v2"],
    ["/opt/bin/send-me", "--photo", "/tmp/menu.jpg", "Menu"],
  ], "each picture once, to Telegram; a wake doesn't move the channel");
  assert.equal(media.channel(rows), "telegram");

  rows.push(user("u3", "app", 16_000), reply("r4", "![Back](/tmp/back.png)", 17_000));
  media.take(rows);
  await settled();
  assert.equal(runs.length, 2, "back in the app: stays in the chat");

  const unset = createMediaSend({ command: null, startedAt: 0, run: () => assert.fail("no command, nothing runs") });
  unset.take(rows);
});

test("image route: serves pictures, never other files, svg or files outside the roots", async () => {
  const { resolveImageFile, serveImageFile } = await import("../../vite/audioFile.mjs");
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-image-"));
  const png = NodePath.join(dir, "shot.png");
  NodeFS.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
  NodeFS.writeFileSync(NodePath.join(dir, "x.svg"), "<svg/>");
  NodeFS.writeFileSync(NodePath.join(dir, "a.mp3"), "ID3");
  assert.equal(resolveImageFile(NodePath.join(dir, "x.svg"), { allowedRoots: [dir] }).status, 403);
  assert.equal(resolveImageFile(NodePath.join(dir, "a.mp3"), { allowedRoots: [dir] }).status, 403);
  assert.equal(resolveImageFile(png, { allowedRoots: [NodePath.join(dir, "sub")] }).status, 403);
  assert.equal(resolveImageFile(NodePath.join(dir, "missing.png"), { allowedRoots: [dir] }).status, 404);

  const server = NodeHttp.createServer((req, res) => serveImageFile(req, res, { allowedRoots: [dir] }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const ok = await fetch(`http://127.0.0.1:${port}/__lalala/image?path=${encodeURIComponent(png)}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await ok.arrayBuffer()).byteLength, 10);
    const svg = await fetch(`http://127.0.0.1:${port}/__lalala/image?path=${encodeURIComponent(NodePath.join(dir, "x.svg"))}`);
    assert.equal(svg.status, 403);
  } finally {
    server.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
