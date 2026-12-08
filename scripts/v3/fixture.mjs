// A brain thread for the v3 checks, injected into the page's bridge state (src/t3/bridge.ts) while
// the real event stream is blocked: many turns, a picture and a file, a card and an agent, an
// outside result, a secret ask and a reply still streaming. Nothing here reaches a T3 Code.

const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#c9c2b3"/><rect x="40" y="40" width="320" height="220" fill="#f3efe6"/><rect x="170" y="120" width="60" height="16" fill="#e8553e"/></svg>`,
)}`;

/** Page-side source: seeds `turns` back-and-forth turns ending `minutesAgo` before now. */
export function seedSource({ turns = 120 } = {}) {
  return `(async () => {
    const config = await fetch("/__lalala/config").then((r) => r.json());
    const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const rows = [];
    const start = now - ${turns} * 2 * 60_000 - 30 * 60_000;
    for (let i = 0; i < ${turns}; i += 1) {
      const at = start + i * 2 * 60_000;
      rows.push({ visibility: "local", item: { id: "u" + i, type: "user_message", text: "Question number " + i + " about the speech bench?", streaming: false, parentItemId: null, messageId: "m-u" + i, startedAt: iso(at), updatedAt: iso(at), runId: "r" + i, attachments: [] } });
      rows.push({ visibility: "local", item: { id: "a" + i, type: "assistant_message", text: "[new topic] Answer " + i + ": the small model wins on speed and accuracy. [about: bench-" + i + "]", streaming: false, parentItemId: null, startedAt: iso(at + 20_000), updatedAt: iso(at + 25_000), runId: "r" + i } });
    }
    const tail = now - 25 * 60_000;
    rows.push({ visibility: "local", item: { id: "upic", type: "user_message", text: "Can we make the pricing page look like this?", streaming: false, parentItemId: null, messageId: "m-upic", startedAt: iso(tail), updatedAt: iso(tail), runId: "rp", attachments: [
      { id: "pic1", type: "image", name: "sketch.png", mimeType: "image/png", sizeBytes: 1200, url: ${JSON.stringify(PICTURE)} },
      { id: "doc1", type: "file", name: "notes.pdf", mimeType: "application/pdf", sizeBytes: 3000, url: "data:application/pdf;base64," },
    ] } });
    rows.push({ visibility: "local", item: { id: "acard", type: "assistant_message", text: "Two things finished. The speech bench is done. [card id=\\"speech-bench\\" title=\\"Speech bench results\\"]", streaming: false, parentItemId: null, startedAt: iso(tail + 30_000), updatedAt: iso(tail + 40_000), runId: "rp" } });
    rows.push({ visibility: "local", item: { id: "nres", type: "notification", text: "", streaming: false, parentItemId: null, startedAt: iso(now - 12 * 60_000), updatedAt: iso(now - 12 * 60_000), runId: "rn", trigger: { kind: "delegated", threadId: "t-x", outcome: "completed", lead: "Landing page fix is merged" } } });
    rows.push({ visibility: "local", item: { id: "astream", type: "assistant_message", text: "Yes. A builder and a reviewer are on it. You get the first version right here [new to", streaming: true, parentItemId: null, startedAt: iso(now - 60_000), updatedAt: iso(now - 1_000), runId: "rs" } });
    applyBridgeEvent({
      type: "hello",
      connected: true,
      error: null,
      workspaceRoot: config.workspaceRoot,
      shell: { id: "brain-test", projectId: "standalone-project", title: "brain", createdAt: iso(start), runtimeMode: "full-access", interactionMode: "default", active: false },
      rows,
      context: null,
      asks: [{ threadId: "t-ask", turnItemId: "ask1", thread: "PR review", label: "A GitHub token", reason: "To read the private repo", placeholder: null, file: false }],
      agents: [{ id: "agent1", title: "Pricing page", status: "running", step: "editing the layout", startedAt: iso(now - 50_000), completedAt: null, updatedAt: iso(now), link: null, card: null }],
      inbox: { items: [], digestAt: null },
    });
    return rows.length;
  })()`;
}

/**
 * Page-side source, before the page loads: the tab's harness as if paired (this lalala has no T3;
 * the fixture is the brain thread), so the call button starts a call and its config is this
 * lalala's. A check adds its own stand-ins in globalThis.__testHarness (an upload, say).
 */
export function pairedHarnessSource() {
  return `(() => {
    let adapters;
    Object.defineProperty(globalThis, "__lalalaAdapters", {
      configurable: true,
      get: () => adapters,
      set(next) {
        adapters = next;
        if (!next?.harness) return;
        Object.assign(next.harness, {
          paired: () => true,
          config: () => fetch("/__lalala/config").then((r) => r.json()),
          ...(globalThis.__testHarness ?? {}),
        });
      },
    });
  })();`;
}

/** Before the page loads: a call this device had, when the user was last here, and the paired harness. */
export function beforeLoadSource() {
  return `(() => {
    try {
      const now = Date.now();
      localStorage.setItem("lalala:v3:calls", JSON.stringify([{ id: "c1", startedAt: now - 22 * 60_000, endedAt: now - 18 * 60_000 }]));
      localStorage.setItem("lalala:v3:seen", JSON.stringify(now - 15 * 60_000));
    } catch {}
    ${pairedHarnessSource()}
  })();`;
}

/**
 * Page-side source: the brain's agents as three fleets (one working with one queued, three reviewers
 * of which one waits on a secret, three done) plus the secret that reviewer asks for.
 */
export function fleetSource() {
  return `(async () => {
    const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const run = (id, title, status, step, startedAgo, doneAgo = null) => ({
      id, title, status, step, startedAt: iso(now - startedAgo * 1000), completedAt: doneAgo === null ? null : iso(now - doneAgo * 1000),
      updatedAt: iso(now), link: id === "f-build" ? "about:blank#t3-thread-f-build" : null, card: null,
    });
    const agents = [
      run("f-build", "Pricing page · builder", "running", "editing the layout", 134),
      run("f-check", "Pricing page · reviewer", "waiting", "waits for the builder", 120),
      run("f-r1", "PR review · reviewer 1", "running", "reading the diff", 48),
      run("f-r2", "PR review · reviewer 2", "running", "running the tests", 47),
      run("f-r3", "PR review · reviewer 3", "waiting", "waiting", 31),
      run("f-s1", "Speech bench · small model", "completed", "card made", 1200, 679),
      run("f-s2", "Speech bench · tiny model", "completed", null, 1190, 671),
      run("f-s3", "Speech bench · summary", "completed", "told you", 1180, 648),
    ];
    const asks = [{ threadId: "f-r3", turnItemId: "ask-r3", thread: "PR review · reviewer 3", label: "a login", reason: "To open the staging site", placeholder: null, file: false }];
    const state = bridgeState();
    applyBridgeEvent({
      type: "hello",
      connected: state.connected,
      error: null,
      workspaceRoot: state.workspaceRoot,
      shell: state.shell,
      rows: state.rows,
      context: null,
      asks,
      agents,
      inbox: { items: [], digestAt: null },
    });
    return bridgeState().agents.length;
  })()`;
}
