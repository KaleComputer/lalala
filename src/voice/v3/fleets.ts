/**
 * The Agents tab's fleets: the agents the brain started (the bridge's agent list) and the secrets
 * agents ask for, grouped into the jobs they belong to. A fleet is the agents whose thread titles
 * share a job ("Pricing page · builder", "Pricing page · reviewer"); an agent alone is a fleet of one.
 * A sub-agent (a thread another one delegated to) sits under the run that started it, as deep as
 * they go, each with its own state. Pure (no React, no DOM, type imports only), so Node's tests load it as it is.
 */
import type { AgentRun } from "../agents/model";
import type { SecretAsk } from "../../t3/bridgeState";

/** run: working (cyan) · ask: needs the user (yellow) · wait: queued (hollow red) · done (dim) · fail (red). */
export type RunState = "run" | "ask" | "wait" | "done" | "fail";

export type FleetRun = {
  readonly id: string;
  /** The agent's own name in its fleet ("Builder"), or its whole title when it is alone. */
  readonly title: string;
  readonly step: string | null;
  readonly state: RunState;
  readonly startedAt: string;
  readonly completedAt: string | null;
  /** The agent's T3 Code thread, when known. */
  readonly link: string | null;
  /** The secret it waits for (answered right on the Agents tab and in the chat). */
  readonly ask: SecretAsk | null;
  /** The model it runs on, when known. */
  readonly model: string | null;
  /** Runs on a linked machine: no thread here to open. */
  readonly remote: boolean;
  /** The sub-agents it started: the most pressing first, then in the order they started. */
  readonly children: ReadonlyArray<FleetRun>;
  /** Kept by a filter only because a sub-agent under it matches (shown dim, for where it sits). */
  readonly context?: true;
};

export type Fleet = {
  readonly id: string;
  readonly name: string;
  readonly runs: ReadonlyArray<FleetRun>;
  /** The fleet's most pressing state: ask, then run, wait, fail, done. */
  readonly state: RunState;
};

export type Tally = {
  readonly working: number;
  readonly needsYou: number;
  readonly queued: number;
  readonly done: number;
  readonly failed: number;
};

/** A waiting agent whose step reads like this waits on the user, not on another agent. */
const ASKS_USER = /\b(approv|permission|input|answer|login|log in|sign in|secret|token|password|needs you|confirm)/i;
/** Between a job and an agent's part in it: "Job · part", "Job: part", "Job — part", "Job / part". */
const SPLIT = /\s+[·—–|/]\s+|\s+-\s+|:\s+/;

const PRIORITY: Record<RunState, number> = { ask: 0, run: 1, wait: 2, fail: 3, done: 4 };

export function runState(agent: Pick<AgentRun, "status" | "step">, ask: SecretAsk | null): RunState {
  if (ask !== null) return "ask";
  switch (agent.status) {
    case "running":
      return "run";
    case "waiting":
      return agent.step !== null && ASKS_USER.test(agent.step) ? "ask" : "wait";
    case "failed":
      return "fail";
    default:
      return "done";
  }
}

const words = (text: string) => text.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
const capital = (text: string) => (text === "" ? text : text[0]!.toUpperCase() + text.slice(1));

/**
 * Where a title's job ends: `job` the fleet it would join, `part` the agent's own name in it.
 * "Pricing page · builder" → Pricing page / Builder; "pr-review-2" → Pr review / 2;
 * "Summary" → no job of its own (null).
 */
export function splitTitle(title: string): { readonly job: string | null; readonly part: string } {
  const clean = title.trim();
  const at = SPLIT.exec(clean);
  if (at !== null && at.index > 0 && at.index + at[0].length < clean.length) {
    return { job: clean.slice(0, at.index).trim(), part: capital(clean.slice(at.index + at[0].length).trim()) };
  }
  // A slug or plain words: the first two words are the job ("speech-bench-tiny" → speech bench).
  const parts = words(clean).split(" ");
  if (parts.length >= 3) return { job: parts.slice(0, 2).join(" "), part: capital(parts.slice(2).join(" ")) };
  return { job: null, part: clean };
}

const keyOf = (job: string) => words(job).toLowerCase();

type Member = { readonly run: FleetRun; readonly job: string | null; readonly part: string; readonly full: string };

const started = (run: FleetRun) => {
  const at = Date.parse(run.startedAt);
  return Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER;
};
const byPressing = (a: FleetRun, b: FleetRun) => PRIORITY[a.state] - PRIORITY[b.state] || started(a) - started(b);

