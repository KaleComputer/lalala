// Live Agent Progress & Monitor: delegate step extraction, lifecycle projection, sorting,
// elapsed/completion formatting, and bridge SSE state reducer.
// Run: node --experimental-strip-types --test scripts/agents-monitor/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { INITIAL_BRIDGE_STATE, reduceBridgeState } from "../../src/t3/bridgeState.ts";
import { parseSynced } from "../../src/voice/settingsStore.ts";
import {
  createBrowserDelegateTracker,
  describeTurnItemStep,
  extractLinkedCard,
  formatDoneAt,
  formatDuration,
  formatElapsed,
  hasSpecificThreadTitle,
  isActiveAgent,
  isBrainDelegateThread,
  isShellThreadActive,
  isShellThreadWaiting,
  isTopLevelThread,
  listAgents,
  normalizeRunStatus,
  projectBrainNotificationAgents,
  projectBrainPendingTasks,
  projectBrainSubagentItem,
  projectDelegateRun,
  projectDelegateShell,
  projectDelegateTurnItem,
  projectTopLevelThreadShell,
  shellThreadFromUpdate,
  sortAgents,
  subagentThreadIdOf,
  CHILD_DONE_MS,
} from "../../src/voice/agents/model.ts";

test("describeTurnItemStep extracts concise labels for tools, waits, reasoning, and ignores bookkeeping", () => {
  assert.equal(describeTurnItemStep({ type: "user_message", text: "hi" }), null);
  assert.equal(describeTurnItemStep({ type: "checkpoint" }), null);
  assert.equal(describeTurnItemStep({ type: "reasoning" }), "Thinking…");
  assert.equal(describeTurnItemStep({ type: "assistant_message", streaming: true }), "Writing reply…");
  assert.equal(describeTurnItemStep({ type: "assistant_message", streaming: false }), null);

  assert.equal(
    describeTurnItemStep({
      type: "tool_call",
      toolName: "run_command",
      arguments: { toolSummary: "Run site typecheck" },
    }),
    "Run site typecheck",
  );
  assert.equal(
    describeTurnItemStep({
      type: "command_execution",
      command: "npm run check\necho done",
    }),
    "Running npm run check",
  );
  assert.equal(
    describeTurnItemStep({
      type: "tool_call",
      toolName: "read_file",
      path: "src/voice/VoiceBar.tsx",
    }),
    "Reading VoiceBar.tsx",
  );
  assert.equal(
    describeTurnItemStep({
      type: "file_change",
      filePath: "src/t3/bridge.ts",
    }),
    "Editing bridge.ts",
  );
  assert.equal(
    describeTurnItemStep({
      type: "web_search",
      query: "vite sse reconnect",
    }),
    "Searching vite sse reconnect",
  );
  assert.equal(
    describeTurnItemStep({
      type: "secret_request",
      secretStatus: "pending",
      label: "API Key",
    }),
    "Waiting for secret: API Key",
  );
  assert.equal(
    describeTurnItemStep({
      type: "secret_request",
      secretStatus: "saved",
      label: "API Key",
    }),
    null,
  );
  assert.equal(
    describeTurnItemStep({
      type: "error",
      status: "running",
      retry: { attempt: 1 },
    }),
    "Retrying…",
  );
});

