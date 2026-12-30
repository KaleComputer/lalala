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
import { focusAimedElsewhere, keepPendingFocus, takePendingFocus, useCanvasPanelHost, useCanvasTabHost } from "./stores";

declare global {
  // As hmrReconnect.ts and callGuard.ts declare them; both are the app's alone, never lalala.talk's.
  var __lalalaCatchUp: (() => Promise<void>) | undefined;
  var __lalalaCardsUrl: string | undefined;
}

const LOADED_EVENT = "lalala:canvas-loaded";
/** The canvas's map (extras/CanvasMap) draws into a `[data-lalala-map]` slot; this wakes it. */
const MAP_EVENT = "lalala:bar";
const WAIT_EVERY_MS = 100;
/**
 * How long a card the chat asked for may take to be declared: its code loads with the canvas, and a
 * first open of a big canvas in development took longer than 10 s (16 Dec: the focus did nothing).
 */
const FOCUS_FOR_MS = 30_000;
/** A card still not declared this long after the cards are here is one this page doesn't know. */
const UNKNOWN_AFTER_MS = 600;

export default function CanvasTab() {
  const tabHost = useCanvasTabHost();
  const panelHost = useCanvasPanelHost();
  const bar = tabHost?.closest<HTMLElement>("[data-v3-top]") ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the canvas's store (set by the extras module, outside React), then applies brain card tags, wakes its map and shows any card the chat asked for
  useEffect(() => {
    let timer = 0;
    let focusTimer = 0;
    /** The focus being tried, until it lands or gives up. */
    let trying: ReturnType<typeof takePendingFocus> = null;
    const syncCards = () => {
      const { shell, rows } = bridgeState();
      if (shell !== null) applyCardTags(shell.id, rows, brainFileReader());
    };
    const focus = () => {
      const next = takePendingFocus();
      if (next === null) return;
      trying = next;
      window.clearTimeout(focusTimer);
      const until = Date.now() + FOCUS_FOR_MS;
      /** When the canvas and its cards were first here without this card. */
      let missingSince: number | null = null;
      let asked = false;
      // The card may not be declared yet on a first open (its code loads with the canvas): try
      // again until it is; canvasStore then waits for its box itself.
      const tryFocus = () => {
        const canvases = globalThis.__lalalaCanvases;
        const where = canvases?.where?.(next.id) ?? null;
        if (where !== null && canvases?.focus?.(next.id, false, next.go)) {
          trying = null;
          // A brain focus on another canvas's card only aimed that canvas: the tab gives way.
          if (!next.go && !where.open) focusAimedElsewhere(next.back);
          return;
        }
        // The canvas and its cards are here, but not this one: the page may have missed it (hmrReconnect.ts).
        if (where === null && canvases !== undefined && globalThis.__lalalaCardsUrl !== undefined) {
          missingSince ??= Date.now();
          if (!asked && Date.now() - missingSince >= UNKNOWN_AFTER_MS) {
            asked = true;
            void globalThis.__lalalaCatchUp?.();
          }
        }
        if (Date.now() < until) focusTimer = window.setTimeout(tryFocus, WAIT_EVERY_MS * 2);
        else trying = null;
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
      // Unmounted before the card was there (development mounts twice; 16 Dec a first open from the
      // chat lost its focus that way): the next mount tries it again.
      if (trying !== null) keepPendingFocus(trying);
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