/** A sub-agent's title without its parent's ("Voice subagent 2" under "Voice" → "Subagent 2"). */
function childTitle(title: string, parent: string): string {
  if (parent === "" || !title.toLowerCase().startsWith(parent.toLowerCase())) return title;
  const rest = title.slice(parent.length).replace(/^[\s·:—–|/-]+/, "");
  return rest === "" ? title : capital(rest);
}

/** Every run in `runs` and under them, depth first. */
export function* eachRun(runs: ReadonlyArray<FleetRun>): Generator<FleetRun> {
  for (const run of runs) {
    yield run;
    yield* eachRun(run.children);
  }
}

/** Every run of every fleet, sub-agents included. */
export const allRuns = (fleets: ReadonlyArray<Fleet>): FleetRun[] => fleets.flatMap((fleet) => [...eachRun(fleet.runs)]);

/**
 * The fleets, the most pressing first (one waiting on the user, then working ones), the newest
 * first among equals; each fleet's agents in the order they started, each with its sub-agents.
 */
export function groupFleets(agents: ReadonlyArray<AgentRun>, asks: ReadonlyArray<SecretAsk>): Fleet[] {
  const asked = new Map<string, SecretAsk>();
  for (const ask of asks) if (!asked.has(ask.threadId)) asked.set(ask.threadId, ask);
  type Node = { run: FleetRun; parentId: string | null; kids: Node[] };
  const nodes = new Map<string, Node>();
  for (const agent of agents) {
    const ask = asked.get(agent.id) ?? null;
    asked.delete(agent.id);
    nodes.set(agent.id, {
      parentId: agent.parentId ?? null,
      kids: [],
      run: {
        id: agent.id,
        title: agent.title,
        step: ask !== null ? `needs you: ${ask.label}` : agent.step,
        state: runState(agent, ask),
        startedAt: agent.startedAt,
        completedAt: agent.completedAt,
        link: agent.link,
        ask,
        model: agent.model ?? null,
        remote: agent.remote === true,
        children: [],
      },
    });
  }
  // A sub-agent hangs under its parent; one whose parent isn't listed (or a loop) stands alone.
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    let parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    for (let up = parent, hops = 0; up !== undefined && hops < 64; up = up.parentId === null ? undefined : nodes.get(up.parentId), hops += 1) {
      if (up === node) parent = undefined;
    }
    if (parent === undefined) roots.push(node);
    else parent.kids.push(node);
  }
  const build = (node: Node): FleetRun => {
    const children = node.kids
      .map((kid) => {
        const run = build(kid);
        return { ...run, title: childTitle(run.title, node.run.title) };
      })
      .toSorted(byPressing);
    return children.length === 0 ? node.run : { ...node.run, children };
  };

  const members: Member[] = roots.map((node) => {
    const run = build(node);
    const { job, part } = splitTitle(run.title);
    return { job, part, full: run.title, run };
  });
  // A secret from a thread the agent list doesn't have: an agent of its own that needs the user.
  for (const ask of asked.values()) {
    const { job, part } = splitTitle(ask.thread);
    members.push({
      job,
      part,
      full: ask.thread,
      run: {
        id: `ask:${ask.turnItemId}`,
        title: ask.thread,
        step: `needs you: ${ask.label}`,
        state: "ask",
        startedAt: "",
        completedAt: null,
        link: null,
        ask,
        model: null,
        remote: false,
        children: [],
      },
    });
  }

  // A job is a fleet once two agents share it; an agent alone keeps its whole title.
  const count = new Map<string, number>();
  for (const member of members) if (member.job !== null) count.set(keyOf(member.job), (count.get(keyOf(member.job)) ?? 0) + 1);
  const fleets = new Map<string, { name: string; runs: FleetRun[] }>();
  for (const member of members) {
    const shared = member.job !== null && (count.get(keyOf(member.job)) ?? 0) >= 2;
    const key = shared ? `job:${keyOf(member.job!)}` : `one:${member.run.id}`;
    const name = shared ? capital(words(member.job!)) : member.full;
    const fleet = fleets.get(key) ?? { name, runs: [] };
    fleet.runs.push(shared ? { ...member.run, title: member.part } : member.run);
    fleets.set(key, fleet);
  }

  return [...fleets]
    .map(([id, fleet]) => {
      const runs = fleet.runs.toSorted((a, b) => started(a) - started(b));
      const state = [...eachRun(runs)].reduce<RunState>((best, run) => (PRIORITY[run.state] < PRIORITY[best] ? run.state : best), "done");
      return { id, name: fleet.name, runs, state, latest: Math.max(...runs.map(started)) };
    })
    .toSorted((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.latest - a.latest)
    .map(({ latest: _latest, ...fleet }) => fleet);
}