test("delegate lifecycle transitions cleanly from running -> waiting -> running -> completed", () => {
  const brainId = "brain-1";
  const shellStart = {
    id: "worker-1",
    title: "Update website copy",
    activeRunId: "run-1",
    createdAt: "2026-11-22T10:00:00.000Z",
    updatedAt: "2026-11-22T10:00:02.000Z",
    lineage: { relationshipToParent: "subagent", rootThreadId: brainId },
  };
  assert.equal(isBrainDelegateThread(shellStart, brainId), true);
  assert.equal(isBrainDelegateThread(shellStart, "other-brain"), false);

  let agent = projectDelegateShell(undefined, shellStart, "http://127.0.0.1:3773/env/worker-1");
  assert.equal(agent.status, "running");
  assert.equal(agent.title, "Update website copy");
  assert.equal(agent.completedAt, null);
  assert.equal(isActiveAgent(agent), true);

  agent = projectDelegateRun(agent, {
    id: "run-1",
    status: "running",
    workStartedAt: "2026-11-22T10:00:01.000Z",
  });
  assert.equal(agent.startedAt, "2026-11-22T10:00:01.000Z");

  agent = projectDelegateTurnItem(
    agent,
    {
      type: "tool_call",
      runId: "run-1",
      toolSummary: "Edit hero heading",
      updatedAt: "2026-11-22T10:00:15.000Z",
    },
    "run-1",
  );
  assert.equal(agent.step, "Edit hero heading");
  assert.equal(agent.status, "running");

  // Pending secret switches status to waiting.
  agent = projectDelegateTurnItem(
    agent,
    {
      type: "secret_request",
      runId: "run-1",
      secretStatus: "pending",
      label: "Deploy Token",
      updatedAt: "2026-11-22T10:00:20.000Z",
    },
    "run-1",
  );
  assert.equal(agent.status, "waiting");
  assert.equal(agent.step, "Waiting for secret: Deploy Token");

  // Answering the secret resumes running.
  agent = projectDelegateTurnItem(
    agent,
    {
      type: "secret_request",
      runId: "run-1",
      secretStatus: "saved",
      label: "Deploy Token",
      updatedAt: "2026-11-22T10:00:25.000Z",
    },
    "run-1",
  );
  assert.equal(agent.status, "running");
  assert.equal(agent.step, "Resuming…");

  // Another concrete tool step lands, then shell signals activeRunId === null.
  agent = projectDelegateTurnItem(
    agent,
    {
      type: "command_execution",
      runId: "run-1",
      toolSummary: "Run npm run check",
      updatedAt: "2026-11-22T10:00:40.000Z",
    },
    "run-1",
  );
  agent = projectDelegateShell(
    agent,
    {
      ...shellStart,
      activeRunId: null,
      updatedAt: "2026-11-22T10:01:05.000Z",
    },
    "http://127.0.0.1:3773/env/worker-1",
  );
  assert.equal(agent.status, "completed");
  assert.equal(agent.completedAt, "2026-11-22T10:01:05.000Z");
  assert.equal(agent.step, "Run npm run check");
  assert.equal(isActiveAgent(agent), false);
});

test("projectBrainNotificationAgents backfills finished runs, attaches [about: card], and preserves active runs", () => {
  const existing = new Map([
    [
      "active-1",
      {
        id: "active-1",
        title: "Live worker",
        status: "running",
        step: "Editing App.tsx",
        startedAt: "2026-11-22T12:00:00.000Z",
        completedAt: null,
        updatedAt: "2026-11-22T12:00:10.000Z",
        link: null,
        card: null,
      },
    ],
  ]);

  const rows = [
    // Older notification for active-1 must NOT downgrade it to completed.
    {
      item: {
        id: "n-old",
        type: "notification",
        text: "",
        streaming: false,
        parentItemId: null,
        startedAt: "2026-11-22T11:50:00.000Z",
        updatedAt: "2026-11-22T11:50:00.000Z",
        runId: "r-old",
        trigger: { kind: "delegated", threadId: "active-1", outcome: "completed", lead: "Old run" },
      },
    },
    // Completed delegate with linked card in brain's reply.
    {
      item: {
        id: "n-done",
        type: "notification",
        text: "",
        streaming: false,
        parentItemId: null,
        startedAt: "2026-11-22T11:58:00.000Z",
        updatedAt: "2026-11-22T11:58:00.000Z",
        runId: "r-done",
        trigger: { kind: "delegated", threadId: "done-1", outcome: "completed", lead: "Updated card" },
      },
    },
    {
      item: {
        id: "a-done",
        type: "assistant_message",
        text: "[new topic] [about: roadmap-card] Worker updated the roadmap.",
        streaming: false,
        parentItemId: null,
        startedAt: "2026-11-22T11:58:02.000Z",
        updatedAt: "2026-11-22T11:58:02.000Z",
        runId: "r-done",
        trigger: null,
      },
    },
    // Failed delegate.
    {
      item: {
        id: "n-fail",
        type: "notification",
        text: "",
        streaming: false,
        parentItemId: null,
        startedAt: "2026-11-22T11:55:00.000Z",
        updatedAt: "2026-11-22T11:55:00.000Z",
        runId: "r-fail",
        trigger: { kind: "delegated", threadId: "fail-1", outcome: "failed", lead: "Build failed" },
      },
    },
  ];

  const merged = projectBrainNotificationAgents(existing, rows, {
    titleOf: (id) => (id === "done-1" ? "Roadmap worker" : id === "fail-1" ? "Build worker" : null),
    linkOf: (id) => `http://127.0.0.1:3773/env/${id}`,
  });

  assert.equal(merged.get("active-1")?.status, "running");
  assert.equal(merged.get("done-1")?.status, "completed");
  assert.equal(merged.get("done-1")?.title, "Roadmap worker");
  assert.equal(merged.get("done-1")?.card, "roadmap-card");
  assert.equal(merged.get("done-1")?.link, "http://127.0.0.1:3773/env/done-1");
  assert.equal(merged.get("fail-1")?.status, "failed");
  assert.equal(merged.get("fail-1")?.step, "Build failed");

  const sorted = sortAgents(merged.values());
  assert.deepEqual(
    sorted.map((a) => a.id),
    ["active-1", "done-1", "fail-1"],
  );
});

