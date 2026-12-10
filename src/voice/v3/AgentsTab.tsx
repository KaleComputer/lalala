// The Agents tab, loaded on its first open: you, lalala, its fleets and their agents as a tree, each
// agent's sub-agents nested under it (working cyan, needs you yellow, queued a hollow red square, done
// dim), then the factories that start a fleet with one tap. Fleets come from the bridge's agent list
// and the secrets agents ask for.
import { type CSSProperties, type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";

import type { BridgeState } from "../../t3/bridge";
import { StreamerText } from "../streamerMode";
import { AgentThread } from "./AgentThread";
import {
  type Factory,
  factoryBrief,
  factoryId,
  readFactories,
  removeFactory,
  saveFactory,
  writeFactories,
} from "./factories";
import {
  type Fleet,
  type FleetRun,
  type RunState,
  type TreeRow,
  allRuns,
  deskTree,
  eachRun,
  filterFleets,
  groupFleets,
  phoneTree,
  runTime,
  tallyFleets,
  treeRows,
} from "./fleets";
import { Icon } from "./Icon";
import { Mark } from "./Mark";
import { SecretAskCard } from "./SecretAskCard";
import { closeAgent, openTab, showAgent, useFrameBridge, useShownAgent } from "./stores";
import "./agents.css";

const selectAgents = (state: BridgeState) => state.agents;
const selectAsks = (state: BridgeState) => state.asks;
const selectBrainId = (state: BridgeState) => state.shell?.id ?? null;

const DESK = "(min-width: 900px)";
const subscribeDesk = (listener: () => void) => {
  const query = matchMedia(DESK);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
const isDesk = () => matchMedia(DESK).matches;

const storage = () => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

/** The clock, ticking once a second while something runs (a browser timer). */
function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- running agents' clocks tick once a second (a browser timer)
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

/** An element's inner width, followed as it changes (a ResizeObserver). */
function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the plate's size (a ResizeObserver), which the browser sets
  useLayoutEffect(() => {
    if (node === null) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width];
}

export default function AgentsTab({ onSend }: { readonly onSend: (text: string) => boolean }) {
  const agents = useFrameBridge(selectAgents);
  const asks = useFrameBridge(selectAsks);
  const brainId = useFrameBridge(selectBrainId);
  const everyFleet = useMemo(() => groupFleets(agents, asks), [agents, asks]);
  const tally = tallyFleets(everyFleet);
  // The tally's pills filter the tree: the picked states only; none (or all) picked shows everything.
  const [picked, setPicked] = useState<RunState[]>([]);
  const fleets = useMemo(() => filterFleets(everyFleet, new Set(picked)), [everyFleet, picked]);
  const desk = useSyncExternalStore(subscribeDesk, isDesk, () => false);
  const now = useNow(tally.working + tally.needsYou > 0);
  const shown = useShownAgent();
  const [open, setOpen] = useState<string | null>(null);
  // Parents whose many sub-agents the user unfolded.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = (id: string) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const lastShown = useRef<string | null>(null);

  // Back from an agent's thread: the list where it was, that agent in view.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the agent just left back into view once the list is drawn (DOM)
  useEffect(() => {
    if (shown !== null) {
      lastShown.current = shown;
      return;
    }
    const was = lastShown.current;
    if (was !== null) document.querySelector(`[data-v3-run="${CSS.escape(was)}"]`)?.scrollIntoView({ block: "center" });
  }, [shown, desk]);

  // A tap on an agent opens its thread; one waiting on a secret opens the secret right here first.
  const pick = (run: FleetRun) => {
    if (run.remote) return;
    if (run.ask !== null && open !== run.id) {
      setOpen(run.id);
      return;
    }
    setOpen(null);
    showAgent(run.id);
  };

  if (shown !== null) {
    const run = allRuns(everyFleet).find((candidate) => candidate.id === shown) ?? null;
    return (
      <section className="v3-agents v3-agents-thread" data-v3-agents="" data-desk={desk ? "" : undefined}>
        <AgentThread id={shown} run={run} now={now} isBrain={shown === brainId} onBack={closeAgent} />
      </section>
    );
  }

  return (
    <section className="v3-agents" data-v3-agents="" data-desk={desk ? "" : undefined}>
      <div className="v3-fleet">
        <ToggleGroup
          multiple
          className="v3-tally"
          data-v3-tally=""
          aria-label="Agents: show only these states"
          value={picked}
          onValueChange={setPicked}
        >
          <Toggle value="run" className="st-run" data-v3-count="working">
            {tally.working} working
          </Toggle>
          <Toggle value="ask" className="st-ask" data-v3-count="needs-you">
            {tally.needsYou} needs you
          </Toggle>
          <Toggle value="wait" className="st-wait" data-v3-count="queued">
            {tally.queued} queued
          </Toggle>
          <Toggle value="done" className="st-done" data-v3-count="done">
            {tally.done} done
          </Toggle>
          {tally.failed > 0 || picked.includes("fail") ? (
            <Toggle value="fail" className="st-fail" data-v3-count="failed">
              {tally.failed} failed
            </Toggle>
          ) : null}
        </ToggleGroup>
        {everyFleet.length > 0 && fleets.length === 0 ? (
          <p className="v3-tree-none" data-v3-filter-empty="">
            No agents in the picked states.
          </p>
        ) : everyFleet.length === 0 ? (
          <div className="v3-tree-empty" data-cut="" data-v3-agents-empty="">
            <Wire />
            <p>No agents yet. Ask lalala for something, or start a fleet from a factory below.</p>
          </div>
        ) : desk ? (
          <DeskTree fleets={fleets} now={now} shown={shown} open={open} onPick={pick} unfolded={unfolded} onFold={toggleFold} />
        ) : (
          <>
            <PhoneTree fleets={fleets} />
            <Groups key={picked.join()} foldDone={picked.length === 0} fleets={fleets} now={now} shown={shown} open={open} onPick={pick} unfolded={unfolded} onFold={toggleFold} />
          </>
        )}
        <Factories onSend={onSend} desk={desk} />
      </div>
    </section>
  );
}

/** The empty tree: you and lalala, nothing started yet. */
function Wire() {
  return (
    <div className="v3-wire-row" aria-hidden="true">
      <span className="v3-node v3-node-you">You</span>
      <i />
      <span className="v3-node v3-node-brain">
        <Mark size={16} />
        lalala
      </span>
    </div>
  );
}

const Dots = ({ fleet }: { readonly fleet: Fleet }) => (
  <i className="v3-dots" aria-hidden="true">
    {fleet.runs.slice(0, 6).map((run) => (
      <i key={run.id} className="v3-st" data-st={run.state} />
    ))}
  </i>
);

const box = (rect: { x: number; y: number; w: number; h: number }) => ({
  left: rect.x,
  top: rect.y,
  width: rect.w,
  height: rect.h,
});

function PhoneTree({ fleets }: { readonly fleets: ReadonlyArray<Fleet> }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const layout = phoneTree(fleets.length, width || 360);
  return (
    <div className="v3-tree" data-cut="" data-v3-tree="phone" ref={ref} style={{ height: layout.height }}>
      {width > 0 ? (
        <>
          <svg className="v3-wires" width={layout.width} height={layout.height} aria-hidden="true" data-v3-wires="">
            {layout.wires.map((d) => (
              <path key={d} d={d} />
            ))}
          </svg>
          <span className="v3-node v3-node-you" style={box(layout.you)} data-v3-node="you">
            You
          </span>
          <span className="v3-node v3-node-brain" style={box(layout.brain)} data-v3-node="lalala">
            <Mark size={16} />
            lalala
          </span>
          {layout.fleets.map((rect, index) => {
            const fleet = fleets[index];
            if (fleet === undefined || (layout.more > 0 && index === layout.fleets.length - 1)) {
              return (
                <span key="more" className="v3-node v3-node-more" style={box(rect)}>
                  +{layout.more} more
                </span>
              );
            }
            return (
              <span key={fleet.id} className="v3-node" style={box(rect)} data-v3-node="fleet" data-st={fleet.state}>
                <span className="v3-node-name">
                  <StreamerText text={fleet.name} />
                </span>
                <Dots fleet={fleet} />
              </span>
            );
          })}
        </>
      ) : null}
    </div>
  );
}

type RunsProps = {
  readonly fleets: ReadonlyArray<Fleet>;
  readonly now: number;
  readonly shown: string | null;
  readonly open: string | null;
  readonly onPick: (run: FleetRun) => void;
  readonly unfolded: ReadonlySet<string>;
  readonly onFold: (id: string) => void;
};

const fleetNote = (fleet: Fleet) => {
  const every = [...eachRun(fleet.runs)];
  const done = every.filter((run) => run.state === "done").length;
  if (done === every.length) return `${done} done`;
  const subs = every.length - fleet.runs.length;
  const agents = `${fleet.runs.length} ${fleet.runs.length === 1 ? "agent" : "agents"}`;
  return subs > 0 ? `${agents} · ${subs} sub` : agents;
};

/** A fleet's rows, as runs and fold toggles. */
function Rows({
  rows,
  now,
  shown,
  open,
  onPick,
  onFold,
  boxes,
}: Omit<RunsProps, "fleets" | "unfolded"> & {
  readonly rows: ReadonlyArray<TreeRow>;
  readonly boxes?: ReadonlyArray<{ x: number; y: number; w: number; h: number }>;
}) {
  return rows.map((row, index) => {
    const rect = boxes?.[index];
    const style = rect === undefined ? undefined : ({ position: "absolute", ...box(rect) } as const);
    if (row.kind === "more") {
      return (
        <button
          key={`more:${row.of}`}
          type="button"
          className="v3-run-more"
          data-depth={row.depth}
          style={{ ...style, ["--depth" as string]: row.depth }}
          data-v3-run-more={row.of}
          onClick={() => onFold(row.of)}
        >
          {row.hidden > 0 ? `+${row.hidden} more sub-agents` : "Show fewer"}
        </button>
      );
    }
    return (
      <Run
        key={row.run.id}
        run={row.run}
        depth={row.depth}
        now={now}
        shown={shown === row.run.id}
        open={rect === undefined && open === row.run.id}
        onPick={onPick}
        style={style}
      />
    );
  });
}

/** The phone's fleets: each a group that folds; done fleets start folded unless a filter is on. */
function Groups({ fleets, now, shown, open, onPick, unfolded, onFold, foldDone }: RunsProps & { readonly foldDone: boolean }) {
  // Done fleets start folded, unless the pills picked what to see.
  const [folded, setFolded] = useState<ReadonlySet<string>>(
    () => new Set(foldDone ? fleets.filter((fleet) => fleet.state === "done").map((fleet) => fleet.id) : []),
  );
  return (
    <div className="v3-groups">
      {fleets.map((fleet) => {
        const isFolded = folded.has(fleet.id) && ![...eachRun(fleet.runs)].some((run) => run.id === shown);
        return (
          <section key={fleet.id} className="v3-grp" data-v3-fleet="" data-folded={isFolded ? "" : undefined}>
            <button
              type="button"
              className="v3-grp-head"
              aria-expanded={!isFolded}
              onClick={() =>
                setFolded((current) => {
                  const next = new Set(current);
                  if (next.has(fleet.id)) next.delete(fleet.id);
                  else next.add(fleet.id);
                  return next;
                })
              }
            >
              <Icon name={isFolded ? "chevron-right" : "chevron-down"} />
              <b>
                <StreamerText text={fleet.name} />
              </b>
              <small>{fleetNote(fleet)}</small>
            </button>
            {isFolded ? null : (
              <Rows rows={treeRows(fleet.runs, unfolded, shown)} now={now} shown={shown} open={open} onPick={onPick} onFold={onFold} />
            )}
          </section>
        );
      })}
    </div>
  );
}

/** "claude-opus-5-5" → "opus-5-5": the family is what tells agents apart at a glance. */
const shortModel = (model: string) => model.replace(/^claude-/, "");

function Run({
  run,
  depth = 0,
  now,
  shown,
  open,
  onPick,
  style,
}: {
  readonly run: FleetRun;
  readonly depth?: number;
  readonly now: number;
  readonly shown: boolean;
  readonly open: boolean;
  readonly onPick: (run: FleetRun) => void;
  readonly style?: CSSProperties;
}) {
  return (
    <>
      <button
        type="button"
        className="v3-run"
        data-st={run.state}
        data-v3-run={run.id}
        data-depth={depth > 0 ? depth : undefined}
        data-remote={run.remote ? "" : undefined}
        data-shown={shown ? "" : undefined}
        data-open={open ? "" : undefined}
        data-context={run.context ? "" : undefined}
        style={depth > 0 ? { ...style, ["--depth" as string]: depth } : style}
        title={run.remote ? "Runs on a linked machine" : "Open its thread"}
        aria-disabled={run.remote ? true : undefined}
        onClick={() => onPick(run)}
      >
        <i className="v3-st" data-st={run.state} />
        <p>
          <StreamerText text={run.title} />
          <small>
            {run.model ? <span className="v3-run-model">{shortModel(run.model)}</span> : null}
            {run.step ?? (run.state === "done" ? "done" : run.state === "wait" ? "waits" : "working")}
          </small>
        </p>
        <time>{runTime(run, now)}</time>
      </button>
      {open && run.ask !== null ? (
        <div className="v3-run-ask" data-v3-run-ask="">
          <SecretAskCard ask={run.ask} />
        </div>
      ) : null}
    </>
  );
}

/** The desktop's tree: three columns in a cut-corner plate, the agents as cards on the right. */
function DeskTree({ fleets, now, shown, open, onPick, unfolded, onFold }: RunsProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const rows = useMemo(() => fleets.map((fleet) => treeRows(fleet.runs, unfolded, shown)), [fleets, unfolded, shown]);
  const layout = deskTree(
    rows.map((runs) => ({ runs })),
    width || 1200,
  );
  const asking = allRuns(fleets).find((run) => run.id === open && run.ask !== null);
  return (
    <div className="v3-tree v3-tree-desk" data-cut="" data-v3-tree="desk" ref={ref}>
      {width > 0 ? (
        <div className="v3-tree-in" style={{ width: layout.width, height: layout.height }}>
          <svg className="v3-wires" width={layout.width} height={layout.height} aria-hidden="true" data-v3-wires="">
            {layout.wires.map((d) => (
              <path key={d} d={d} />
            ))}
          </svg>
          <span className="v3-node v3-node-you" style={box(layout.you)} data-v3-node="you">
            You
          </span>
          <span className="v3-node v3-node-brain" style={box(layout.brain)} data-v3-node="lalala">
            <Mark size={16} />
            lalala
            <small>one chat</small>
          </span>
          {fleets.map((fleet, index) => (
            <span key={fleet.id} className="v3-node" style={box(layout.fleets[index]!)} data-v3-node="fleet" data-st={fleet.state}>
              <span className="v3-node-name">
                <StreamerText text={fleet.name} />
              </span>
              <Dots fleet={fleet} />
              <small>{fleetNote(fleet)}</small>
            </span>
          ))}
          {rows.map((fleetRows, index) => (
            <Rows
              key={fleets[index]!.id}
              rows={fleetRows}
              boxes={layout.runs[index]}
              now={now}
              shown={shown}
              open={open}
              onPick={onPick}
              onFold={onFold}
            />
          ))}
        </div>
      ) : null}
      {asking?.ask ? (
        <div className="v3-tree-ask" data-v3-run-ask="">
          <SecretAskCard ask={asking.ask} />
        </div>
      ) : null}
    </div>
  );
}

// ── factories ──

function useFactories() {
  const [list, setList] = useState<ReadonlyArray<Factory>>(() => readFactories(storage()));
  const save = (next: ReadonlyArray<Factory>) => {
    writeFactories(storage(), next);
    setList(next);
  };
  return [list, save] as const;
}

function Factories({ onSend, desk }: { readonly onSend: (text: string) => boolean; readonly desk: boolean }) {
  const [list, save] = useFactories();
  const [editing, setEditing] = useState<Factory | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const start = (factory: Factory) => {
    if (onSend(factoryBrief(factory))) {
      setProblem(null);
      openTab("chat");
    } else setProblem("Couldn't send it: lalala isn't ready yet");
  };
  return (
    <div className="v3-factories" data-v3-factories="">
      <div className="v3-sec">
        Factories · {desk ? "one click, or just ask lalala, starts a fleet" : "one tap starts a fleet"}
      </div>
      <div className="v3-fact" role="list">
        {list.map((factory) => (
          <button
            key={factory.id}
            type="button"
            role="listitem"
            className="v3-fact-b"
            data-cut=""
            data-v3-factory={factory.id}
            title={factory.brief}
            onClick={() => start(factory)}
            onContextMenu={(event) => {
              event.preventDefault();
              setEditing(factory);
            }}
          >
            <Icon name="factory" />
            <span>{factory.name}</span>
          </button>
        ))}
        <button
          type="button"
          className="v3-fact-b v3-fact-new"
          data-cut=""
          data-v3-factory-new=""
          aria-label="New factory"
          title="New factory"
          onClick={() => setEditing("new")}
        >
          <Icon name="plus" />
        </button>
      </div>
      {problem !== null ? <p className="v3-problem">{problem}</p> : null}
      {editing !== null ? (
        <FactoryDialog
          list={list}
          editing={editing}
          onEdit={setEditing}
          onSave={(next) => save(next)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

const BLANK: Omit<Factory, "id"> = { name: "", brief: "", model: "", count: 2, checker: "" };

/** Add, change or remove a factory: the form, and the saved ones to pick from. */
function FactoryDialog({
  list,
  editing,
  onEdit,
  onSave,
  onClose,
}: {
  readonly list: ReadonlyArray<Factory>;
  readonly editing: Factory | "new";
  readonly onEdit: (factory: Factory | "new") => void;
  readonly onSave: (list: ReadonlyArray<Factory>) => void;
  readonly onClose: () => void;
}) {
  const current = editing === "new" ? null : editing;
  const [draft, setDraft] = useState<Omit<Factory, "id">>(current ?? BLANK);
  const [confirm, setConfirm] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a different factory picked: the form shows it, the name field takes focus (DOM)
  useEffect(() => {
    setDraft(current ?? BLANK);
    setConfirm(false);
    nameRef.current?.focus({ preventScroll: true });
  }, [current]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes it (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ok = draft.name.trim() !== "" && draft.brief.trim() !== "";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ok) return;
    const id = current?.id ?? factoryId(draft.name, list.map((item) => item.id));
    const count = Math.min(12, Math.max(1, Math.round(Number(draft.count) || 1)));
    onSave(saveFactory(list, { id, ...draft, name: draft.name.trim(), brief: draft.brief.trim(), count }));
    onClose();
  };
  const field = <K extends keyof typeof draft>(key: K) => ({
    value: String(draft[key]),
    onChange: (event: { target: { value: string } }) =>
      setDraft((before) => ({ ...before, [key]: key === "count" ? Number(event.target.value) : event.target.value })),
  });

  return (
    <div className="v3-dialog-scrim" data-v3-factory-dialog="" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <form className="v3-dialog" data-cut="" role="dialog" aria-label={current ? "Change factory" : "New factory"} onSubmit={submit}>
        <header>
          <Icon name="factory" />
          <b>{current ? "Change factory" : "New factory"}</b>
          <button type="button" className="v3-dialog-x" aria-label="Close" title="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </header>
        <label>
          <span>Name</span>
          <input ref={nameRef} required maxLength={40} placeholder="Design review" data-v3-factory-field="name" {...field("name")} />
        </label>
        <label>
          <span>Brief</span>
          <textarea
            required
            rows={3}
            maxLength={600}
            placeholder="What the fleet does, as you would ask lalala"
            data-v3-factory-field="brief"
            {...field("brief")}
          />
        </label>
        <div className="v3-dialog-row">
          <label>
            <span>Model</span>
            <input maxLength={60} placeholder="Same as new threads" data-v3-factory-field="model" {...field("model")} />
          </label>
          <label className="v3-dialog-count">
            <span>Agents</span>
            <input type="number" min={1} max={12} inputMode="numeric" data-v3-factory-field="count" {...field("count")} />
          </label>
        </div>
        <label>
          <span>Who checks</span>
          <input maxLength={120} placeholder="One reviewer" data-v3-factory-field="checker" {...field("checker")} />
        </label>
        <div className="v3-dialog-actions">
          {current ? (
            <button
              type="button"
              className="v3-dialog-del"
              data-cut=""
              data-v3-factory-delete=""
              data-hot={confirm ? "" : undefined}
              aria-label={confirm ? "Tap again to delete" : "Delete factory"}
              title={confirm ? "Tap again to delete" : "Delete factory"}
              onClick={() => {
                if (!confirm) return setConfirm(true);
                onSave(removeFactory(list, current.id));
                onClose();
              }}
            >
              <Icon name="trash-2" />
            </button>
          ) : null}
          <button
            type="submit"
            className="v3-dialog-save"
            data-cut=""
            disabled={!ok}
            data-v3-factory-save=""
            aria-label="Save factory"
            title="Save factory"
          >
            <Icon name="check" />
          </button>
        </div>
        {list.length > 0 ? (
          <div className="v3-dialog-list">
            <small>Your factories</small>
            <ul>
              {list.map((factory) => (
                <li key={factory.id}>
                  <button
                    type="button"
                    data-on={current?.id === factory.id ? "" : undefined}
                    data-v3-factory-edit={factory.id}
                    onClick={() => onEdit(factory)}
                  >
                    <Icon name="pencil" />
                    <span>{factory.name}</span>
                    <small>×{factory.count}</small>
                  </button>
                </li>
              ))}
              {current ? (
                <li>
                  <button type="button" onClick={() => onEdit("new")} aria-label="New factory" title="New factory">
                    <Icon name="plus" />
                  </button>
                </li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </form>
    </div>
  );
}