export function tallyFleets(fleets: ReadonlyArray<Fleet>): Tally {
  const tally = { working: 0, needsYou: 0, queued: 0, done: 0, failed: 0 };
  for (const fleet of fleets)
    for (const run of eachRun(fleet.runs)) {
      if (run.state === "run") tally.working += 1;
      else if (run.state === "ask") tally.needsYou += 1;
      else if (run.state === "wait") tally.queued += 1;
      else if (run.state === "fail") tally.failed += 1;
      else tally.done += 1;
    }
  return tally;
}

/**
 * The fleets narrowed to the states picked on the tally (Tim, 10 Dec: "only those are visible";
 * none or all picked shows everything). A run that doesn't match stays, marked `context`, only when a
 * sub-agent under it does; a fleet with nothing left goes. Each fleet's state is its kept runs'.
 */
export function filterFleets(fleets: ReadonlyArray<Fleet>, states: ReadonlySet<RunState>): ReadonlyArray<Fleet> {
  if (states.size === 0) return fleets;
  const keep = (runs: ReadonlyArray<FleetRun>): FleetRun[] =>
    runs.flatMap((run) => {
      const children = keep(run.children);
      if (states.has(run.state)) return [{ ...run, children }];
      return children.length > 0 ? [{ ...run, children, context: true as const }] : [];
    });
  return fleets.flatMap((fleet) => {
    const runs = keep(fleet.runs);
    if (runs.length === 0) return [];
    const state = [...eachRun(runs)]
      .filter((run) => run.context !== true)
      .reduce<RunState>((best, run) => (PRIORITY[run.state] < PRIORITY[best] ? run.state : best), "done");
    return [{ ...fleet, runs, state }];
  });
}