test("formatting helpers and bridge SSE reducer handle agents events cleanly", () => {
  assert.equal(extractLinkedCard("[about: `my-card`] done"), "my-card");
  assert.equal(normalizeRunStatus("preparing"), "running");
  assert.equal(normalizeRunStatus("interrupted"), "cancelled");
  assert.equal(normalizeRunStatus("awaiting_approval"), "waiting");

  assert.equal(formatElapsed("2026-11-22T10:00:00.000Z", Date.parse("2026-11-22T10:00:42.000Z")), "42s");
  assert.equal(formatElapsed("2026-11-22T10:00:00.000Z", Date.parse("2026-11-22T10:03:07.000Z")), "3m 07s");
  assert.equal(formatElapsed("2026-11-22T10:00:00.000Z", Date.parse("2026-11-22T11:05:00.000Z")), "1h 05m");
  assert.equal(
    formatDuration("2026-11-22T10:00:00.000Z", "2026-11-22T10:01:25.000Z"),
    "1m 25s",
  );
  assert.equal(formatDuration("2026-11-22T10:00:00.000Z", null), null);

  const localDay = new Date(2026, 10, 22, 14, 32, 0);
  const localNow = new Date(2026, 10, 22, 15, 0, 0);
  assert.equal(formatDoneAt(localDay.toISOString(), localNow), "done at 14:32");

  const earlierDay = new Date(2026, 10, 20, 9, 5, 0);
  assert.match(formatDoneAt(earlierDay.toISOString(), localNow), /^done \w+ 09:05$/);

  const sampleAgent = {
    id: "w1",
    title: "Refactor bridge",
    status: "running",
    step: "Editing t3bridge.mjs",
    startedAt: "2026-11-22T10:00:00.000Z",
    completedAt: null,
    updatedAt: "2026-11-22T10:00:05.000Z",
    link: null,
    card: null,
  };
  const afterHello = reduceBridgeState(INITIAL_BRIDGE_STATE, {
    type: "hello",
    connected: true,
    error: null,
    workspaceRoot: "/tmp/demo",
    shell: null,
    rows: [],
    agents: [sampleAgent],
  });
  assert.equal(afterHello.connected, true);
  assert.equal(afterHello.agents.length, 1);
  assert.equal(afterHello.agents[0]?.step, "Editing t3bridge.mjs");

  const doneAgent = {
    ...sampleAgent,
    status: "completed",
    completedAt: "2026-11-22T10:00:45.000Z",
    updatedAt: "2026-11-22T10:00:45.000Z",
  };
  const afterUpdate = reduceBridgeState(afterHello, {
    type: "agents",
    agents: [doneAgent],
  });
  assert.equal(afterUpdate.connected, true);
  assert.equal(afterUpdate.agents[0]?.status, "completed");
  assert.equal(afterUpdate.agents[0]?.completedAt, "2026-11-22T10:00:45.000Z");

  // Nameless historical notifications without title or lead are omitted (never shown as "Background worker").
  const nameless = projectBrainNotificationAgents(
    new Map(),
    [
      {
        item: {
          id: "n-anon",
          type: "notification",
          text: "",
          streaming: false,
          parentItemId: null,
          startedAt: "2026-11-22T11:55:00.000Z",
          updatedAt: "2026-11-22T11:55:00.000Z",
          runId: "r-anon",
          trigger: { kind: "delegated", threadId: "anon-1", outcome: "completed" },
        },
      },
    ],
    {
      titleOf: () => null,
      linkOf: () => null,
    },
  );
  assert.equal(nameless.size, 0);

  // Labs flag defaults off in local app mode, on in site mode (lalala.talk), and honors explicit false.
  assert.equal(parseSynced({})?.labs.agentsMonitor, false);
  assert.equal(parseSynced({ labs: { agentsMonitor: true } })?.labs.agentsMonitor, true);
  assert.equal(parseSynced({ labs: { agentsMonitor: "yes" } })?.labs.agentsMonitor, false);
  assert.equal(parseSynced({}, { defaultAgentsMonitor: true })?.labs.agentsMonitor, true);
  assert.equal(parseSynced({ labs: {} }, { defaultAgentsMonitor: true })?.labs.agentsMonitor, true);
  assert.equal(
    parseSynced({ labs: { agentsMonitor: false } }, { defaultAgentsMonitor: true })?.labs.agentsMonitor,
    false,
  );
});

