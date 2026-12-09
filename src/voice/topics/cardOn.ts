/** canvasStore's template instances on every canvas (`lalala:canvas-templates`), read without loading the canvas. */
const TEMPLATES_KEY = "lalala:canvas-templates";

/** Whether a Topics card is on some canvas: the brain's topic rules, its line and the keeping go out only then. */
export function topicsCardOn(): boolean {
  try {
    const all = JSON.parse(localStorage.getItem(TEMPLATES_KEY) ?? "null") as Record<string, { template?: unknown } | null> | null;
    return Object.values(all ?? {}).some((instance) => instance?.template === "topics");
  } catch {
    return false;
  }
}