const pad = (value: number) => String(value).padStart(2, "0");
/** A run's clock, tabular: mm:ss under an hour, then h:mm:ss. */
export function runClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const clock = `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

/** What a run shows on its right: its time working, "queued", or how long it took. */
export function runTime(run: FleetRun, now: number): string {
  if (run.state === "wait") return "queued";
  const start = Date.parse(run.startedAt);
  if (!Number.isFinite(start)) return run.state === "ask" ? "now" : "";
  if (run.state === "run" || run.state === "ask") return runClock(now - start);
  const end = run.completedAt === null ? Number.NaN : Date.parse(run.completedAt);
  if (run.state === "fail") return "failed";
  return Number.isFinite(end) && end > start ? runClock(end - start) : "done";
}

/** A parent with more sub-agents than this shows the first `FOLDED_SHOWN` and a "+n more" row. */
export const FOLD_AT = 4;
export const FOLDED_SHOWN = 3;

/**
 * One row of a fleet's list: a run at its depth (0 for the fleet's own agents), or the toggle that
 * folds or unfolds a parent's sub-agents. `parent` is the parent run's row index (-1 at the top).
 */
export type TreeRow =
  | { readonly kind: "run"; readonly run: FleetRun; readonly depth: number; readonly parent: number }
  | {
      readonly kind: "more";
      readonly of: string;
      /** Sub-agents folded away; 0 when they all show (the row then folds them again). */
      readonly hidden: number;
      readonly depth: number;
      readonly parent: number;
    };

const holds = (run: FleetRun, id: string | null): boolean =>
  id !== null && (run.id === id || run.children.some((child) => holds(child, id)));

/**
 * A fleet's rows, sub-agents under their parents. A parent with many sub-agents is folded unless
 * `unfolded` has it, or one of the folded ones is `keep` (the agent just open).
 */
export function treeRows(runs: ReadonlyArray<FleetRun>, unfolded: ReadonlySet<string>, keep: string | null = null): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (list: ReadonlyArray<FleetRun>, depth: number, parent: number) => {
    for (const run of list) {
      const at = rows.length;
      rows.push({ kind: "run", run, depth, parent });
      const kids = run.children;
      if (kids.length === 0) continue;
      const many = kids.length > FOLD_AT;
      const folded = many && !unfolded.has(run.id) && !kids.slice(FOLDED_SHOWN).some((kid) => holds(kid, keep));
      walk(folded ? kids.slice(0, FOLDED_SHOWN) : kids, depth + 1, at);
      if (many) rows.push({ kind: "more", of: run.id, hidden: folded ? kids.length - FOLDED_SHOWN : 0, depth: depth + 1, parent: at });
    }
  };
  walk(runs, 0, -1);
  return rows;
}

/**
 * The tree's layout on a desktop (px): you and lalala on the left, the fleets in the middle, each
 * fleet's agents on the right, joined by right-angled wires; a sub-agent's row is indented under
 * its parent's and wired to it. `width` is the plate's inner width.
 */
export type TreeLayout = {
  readonly width: number;
  readonly height: number;
  readonly you: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly brain: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly fleets: ReadonlyArray<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  readonly runs: ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>>;
  /** SVG path data, every segment horizontal or vertical. */
  readonly wires: ReadonlyArray<string>;
};

const ROW_H = 60;
const RUN_H = 50;
const SUB_H = 42;
const INDENT = 30;
const GAP = 26;
const PAD = 36;

type RowShape = { readonly depth?: number; readonly parent?: number; readonly kind?: string };
const shapeOf = (row: unknown): { depth: number; parent: number; small: boolean } => {
  const shape = typeof row === "object" && row !== null ? (row as RowShape) : {};
  const depth = shape.depth ?? 0;
  return { depth, parent: shape.parent ?? -1, small: depth > 0 || shape.kind === "more" };
};

export function deskTree(fleets: ReadonlyArray<{ readonly runs: ReadonlyArray<unknown> }>, width: number): TreeLayout {
  const inner = Math.max(720, width);
  const you = { x: PAD, y: 0, w: 58, h: 34 };
  const brain = { x: you.x + you.w + 40, y: 0, w: 190, h: 42 };
  const fx = brain.x + brain.w + 70;
  const rx = Math.round(inner * 0.58);
  const fw = Math.min(380, rx - 80 - fx);
  const rw = inner - rx - PAD;
  let y = PAD;
  const fleetBoxes = [];
  const runBoxes = [];
  const wires: string[] = [];
  for (const fleet of fleets) {
    const rows = fleet.runs.length === 0 ? [0] : fleet.runs;
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    const tops: number[] = [];
    for (const row of rows) {
      const { depth, parent, small } = shapeOf(row);
      const indent = Math.min(depth, 4) * INDENT;
      const h = small ? SUB_H : RUN_H;
      const box = { x: rx + indent, y, w: rw - indent, h };
      boxes.push(box);
      if (depth === 0) tops.push(y + h / 2);
      else {
        const up = boxes[parent];
        if (up !== undefined) wires.push(`M${up.x + 14} ${up.y + up.h}V${y + h / 2}H${box.x}`);
      }
      y += h + (ROW_H - RUN_H);
    }
    runBoxes.push(boxes);
    const first = tops[0] ?? y;
    const mid = Math.round((first + (tops.at(-1) ?? first)) / 2);
    fleetBoxes.push({ x: fx, y: mid - 17, w: fw, h: 34 });
    const bend = Math.round((fx + fw + rx) / 2);
    for (const top of tops) wires.push(`M${fx + fw} ${mid}H${bend}V${top}H${rx}`);
    y += GAP;
  }
  const height = Math.max(y - GAP + PAD, 160);
  const mids = fleetBoxes.map((box) => box.y + box.h / 2);
  const by = mids.length > 0 ? Math.round((mids[0]! + mids.at(-1)!) / 2) : Math.round(height / 2);
  you.y = by - you.h / 2;
  brain.y = by - brain.h / 2;
  const trunk = Math.round((brain.x + brain.w + fx) / 2);
  wires.push(`M${you.x + you.w} ${by}H${brain.x}`);
  for (const mid of mids) wires.push(`M${brain.x + brain.w} ${by}H${trunk}V${mid}H${fx}`);
  return { width: inner, height, you, brain, fleets: fleetBoxes, runs: runBoxes, wires };
}

/** The phone's small tree: you → lalala → up to `max` fleets in a column, the rest as "+n". */
export function phoneTree(count: number, width: number, max = 4): TreeLayout & { readonly more: number } {
  const shown = Math.min(count, max);
  const more = count - shown;
  const rows = Math.max(1, shown + (more > 0 ? 1 : 0));
  const STEP = 44;
  const height = Math.max(110, rows * STEP + 14);
  const by = Math.round(height / 2);
  const you = { x: 12, y: by - 15, w: 50, h: 30 };
  const brain = { x: 80, y: by - 19, w: 100, h: 38 };
  const fx = 206;
  const fw = Math.max(96, width - fx - 12);
  const top = Math.round((height - rows * STEP) / 2) + 7;
  const fleets = Array.from({ length: rows }, (_, i) => ({ x: fx, y: top + i * STEP, w: fw, h: 30 }));
  const trunk = Math.round((brain.x + brain.w + fx) / 2);
  const wires = [`M${you.x + you.w} ${by}H${brain.x}`];
  for (const box of fleets.slice(0, count === 0 ? 0 : rows)) wires.push(`M${brain.x + brain.w} ${by}H${trunk}V${box.y + 15}H${fx}`);
  return { width, height, you, brain, fleets: count === 0 ? [] : fleets, runs: [], wires: count === 0 ? wires.slice(0, 1) : wires, more };
}