test("background-waiting subagents and brain subagent turn items stay active until completion", () => {
  const brainId = "brain-claude";
  const childId = "thread:delegated-task:demo-worker-1";
  const itemId = "turn-item:delegated-task:demo-worker-1";

  assert.equal(subagentThreadIdOf({ id: itemId }), childId);
  assert.equal(subagentThreadIdOf({ id: "other", childThreadId: childId }), childId);

  // Direct subagent matched by parentThreadId (even when rootThreadId differs or is omitted).
  assert.equal(
    isBrainDelegateThread(
      {
        id: childId,
        parentThreadId: brainId,
        relationshipToParent: "subagent",
      },
      brainId,
    ),
    true,
  );

  // A delegate waiting on a background shell command has activeRunId: null, status: "waiting",
  // and non-empty pendingBackgroundTasks — must stay active, not flip to completed.
  const waitingThread = {
    id: childId,
    title: "Monitor test worker 1",
    activeRunId: null,
    status: "waiting",
    createdAt: "2026-11-22T21:59:24.000Z",
    updatedAt: "2026-11-22T21:59:33.000Z",
    pendingBackgroundTasks: [
      { taskId: "bg-1", kind: "command", description: "Sleep for 180 seconds in background", awaited: true },
    ],
    lineage: { relationshipToParent: "subagent", rootThreadId: brainId },
  };
  assert.equal(isShellThreadWaiting(waitingThread), true);
  assert.equal(isShellThreadActive(waitingThread), true);

  // Held open by its own awaited job: working (it waits on work, not on the user).
  let agent = projectDelegateShell(undefined, waitingThread, "https://t3.example/env/demo-worker-1");
  assert.equal(agent.status, "running");
  assert.equal(agent.completedAt, null);
  assert.equal(agent.step, "Waiting on Sleep for 180 seconds in background");
  assert.equal(isActiveAgent(agent), true);

  // Completed turn run while thread is still waiting on background task must NOT downgrade to completed.
  agent = projectDelegateRun(
    agent,
    { id: "run-1", status: "completed", completedAt: "2026-11-22T21:59:33.000Z" },
    "2026-11-22T21:59:34.000Z",
    { threadWaiting: true },
  );
  assert.equal(agent.status, "waiting");
  assert.equal(agent.completedAt, null);

  // Brain `type: "subagent"` turn item projects immediately and transitions cleanly to completed.
  const ctx = {
    titleOf: () => null,
    linkOf: (id) => `https://t3.example/env/${encodeURIComponent(id)}`,
  };
  let fromItem = projectBrainSubagentItem(
    undefined,
    {
      id: itemId,
      type: "subagent",
      status: "running",
      title: "Monitor test worker 1",
      startedAt: "2026-11-22T21:59:24.000Z",
      updatedAt: "2026-11-22T21:59:24.000Z",
    },
    ctx,
  );
  assert.ok(fromItem);
  assert.equal(fromItem.id, childId);
  assert.equal(fromItem.status, "running");
  assert.equal(fromItem.title, "Monitor test worker 1");
  assert.equal(fromItem.link, `https://t3.example/env/${encodeURIComponent(childId)}`);

  fromItem = projectBrainSubagentItem(
    fromItem,
    {
      id: itemId,
      type: "subagent",
      status: "completed",
      title: "Monitor test worker 1",
      completedAt: "2026-11-22T22:02:30.000Z",
      updatedAt: "2026-11-22T22:02:30.000Z",
    },
    ctx,
  );
  assert.ok(fromItem);
  assert.equal(fromItem.status, "completed");
  assert.equal(fromItem.completedAt, "2026-11-22T22:02:30.000Z");

  const pending = projectBrainPendingTasks(
    new Map(),
    [{ taskId: itemId, kind: "subagent", description: "Monitor test worker 1", childThreadId: childId }],
    ctx,
  );
  assert.equal(pending.activeIds.has(childId), true);
  assert.equal(pending.agents.get(childId)?.status, "running");
});

