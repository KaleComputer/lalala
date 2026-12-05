// The Canvas tab: today's canvas, unchanged, loaded on the tab's first open and gone (its card
// layers freed) when the tab is left. Its styles and the T3 look's tokens come with it.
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
import { CanvasSwitcher } from "../CanvasSwitcher";
import { takePendingFocus } from "./stores";

const LOADED_EVENT = "lalala:canvas-loaded";
const WAIT_EVERY_MS = 100;

export default function CanvasTab() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the canvas's store (set by the extras module, outside React), then applies brain card tags and shows any card the chat asked for
  useEffect(() => {
    let timer = 0;
    const syncCards = () => {
      const { shell, rows } = bridgeState();
      if (shell !== null) applyCardTags(shell.id, rows, brainFileReader());
    };
    const focus = () => {
      const id = takePendingFocus();
      if (id !== null) globalThis.__lalalaCanvases?.focus?.(id, false);
    };
    const wait = () => {
      if (globalThis.__lalalaCanvases === undefined) {
        timer = window.setTimeout(wait, WAIT_EVERY_MS);
        return;
      }
      window.dispatchEvent(new Event(LOADED_EVENT));
      syncCards();
      focus();
    };
    wait();
    const stopBridge = subscribeBridge(syncCards);
    window.addEventListener("lalala:v3-focus", focus);
    return () => {
      window.clearTimeout(timer);
      stopBridge();
      window.removeEventListener("lalala:v3-focus", focus);
    };
  }, []);
  return (
    <div className="v3-canvas" data-lalala-canvas-stage="">
      <CanvasPage />
      <div className="v3-canvas-top" data-sidebar-control="">
        <CanvasSwitcher />
      </div>
      <ConfirmDialogHost />
    </div>
  );
}
