import type { OrchestrationV2ProjectedTurnItem, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import cardsBrief from "./brain-cards.md?raw";
import filesBrief from "./brain-files.md?raw";
import inboxBrief from "./brain-inbox.md?raw";
import topicsBrief from "./brain-topics.md?raw";
import brainBrief from "./brain.md?raw";
import { unansweredTag } from "./coalesce";
import { heldTag, isHeardLine, tagLine } from "./results";
import { isFollowing } from "./follow";
import { inboxTag } from "./inbox/store";
import { topicsCardOn } from "./topics/store";
import { delegatesTag, syncedSettings } from "./settingsStore";

/**
 * How the brain makes cards depends on the host: the app loads new code under src/voice/extras/,
 * lalala.talk's prebuilt page shows the files its harness reads (brainCards.ts).
 */
const brief = () => {
  const host = globalThis.__lalalaAdapters?.harness?.readFile
    ? cardsBrief
    : filesBrief.replaceAll("{port}", String(import.meta.env.LALALA_PORT));
  // Labs: the away inbox's part only while it is on, so nobody else's brain carries it.
  const inbox = syncedSettings().labs.awayInbox
    ? `\n${inboxBrief.replaceAll("{inbox}", inboxReadLine())}`
    : "";
  // The topics' part only while a Topics card is on some canvas.
  const topics = topicsCardOn() ? `\n${topicsBrief.replaceAll("{topics}", topicsReadLine())}` : "";
  const own = globalThis.__lalalaUserRules?.trim();
  return own
    ? `${brainBrief}${host.trimEnd()}\n${inbox}${topics}\nThe user's own rules (these win where they differ)\n\n${own}\n`
    : `${brainBrief}${host}${inbox}${topics}`;
};

/** Where this host's brain reads the whole inbox: the app's route, or the file in its project. */
const inboxReadLine = () =>
  globalThis.__lalalaAdapters?.harness?.readFile
    ? "`.lalala/inbox.json` in this project"
    : `\`curl -s http://127.0.0.1:${import.meta.env.LALALA_PORT}/__lalala/t3/inbox\``;

/** Where this host's brain reads the whole topics list: the app's route, or the file in its project. */
const topicsReadLine = () =>
  globalThis.__lalalaAdapters?.harness?.readFile
    ? "`.lalala/topics.json` in this project"
    : `\`curl -s http://127.0.0.1:${import.meta.env.LALALA_PORT}/__lalala/t3/topics\``;

declare global {
  /** The user's own brain rules (src/voice/brain.user.md, gitignored), loaded lazily in the app. */
  var __lalalaUserRules: string | undefined;
  /** The user's every-turn rules (src/voice/brain.turn.md, gitignored), loaded lazily in the app. */
  var __lalalaTurnRules: string | undefined;
  /** Loads the app's local userRules module on first send or call (never set on lalala.talk). */
  var __lalalaLoadUserRules: (() => Promise<unknown>) | undefined;
}

/**
 * The brain's instructions travel in the voice thread itself, so they must come back whenever the
 * thread could have lost them: on its first turn, after any compaction or model switch, and after
 * they change.
 */
const briefVersion = () => {
  const text = brief();
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0;
  }
  return hash.toString(36);
};

const storageKey = (threadId: ThreadId) => `lalala:brief:${threadId}`;

const BRIEF_LABEL = "lalala voice rules";
/** T3 drops a terminal record over this (composerContext.ts), and the rules with it. */
const TERMINAL_TEXT_MAX = 64_000;
const briefId = () => `lalala-brief-${briefVersion()}`;

/**
 * The rules ride as a context record (a folded chip in T3's chat; the provider gets the full
 * text after the user's words), so their message shows only what they said. T3 carries free text
 * only in a terminal record, hence the kind.
 */
