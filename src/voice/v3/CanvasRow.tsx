// The Canvas tab's top row: the canvases as tabs (the open one cyan), "+" for what the old switcher
// did (new, rename, a template, the starter, tidy, settle, delete) and Follow when Labs has it on.
// Comes with the canvas; it drives the canvas's own store (extras/canvasStore) as the switcher did.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { BridgeState } from "../../t3/bridge";
import { isFollowing, isFollowLabEnabled, setFollowing, subscribeFollow } from "../follow";
import { settleBrainThread } from "../settleThread";
import { StreamerText } from "../streamerMode";
import { CARD_TEMPLATES } from "../templates/registry";
import { voiceLog } from "../voiceLog";
import { Icon } from "./Icon";
import { useFrameBridge } from "./stores";

const subscribe = (listener: () => void) => {
  document.addEventListener("lalala:canvases", listener);
  return () => document.removeEventListener("lalala:canvases", listener);
};
const snapshot = () => globalThis.__lalalaCanvases?.snapshot() ?? null;
const selectConnected = (state: BridgeState) => state.connected;

type Panel = "menu" | "rename" | "templates" | "delete";

export function CanvasRow() {
  const canvases = useSyncExternalStore(subscribe, snapshot, () => null);
  const following = useSyncExternalStore(subscribeFollow, isFollowing, () => false);
  const followLab = useSyncExternalStore(subscribeFollow, isFollowLabEnabled, () => false);
  const connected = useFrameBridge(selectConnected);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [settling, setSettling] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const api = globalThis.__lalalaCanvases;
  const current = canvases?.list.find((canvas) => canvas.id === canvases.active);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the open list closes on a press outside it or Escape (document listeners)
  useEffect(() => {
    if (panel === null) return;
    const onDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setPanel(null);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setPanel(null);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [panel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the open canvas's tab in view in a row wider than the phone (DOM)
  useEffect(() => {
    wrapRef.current?.querySelector("[data-v3-canvas-tab][data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [canvases?.active]);

  if (canvases === null || api === undefined) {
    return (
      <div className="v3-cvrow" data-v3-canvas-row="" aria-busy="true">
        <span className="v3-cvtab" data-on="">
          <Icon name="layers" />
          <span>…</span>
        </span>
      </div>
    );
  }

  const close = () => setPanel(null);
  return (
    <div className="v3-cvrow" data-v3-canvas-row="" ref={wrapRef}>
      <div className="v3-cvtabs" role="tablist" aria-label="Canvases">
        {canvases.list.map((canvas) => {
          const on = canvas.id === canvases.active;
          return (
            <button
              key={canvas.id}
              type="button"
              role="tab"
              aria-selected={on}
              className="v3-cvtab"
              data-v3-canvas-tab={canvas.id}
              data-on={on ? "" : undefined}
              onClick={() => {
                if (on) setPanel((open) => (open === null ? "menu" : null));
                else api.select(canvas.id);
              }}
            >
              {on ? <Icon name="layers" /> : null}
              <span>
                <StreamerText text={canvas.name} />
              </span>
            </button>
          );
        })}
        <button
          type="button"
          className="v3-cvtab v3-cvplus"
          data-v3-canvas-more=""
          aria-label="Canvases: new, rename, templates, tidy, delete"
          title="Canvas actions"
          aria-expanded={panel !== null}
          onClick={() => setPanel((open) => (open === null ? "menu" : null))}
        >
          <Icon name="plus" />
        </button>
      </div>
      {followLab ? (
        <button
          type="button"
          className="v3-cvfollow"
          data-v3-follow=""
          data-on={following ? "" : undefined}
          aria-pressed={following}
          aria-label="Follow canvas"
          title={following ? "Follow canvas (on)" : "Follow canvas (off)"}
          onClick={() => {
            setFollowing(!following);
            voiceLog("user", "follow.toggle", { on: !following });
          }}
        >
          <Icon name="crosshair" />
        </button>
      ) : null}

      {panel !== null ? (
        <div className="v3-cvpanel" data-cut="" data-v3-canvas-panel={panel}>
          {panel === "menu" ? (
            <>
              <button
                type="button"
                data-v3-canvas-action="new"
                aria-label="New canvas"
                title="New canvas"
                onClick={() => {
                  api.create();
                  setPanel("rename");
                }}
              >
                <Icon name="plus" />
              </button>
              {current ? (
                <>
                  <button
                    type="button"
                    data-v3-canvas-action="rename"
                    aria-label="Rename canvas"
                    title="Rename canvas"
                    onClick={() => setPanel("rename")}
                  >
                    <Icon name="pencil" />
                  </button>
                  <button
                    type="button"
                    data-v3-canvas-action="template"
                    aria-label="Add a template card"
                    title="Add a template card"
                    onClick={() => setPanel("templates")}
                  >
                    <Icon name="file-text" />
                  </button>
                  <button
                    type="button"
                    data-v3-canvas-action="starter"
                    aria-label="Starter"
                    title="Starter"
                    onClick={() => {
                      api.openStarter?.();
                      close();
                    }}
                  >
                    <Icon name="sparkles" />
                  </button>
                  <button
                    type="button"
                    data-v3-canvas-action="tidy"
                    aria-label="Tidy"
                    title="Tidy"
                    onClick={() => {
                      api.tidy();
                      close();
                    }}
                  >
                    <Icon name="layout-grid" />
                  </button>
                  <button
                    type="button"
                    data-v3-canvas-action="settle"
                    aria-label="Settle: archive finished threads"
                    title="Settle: archive finished threads"
                    disabled={!connected || settling}
                    onClick={() => {
                      setSettling(true);
                      close();
                      void settleBrainThread("user").finally(() => setSettling(false));
                    }}
                  >
                    <Icon name="archive" />
                  </button>
                  <button
                    type="button"
                    data-v3-canvas-action="delete"
                    data-danger=""
                    aria-label="Delete canvas"
                    title="Delete canvas"
                    onClick={() => setPanel("delete")}
                  >
                    <Icon name="trash-2" />
                  </button>
                </>
              ) : null}
            </>
          ) : null}
          {panel === "rename" && current ? (
            <form
              className="v3-cvrename"
              onSubmit={(event) => {
                event.preventDefault();
                const input = event.currentTarget.elements.namedItem("name") as HTMLInputElement;
                api.rename(current.id, input.value);
                close();
              }}
            >
              <input
                name="name"
                aria-label="Canvas name"
                autoFocus
                defaultValue={current.name}
                maxLength={40}
                data-v3-canvas-name=""
                onFocus={(event) => event.currentTarget.select()}
              />
              <button type="submit" aria-label="Save name" title="Save name">
                <Icon name="check" />
              </button>
            </form>
          ) : null}
          {panel === "templates" ? (
            <>
              {CARD_TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  data-v3-canvas-template={template.id}
                  onClick={() => {
                    api.spawnTemplate?.(template.id);
                    close();
                  }}
                >
                  <Icon name="plus" />
                  <span>{template.name}</span>
                  <small>{template.description}</small>
                </button>
              ))}
              <button type="button" className="v3-cvback" onClick={() => setPanel("menu")} aria-label="Back" title="Back">
                <Icon name="arrow-left" />
              </button>
            </>
          ) : null}
          {panel === "delete" && current ? (
            <>
              <p className="v3-cvconfirm">
                Delete the canvas “<StreamerText text={current.name} />” and its layout? Its cards stay in the code.
              </p>
              <div className="v3-cvconfirm-row">
                <button type="button" onClick={() => setPanel("menu")} aria-label="Cancel" title="Cancel">
                  <Icon name="x" />
                </button>
                <button
                  type="button"
                  data-danger=""
                  data-v3-canvas-action="delete-confirm"
                  aria-label="Delete"
                  title="Delete"
                  data-agent-confirm={`Deletes the canvas “${current.name}” and its layout; its cards stay in the code`}
                  onClick={() => {
                    api.remove(current.id);
                    close();
                  }}
                >
                  <Icon name="trash-2" />
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