test("isTopLevelThread and projectTopLevelThreadShell track all titled first-level threads and exclude subagents/background jobs", () => {
  // Specific titles accepted; blank/generic placeholders rejected.
  assert.equal(hasSpecificThreadTitle("beta lead"), true);
  assert.equal(hasSpecificThreadTitle("voice (neon)"), true);
  assert.equal(hasSpecificThreadTitle(""), false);
  assert.equal(hasSpecificThreadTitle("   "), false);
  assert.equal(hasSpecificThreadTitle("Background worker"), false);
  assert.equal(hasSpecificThreadTitle("New thread"), false);
  assert.equal(hasSpecificThreadTitle("Untitled"), false);

  const betaLead = {
    id: "mcp:launch:beta-lead",
    title: "beta lead",
    activeRunId: "run:beta:1",
    activityRunStatus: "running",
    activityRunStartedAt: "2026-11-24T14:59:01.000Z",
    createdAt: "2026-11-20T20:18:57.000Z",
    updatedAt: "2026-11-24T14:59:05.000Z",
    settledAt: null,
    archivedAt: null,
    deletedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "mcp:launch:beta-lead" },
  };
  assert.equal(isTopLevelThread(betaLead), true);

  const projectedBeta = projectTopLevelThreadShell(
    undefined,
    betaLead,
    "http://127.0.0.1:3773/env/mcp%3Alaunch%3Abeta-lead",
  );
  assert.ok(projectedBeta);
  assert.equal(projectedBeta.status, "running");
  assert.equal(projectedBeta.startedAt, "2026-11-24T14:59:01.000Z"); // uses activityRunStartedAt, not 4-day-old createdAt
  assert.equal(projectedBeta.completedAt, null);

  // A settled thread leaves the list (T3's Settle), live; one that runs again comes back.
  const settledIdle = { ...betaLead, activeRunId: null, activityRunStatus: "completed", status: "completed", settledAt: "2026-11-25T10:00:00.000Z" };
  assert.equal(projectTopLevelThreadShell(projectedBeta, settledIdle, null), null);
  assert.equal(projectTopLevelThreadShell(projectedBeta, shellThreadFromUpdate("settled", { ...settledIdle, settledAt: null }), null), null);
  assert.ok(projectTopLevelThreadShell(undefined, { ...betaLead, settledAt: "2026-11-25T10:00:00.000Z" }, null), "running again: back in the list");

  // Subagents, nested subagents, archived/deleted, and untitled threads are excluded.
  assert.equal(
    isTopLevelThread({
      id: "thread:delegated-task:w1",
      title: "Nested worker",
      lineage: { parentThreadId: "mcp:launch:beta-lead", relationshipToParent: "subagent" },
    }),
    false,
  );
  assert.equal(
    isTopLevelThread({
      id: "thread:subagent:s1",
      title: "Provider subagent",
    }),
    false,
  );
  assert.equal(
    isTopLevelThread({
      id: "top-archived",
      title: "Archived thread",
      archivedAt: "2026-11-24T10:00:00.000Z",
    }),
    false,
  );
  assert.equal(
    projectTopLevelThreadShell(undefined, { id: "top-untitled", title: "Background worker" }, null),
    null,
  );
  assert.equal(
    projectTopLevelThreadShell(undefined, { id: "top-empty", title: "  " }, null),
    null,
  );

  // Settled top-level thread with stale pendingBackgroundTasks must NOT show as waiting/active.
  const staleSettled = {
    id: "9ab5ac51-stale",
    title: "Grown-up app with real data",
    status: "completed",
    activeRunId: null,
    settledAt: "2026-10-19T10:13:07.910Z",
    latestRunCompletedAt: "2026-10-19T09:23:16.503Z",
    updatedAt: "2026-10-19T13:43:08.694Z",
    pendingBackgroundTasks: [{ taskId: "old-1", kind: "subagent", description: "a14-jar" }],
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "9ab5ac51-stale" },
  };
  assert.equal(isShellThreadWaiting(staleSettled), false);
  assert.equal(isShellThreadActive(staleSettled), false);
  // …and, settled, it is out of the list.
  assert.equal(projectTopLevelThreadShell(undefined, staleSettled, null), null);

  // Unsettled top-level thread waiting on subagents transitions cleanly waiting -> running -> completed.
  const voiceWaiting = {
    id: "mcp:voice",
    title: "voice (neon)",
    status: "completed",
    activeRunId: null,
    settledAt: null,
    latestRunStartedAt: "2026-11-24T14:58:00.000Z",
    updatedAt: "2026-11-24T14:58:30.000Z",
    pendingBackgroundTasks: [{ taskId: "t1", kind: "subagent", description: "Fix lalala" }],
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "mcp:voice" },
  };
  // Held open by its sub-agent: its own run still works (never "queued" or "needs you").
  let voice = projectTopLevelThreadShell(undefined, voiceWaiting, null);
  assert.equal(voice?.status, "running");
  assert.equal(voice?.step, "Waiting on Fix lalala");
  // Only a blocking prompt waits on the user.
  assert.equal(projectTopLevelThreadShell(undefined, { ...voiceWaiting, pendingRuntimeRequest: { id: "r1", kind: "secret" } }, null)?.status, "waiting");
  assert.equal(
    projectTopLevelThreadShell(undefined, { ...voiceWaiting, pendingBackgroundTasks: [], pendingRuntimeRequest: { id: "r2", kind: "question", blocking: false }, activeRunId: "run:x" }, null)?.status,
    "running",
  );

  voice = projectTopLevelThreadShell(
    voice ?? undefined,
    {
      ...voiceWaiting,
      activeRunId: "run:voice:2",
      activityRunStatus: "running",
      activityRunStartedAt: "2026-11-24T14:59:10.000Z",
      status: "running",
    },
    null,
  );
  assert.equal(voice?.status, "running");
  assert.equal(voice?.step, null, "running again: the wait step is gone");
  assert.equal(voice?.startedAt, "2026-11-24T14:59:10.000Z");

  const settledUpdate = shellThreadFromUpdate("settled", {
    ...voiceWaiting,
    activeRunId: "run:voice:2",
    status: "running",
    latestRunCompletedAt: "2026-11-24T14:59:45.000Z",
    updatedAt: "2026-11-24T14:59:45.000Z",
  });
  // Settled (it moved out of "active"): out of the list.
  assert.equal(projectTopLevelThreadShell(voice ?? undefined, settledUpdate, null), null);

  // Running threads sort ahead of waiting threads, followed by recent finished.
  const projectedDone = { ...projectedBeta, id: "9ab5ac51-stale", status: "completed", completedAt: "2026-10-19T09:23:16.503Z" };
  const sorted = sortAgents([
    projectedDone,
    { ...projectedBeta, id: "wait-1", status: "waiting", startedAt: "2026-11-24T15:00:00.000Z" },
    { ...projectedBeta, id: "run-1", status: "running", startedAt: "2026-11-24T14:59:00.000Z" },
  ]);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ["run-1", "wait-1", "9ab5ac51-stale"],
  );
});

