/**
 * Factories: saved recipes that start a fleet with one tap (a brief, the model, how many agents and
 * who checks their work). Tapping one sends its brief to lalala as the user's own message, so a
 * factory is nothing but words the brain already understands; asking lalala works the same.
 * Kept per device in localStorage. Pure (storage passed in), so Node's tests load it as it is.
 */

export type Factory = {
  readonly id: string;
  readonly name: string;
  /** What the fleet does. */
  readonly brief: string;
  /** The agents' model by name ("" : whatever lalala picks for new threads). */
  readonly model: string;
  /** How many agents the fleet starts with. */
  readonly count: number;
  /** Who checks the work ("" : nobody but lalala). */
  readonly checker: string;
};

export const FACTORIES_KEY = "lalala:v3:factories";
export const MAX_FACTORIES = 24;
const MAX_COUNT = 12;

export const DEFAULT_FACTORIES: ReadonlyArray<Factory> = [
  {
    id: "build-check",
    name: "Build + check",
    brief: "Ask me what to build, then build it end to end with acceptance checks written first.",
    model: "",
    count: 2,
    checker: "one reviewer who checks only the acceptance checks",
  },
  {
    id: "pr-review-3",
    name: "PR review ×3",
    brief: "Ask me which pull request, then review it for correctness, tests and simplicity, each reviewer on their own.",
    model: "",
    count: 3,
    checker: "lalala merges the three reviews into one list",
  },
  {
    id: "research-scout",
    name: "Research scout",
    brief: "Ask me the question, then find the best sources, compare them and write one short summary.",
    model: "",
    count: 3,
    checker: "a summary agent who checks every claim against its source",
  },
];

type Store = Pick<Storage, "getItem" | "setItem">;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** A factory as saved, or null when it isn't one (an old or hand-edited entry). */
export function cleanFactory(raw: unknown): Factory | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const name = text(value.name, 40);
  const brief = text(value.brief, 600);
  if (name === "" || brief === "") return null;
  const count = Math.round(Number(value.count));
  return {
    id: text(value.id, 60) || factoryId(name),
    name,
    brief,
    model: text(value.model, 60),
    count: Number.isFinite(count) ? Math.min(MAX_COUNT, Math.max(1, count)) : 1,
    checker: text(value.checker, 120),
  };
}

/** The saved factories; the three defaults until the user changes any. */
export function readFactories(storage: Store | null): Factory[] {
  try {
    const raw = storage?.getItem(FACTORIES_KEY);
    if (raw == null) return [...DEFAULT_FACTORIES];
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [...DEFAULT_FACTORIES];
    const seen = new Set<string>();
    return list
      .map(cleanFactory)
      .filter((factory): factory is Factory => factory !== null && !seen.has(factory.id) && (seen.add(factory.id), true))
      .slice(0, MAX_FACTORIES);
  } catch {
    return [...DEFAULT_FACTORIES];
  }
}

export function writeFactories(storage: Store | null, list: ReadonlyArray<Factory>): void {
  try {
    storage?.setItem(FACTORIES_KEY, JSON.stringify(list.slice(0, MAX_FACTORIES)));
  } catch {
    // No storage: the list lasts as long as this tab.
  }
}

/** A short, stable id from a name ("PR review ×3" → "pr-review-3"), unique within `taken`. */
export function factoryId(name: string, taken: ReadonlyArray<string> = []): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "factory";
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** The list with `factory` added, or replacing the one with its id. */
export function saveFactory(list: ReadonlyArray<Factory>, factory: Factory): Factory[] {
  const at = list.findIndex((item) => item.id === factory.id);
  if (at < 0) return [...list, factory].slice(0, MAX_FACTORIES);
  return list.map((item, index) => (index === at ? factory : item));
}

export const removeFactory = (list: ReadonlyArray<Factory>, id: string): Factory[] =>
  list.filter((item) => item.id !== id);

/**
 * The words a factory sends to lalala: the recipe as one plain request. The fleet's threads are
 * named "<job> · <part>" so the Agents tab draws them as one fleet.
 */
export function factoryBrief(factory: Factory): string {
  const agents = `${factory.count} ${factory.count === 1 ? "agent" : "agents"}`;
  const parts = [
    `Start a fleet from my “${factory.name}” factory: ${factory.brief.replace(/\s*\.?$/, ".")}`,
    `${agents}${factory.model !== "" ? ` on ${factory.model}` : ""}.`,
    factory.checker !== "" ? `Checked by ${factory.checker.replace(/\.$/, "")}.` : null,
    "Name each agent's thread “<job> · <part>” so they show as one fleet.",
  ];
  return parts.filter(Boolean).join(" ");
}
