// The brain's run 6106 (29 Dec, 10:58:42 UTC) as T3 wrote it, with the words changed: an update from
// one thread was being written when another thread's message was steered into the turn. T3 ended the
// reply as "interrupted" 6 ms before the message's own row, and the brain wrote it again whole.
const RUN = "run-6106";
const at = (time) => `2026-12-29T10:58:${time}Z`;
const item = (id, type, started, updated, more) => ({
  id, threadId: "brain", runId: RUN, parentItemId: null, type, status: "completed",
  startedAt: at(started), updatedAt: at(updated), ...more,
});

export const HALF = "[new topic] Docs: the build passed 12 of 15 pages with the new theme. The biggest";
export const WHOLE =
  "[new topic] Docs: the build passed 12 of 15 pages with the new theme. The search page is fixed first because it can hide the menu.";
export const OTHER = "[new topic] Site: the review passed 15 of 22 points. Six failed, so it is not through yet.";

const wake = item("wake", "user_message", "03.682", "03.682", {
  messageId: "m-wake", senderThreadId: "docs", inputIntent: "turn_start", createdBy: "agent", text: "from docs: 12 of 15",
});
const half = (text, updated, streaming) =>
  item("half", "assistant_message", "42.093", updated, { messageId: "m-half", text, streaming, status: streaming ? "running" : "interrupted" });
const steer = item("steer", "user_message", "42.379", "42.396", {
  messageId: "m-steer", senderThreadId: "site", inputIntent: "steer", createdBy: "agent", text: "from site: 15 of 22",
});
const reply = (id, text, started, updated, streaming) =>
  item(id, "assistant_message", started, updated, { messageId: `m-${id}`, text, streaming, status: streaming ? "running" : "completed" });

/** Every update of the run's items, in the order T3 sent them. */
export const EVENTS = [
  wake,
  half(HALF.slice(0, 30), "42.150", true),
  half(HALF, "42.300", true),
  half(HALF, "42.390", false),
  steer,
  reply("whole", "[new to", "44.984", "45.000", true),
  reply("whole", WHOLE.slice(0, 40), "44.984", "45.200", true),
  reply("whole", WHOLE.slice(0, 100), "44.984", "45.600", true),
  reply("whole", WHOLE, "44.984", "46.028", false),
  reply("other", OTHER.slice(0, 50), "57.609", "57.900", true),
  reply("other", OTHER, "57.609", "58.305", false),
];

/** The same run as a snapshot has it after a reload: each item once, as it ended. */
export const SNAPSHOT = [...new Map(EVENTS.map((entry) => [entry.id, entry])).values()].sort((a, b) =>
  a.startedAt.localeCompare(b.startedAt),
);