test("createBrowserDelegateTracker tracks all active top-level threads across projects with their sub-agents nested", () => {
  const brainId = "mcp:voice";
  const betaLeadId = "mcp:launch:beta-lead";
  const researchLeadId = "mcp:launch:research-lead";
  const subagentId = "thread:delegated-task:worker-1";

  const streams = [];
  const socket = {
    stream(tag, payload, onChunk) {
      const entry = { tag, payload, onChunk, stopped: false };
      streams.push(entry);
      return {
        done: new Promise(() => {}),
        stop() {
          entry.stopped = true;
        },
      };
    },
  };

  let envId = null;
  const titles = new Map();
  const emitted = [];
  const tracker = createBrowserDelegateTracker({
    brainThreadId: brainId,
    titleOf: (id) => titles.get(id) ?? null,
    linkOf: (id) => (envId ? `https://t3.example/${envId}/${encodeURIComponent(id)}` : null),
    onTitle: (id, title) => titles.set(id, title),
    onAgents: (list) => emitted.push(list),
  });

  // 1) Live shell subscription opens and delivers a snapshot with top-level threads, subagents,
  //    untitled/generic threads, and a settled stale thread.
  tracker.startShell(socket, { shellThreadFamilies: true, shellOlderSettled: true });
  const shellStream = streams.find((s) => s.tag === "orchestration.subscribeShell");
  assert.ok(shellStream);
  assert.deepEqual(shellStream.payload, { omitIdleSubagents: true, omitOlderSettled: true });

  shellStream.onChunk({
    kind: "snapshot",
    snapshot: {
      projects: [],
      threads: [
        {
          id: brainId,
          title: "voice (neon)",
          status: "completed",
          activeRunId: null,
          settledAt: null,
          pendingBackgroundTasks: [
            { taskId: "bg-1", kind: "subagent", description: "Fix lalala", childThreadId: subagentId },
            { taskId: "bg-remote", kind: "subagent", description: "Assassin game plan" },
          ],
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: brainId },
          updatedAt: "2026-11-24T14:59:00.000Z",
        },
        {
          id: betaLeadId,
          title: "beta lead",
          status: "running",
          activeRunId: "run-beta",
          activityRunStatus: "running",
          activityRunStartedAt: "2026-11-24T14:58:00.000Z",
          settledAt: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: betaLeadId },
          updatedAt: "2026-11-24T14:59:10.000Z",
        },
        {
          id: subagentId,
          title: "Fix lalala active agents panel",
          status: "running",
          activeRunId: "run-sub",
          modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
          lineage: { parentThreadId: brainId, relationshipToParent: "subagent", rootThreadId: brainId },
          updatedAt: "2026-11-24T14:59:12.000Z",
        },
        {
          id: "top-generic",
          title: "Background worker",
          status: "running",
          activeRunId: "run-bg",
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "top-generic" },
        },
        {
          id: "top-stale",
          title: "Old settled thread",
          status: "completed",
          activeRunId: null,
          settledAt: "2026-10-19T10:13:07.910Z",
          pendingBackgroundTasks: [{ taskId: "stale-1", kind: "subagent" }],
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "top-stale" },
          updatedAt: "2026-10-19T10:13:07.910Z",
        },
      ],
    },
  });

  // Sub-agents are listed under their parent (a remote one as a placeholder); the generic thread is not.
  assert.equal(titles.get(subagentId), "Fix lalala active agents panel");
  const byId = new Map(tracker.view().map((t) => [t.id, t]));
  assert.deepEqual(
    [...byId.values()].map((t) => [t.id, t.status, t.parentId ?? null]).toSorted((a, b) => a[0].localeCompare(b[0])),
    [
      [betaLeadId, "running", null],
      [brainId, "running", null],
      ["task:bg-remote", "running", brainId],
      [subagentId, "running", brainId],
    ].toSorted((a, b) => a[0].localeCompare(b[0])),
  );
  assert.equal(byId.get(subagentId).model, "claude-opus-5-5");
  assert.equal(byId.get("task:bg-remote").remote, true);
  assert.equal(byId.get("task:bg-remote").title, "Assassin game plan");
  assert.equal(byId.get(brainId).step, "Waiting on 2 sub-agents");
  assert.equal(tracker.view().filter(isActiveAgent).length, 4);

  // The sub-agent finishes: still listed (done, under its parent); the remote one ends with its task.
  shellStream.onChunk({
    kind: "thread.updated",
    location: "active",
    thread: {
      id: subagentId,
      title: "Fix lalala active agents panel",
      status: "completed",
      activeRunId: null,
      // Just now: a finished sub-agent stays listed for a while (CHILD_DONE_MS), then leaves.
      latestRunCompletedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lineage: { parentThreadId: brainId, relationshipToParent: "subagent", rootThreadId: brainId },
    },
  });
  shellStream.onChunk({
    kind: "thread.updated",
    location: "active",
    thread: {
      id: brainId,
      title: "voice (neon)",
      status: "running",
      activeRunId: "run-brain-2",
      settledAt: null,
      pendingBackgroundTasks: [],
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: brainId },
      updatedAt: "2026-11-24T15:00:31.000Z",
    },
  });
  const after = new Map(tracker.view().map((t) => [t.id, t]));
  assert.equal(after.get(subagentId)?.status, "completed");
  assert.equal(after.get("task:bg-remote")?.status, "completed");
  assert.equal(after.get(brainId)?.status, "running");
  assert.equal(tracker.view().filter(isActiveAgent).length, 2);

  // 2) server.getConfig returns environmentId -> refreshLinks backfills clickable links.
  envId = "env-1";
  tracker.refreshLinks();
  assert.equal(
    tracker.view().find((t) => t.id === betaLeadId)?.link,
    `https://t3.example/env-1/${encodeURIComponent(betaLeadId)}`,
  );

  // 3) Another top-level thread becomes active via shell thread.updated.
  shellStream.onChunk({
    kind: "thread.updated",
    location: "active",
    thread: {
      id: researchLeadId,
      title: "local ai research lead",
      status: "running",
      activeRunId: "run-res",
      activityRunStartedAt: "2026-11-24T15:00:00.000Z",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: researchLeadId },
      updatedAt: "2026-11-24T15:00:01.000Z",
    },
  });
  assert.equal(tracker.view().filter(isActiveAgent).length, 3);
  assert.equal(tracker.view()[0]?.id, researchLeadId);

  // 4) Beta lead settles -> leaves the list (and Active), live.
  shellStream.onChunk({
    kind: "thread.updated",
    location: "settled",
    thread: {
      id: betaLeadId,
      title: "beta lead",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: betaLeadId },
      latestRunCompletedAt: "2026-11-24T15:01:00.000Z",
      updatedAt: "2026-11-24T15:01:00.000Z",
    },
  });
  assert.equal(tracker.view().some((t) => t.id === betaLeadId), false);
  assert.equal(tracker.view().filter(isActiveAgent).length, 2);

  // A parent removed: its finished sub-agents go with it.
  shellStream.onChunk({ kind: "thread.removed", threadId: brainId });
  assert.equal(tracker.view().some((t) => t.id === subagentId || t.id === "task:bg-remote"), false);

  // 5) Archived or removed thread drops out completely.
  shellStream.onChunk({
    kind: "thread.updated",
    location: "archived",
    thread: { id: researchLeadId, title: "local ai research lead" },
  });
  assert.equal(tracker.view().some((t) => t.id === researchLeadId), false);
  shellStream.onChunk({ kind: "thread.removed", threadId: "top-stale" });
  assert.equal(tracker.view().some((t) => t.id === "top-stale"), false);

  // 6) Reset stops shell subscription and clears tracked state.
  tracker.reset();
  assert.equal(shellStream.stopped, true);
  assert.equal(tracker.view().length, 0);
  assert.ok(emitted.length > 0);
});