export function withBrief(text: string): {
  text: string;
  context?: { version: 1; records: ReadonlyArray<Record<string, unknown>> };
} {
  const rules = brief();
  if (rules.length > TERMINAL_TEXT_MAX) return { text: `${rules}\n---\n\nThe user says: ${text}` };
  const contextId = briefId();
  return {
    text: `[${BRIEF_LABEL}](t3-context://v1/terminal/${contextId})\n\n${text}`,
    context: {
      version: 1,
      records: [
        {
          version: 1,
          contextId,
          label: BRIEF_LABEL,
          kind: "terminal",
          terminalId: "lalala",
          terminalLabel: BRIEF_LABEL,
          lineStart: 1,
          lineEnd: rules.split("\n").length,
          text: rules,
        },
      ],
    },
  };
}

/**
 * the user's open canvas, follow mode and the settings for new threads, for the brain:
 * `[canvas: Ideas (id c1x) · follow on · delegates: default effort=high fastMode=false]`.
 * Before it, what the brain wrote that he didn't hear, if anything (results.ts, topicHold's unheardLines):
 * `[unheard: the user has NOT heard result "Kokoro: done. It took ten…" · "Step two: open…"]`. Then their
 * earlier messages the brain hasn't answered yet, if any (coalesce.ts): `[unanswered: "what about the
 * docs…"]`, and the results that still wait in the call, with those he has heard (results.ts's heldTag).
 */
export function withCanvas(
  text: string,
  unheard: ReadonlyArray<string> = [],
  unanswered: ReadonlyArray<string> = [],
  /** Outside results that wait in the call, as results.ts writes them. */
  held: ReadonlyArray<string> = [],
): string {
  const canvases = globalThis.__lalalaCanvases?.snapshot();
  const open = canvases?.list.find((canvas) => canvas.id === canvases.active);
  const follow = isFollowing() ? "on" : "off";
  const canvas = open ? `${open.name} (id ${open.id})` : "none";
  const lost = unheard.filter((line) => !isHeardLine(line));
  const missed =
    lost.length === 0
      ? ""
      : `[unheard: the user has NOT heard ${lost.map(tagLine).join(" · ")}]\n`;
  return `${text}\n\n${missed}${unansweredTag(unanswered)}${heldTag(held, unheard.filter(isHeardLine))}${inboxTag()}${turnRulesTag()}[canvas: ${canvas} · follow ${follow} · delegates: ${delegatesTag()}]`;
}

// Every-turn rules ride at the end of each message, so no compaction or model switch can bury them.
const TURN_RULES_MAX = 600;

/** `[every turn: …]\n` from brain.turn.md (one line, capped), "" without the file. */
export function turnRulesTag(rules = globalThis.__lalalaTurnRules): string {
  const line = (rules ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/[[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return "";
  return `[every turn: ${line.length > TURN_RULES_MAX ? `${line.slice(0, TURN_RULES_MAX).trimEnd()}…` : line}]\n`;
}

export function needsBrief(
  threadId: ThreadId,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  /** When the thread last compacted, for when its items are not loaded (no call). */
  compactedAt: number | null = null,
): boolean {
  let briefed: { version?: string; at?: number } | null = null;
  try {
    briefed = JSON.parse(localStorage.getItem(storageKey(threadId)) ?? "null");
  } catch {
    briefed = null;
  }
  // Another device may have sent these rules already: the thread says so for every device.
  const id = briefId();
  let inThread = false;
  for (const { item } of items) {
    // A new model may start from a handoff that leaves the rules out (T3 Code's model switch).
    if (item.type === "compaction" || item.modelSwitch === true) inThread = false;
    if (item.briefId === id) inThread = true;
  }
  if (inThread) return false;
  if (briefed?.version !== briefVersion() || typeof briefed.at !== "number") return true;
  const since = briefed.at;
  if (compactedAt !== null && compactedAt > since) return true;
  return items.some(
    ({ item }) =>
      (item.type === "compaction" || item.modelSwitch === true) &&
      DateTime.toEpochMillis(item.updatedAt) > since,
  );
}

export function markBriefed(threadId: ThreadId): void {
  localStorage.setItem(
    storageKey(threadId),
    JSON.stringify({ version: briefVersion(), at: Date.now() }),
  );
}
