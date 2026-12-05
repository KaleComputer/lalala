// Agents tab: loaded lazily when the user opens the Agents tab or taps an agent line in Chat.
import { useEffect, useState } from "react";

import type { BridgeState } from "../../t3/bridge";
import { formatElapsed, isActiveAgent } from "../agents/model";
import { StreamerText } from "../streamerMode";
import { useFrameBridge, useShownAgent } from "./stores";
import "./agents.css";

const selectAgents = (state: BridgeState) => state.agents;

export default function AgentsTab() {
  const agents = useFrameBridge(selectAgents);
  const shown = useShownAgent();
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- running agents' clocks tick once a second (a browser timer)
  useEffect(() => {
    if (!agents.some(isActiveAgent)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [agents]);
  const count = (status: string) => agents.filter((agent) => agent.status === status).length;
  return (
    <section className="v3-agents" data-v3-agents="">
      <div className="v3-col">
        <div className="v3-tally">
          <b className="st-run">{count("running")} working</b>
          <b className="st-ask">{count("waiting")} waiting</b>
          <b className="st-done">{count("completed")} done</b>
          {count("failed") > 0 ? <b className="st-fail">{count("failed")} failed</b> : null}
        </div>
        {agents.length === 0 ? (
          <p className="v3-agents-empty">No agents yet. Ask lalala to start one.</p>
        ) : (
          <ul className="v3-runs">
            {agents.map((agent) => (
              <li
                key={agent.id}
                className="v3-run"
                data-status={agent.status}
                data-shown={shown === agent.id ? "" : undefined}
                data-v3-agent=""
              >
                <i className="v3-sq" />
                <p>
                  <StreamerText text={agent.title} />
                  <small>{agent.step ?? agent.status}</small>
                </p>
                <time>{isActiveAgent(agent) ? formatElapsed(agent.startedAt, now) : agent.status}</time>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
