// The Canvas tab: today's canvas, unchanged, loaded on the tab's first open and gone (its card
// layers freed) when the tab is left; the camera and the open canvas stay in its store meanwhile.
// Its Canvases button and list (the old switcher, CanvasSwitcher) go in the top bar beside Settings,
// its map in the corner. Its styles and the T3 look's
// tokens come with it.
// The brain's bridge before any control mounts, so it registers every one.
import "../uiBridge";
import "@fontsource-variable/inter";
import "../../index.css";
import "./canvas.css";
import { useEffect } from "react";

import { ConfirmDialogHost } from "../../components/ConfirmDialogHost";
import { bridgeState, subscribeBridge } from "../../t3/bridge";
import { brainFileReader } from "../adapters";
import { applyCardTags } from "../brainCards";
import { CanvasPage } from "../CanvasPage";
import { CanvasTabs } from "../CanvasSwitcher";
import { takePendingFocus, useCanvasPanelHost, useCanvasTabHost } from "./stores";

const LOADED_EVENT = "lalala:canvas-loaded";
/** The canvas's map (extras/CanvasMap) draws into a `[data-lalala-map]` slot; this wakes it. */
const MAP_EVENT = "lalala:bar";
const WAIT_EVERY_MS = 100;
/** How long a card the chat asked for may take to mount (its code loads with the canvas). */
const FOCUS_FOR_MS = 10_000;

export default function CanvasTab() {
  const tabHost = useCanvasTabHost();
  const panelHost = useCanvasPanelHost();
  const bar = tabHost?.closest<HTMLElement>("[data-v3-top]") ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the canvas's store (set by the extras module, outside React), then applies brain card tags, wakes its map and shows any card the chat asked for
  useEffect(() => {
    let timer = 0;
    let focusTimer = 0;
    const syncCards = () => {
      const { shell, rows } = bridgeState();
      if (shell !== null) applyCardTags(shell.id, rows, brainFileReader());
    };
    const focus = () => {
      const id = takePendingFocus();
      if (id === null) return;
      window.clearTimeout(focusTimer);
      const until = Date.now() + FOCUS_FOR_MS;
      // The card may not be mounted yet on a first open: try again until it is.
      const tryFocus = () => {
        if (globalThis.__lalalaCanvases?.focus?.(id, false)) return;
        if (Date.now() < until) focusTimer = window.setTimeout(tryFocus, WAIT_EVERY_MS * 2);
      };
      tryFocus();
    };
    const wait = () => {
      if (globalThis.__lalalaCanvases === undefined) {
        timer = window.setTimeout(wait, WAIT_EVERY_MS);
        return;
      }
      window.dispatchEvent(new Event(LOADED_EVENT));
      syncCards();
      document.dispatchEvent(new Event(MAP_EVENT));
      focus();
    };
    wait();
    const stopBridge = subscribeBridge(syncCards);
    window.addEventListener("lalala:v3-focus", focus);
    return () => {
      window.clearTimeout(timer);
      stopBridge();
      window.clearTimeout(focusTimer);
      window.removeEventListener("lalala:v3-focus", focus);
    };
  }, []);
  return (
    <div className="v3-canvas" data-lalala-canvas-stage="">
      <CanvasPage />
      <div className="v3-map" data-lalala-map="" data-v3-canvas-map="" />
      {tabHost !== null && panelHost !== null && bar !== null ? (
        <CanvasTabs tabHost={tabHost} panelHost={panelHost} bar={bar} />
      ) : null}
      <ConfirmDialogHost />
    </div>
  );
}