test("listAgents keeps each first-level thread's whole family outside the cap, and lets old finished sub-agents go", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const at = (ms) => new Date(now - ms).toISOString();
  const run = (id, status, extra = {}) => ({
    id, title: id, status, step: null, startedAt: at(600_000), completedAt: status === "completed" ? at(60_000) : null,
    updatedAt: at(0), link: null, card: null, ...extra,
  });
  const map = new Map([
    ["top", run("top", "running")],
    ["kid", run("kid", "running", { parentId: "top" })],
    ["grandkid", run("grandkid", "completed", { parentId: "kid" })],
    ["old-kid", run("old-kid", "completed", { parentId: "top", completedAt: at(CHILD_DONE_MS + 1) })],
    ["orphan-done", run("orphan-done", "completed", { parentId: "gone" })],
    ["orphan-live", run("orphan-live", "running", { parentId: "gone" })],
    ...Array.from({ length: 3 }, (_, i) => [`done-${i}`, run(`done-${i}`, "completed")]),
  ]);
  const list = listAgents(map, now, 3);
  const ids = list.map((a) => a.id);
  assert.ok(ids.includes("kid") && ids.includes("grandkid"), "the family rides with its top thread");
  assert.ok(ids.includes("orphan-live"), "a running sub-agent whose parent left stands alone");
  assert.equal(ids.includes("orphan-done"), false);
  assert.equal(ids.includes("old-kid"), false);
  assert.equal(map.has("old-kid") || map.has("orphan-done"), false, "dropped from the map too");
  assert.equal(ids.filter((id) => id.startsWith("done-")).length, 1, "the cap counts first-level threads only");
});
