// A secret an agent asks for: the one yellow "needs you" in the chat, loaded only when an ask exists.
import { useState } from "react";

import type { SecretAsk } from "../../t3/bridge";
import { useAnswerVoiceSecret } from "../../state/voiceSecretRequests";
import { Icon } from "./Icon";
import "./ask.css";

export function SecretAskCard({ ask }: { readonly ask: SecretAsk }) {
  const answer = useAnswerVoiceSecret();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const thread = { key: ask.turnItemId, environmentId: "standalone", threadId: ask.threadId, title: ask.thread };
  const send = async (decline: boolean) => {
    setBusy(true);
    setProblem(null);
    const failed = await answer(thread, ask, decline ? { type: "decline" } : { type: "save", secret: value });
    setBusy(false);
    if (failed !== null) setProblem(failed);
    else setValue("");
  };
  return (
    <form
      className="v3-ask"
      data-cut=""
      data-v3-ask=""
      onSubmit={(event) => {
        event.preventDefault();
        if (value !== "") void send(false);
      }}
    >
      <div className="v3-ask-head">
        <Icon name="key-round" />
        <b>Needs you</b>
        <span>{ask.thread}</span>
      </div>
      <p className="v3-ask-label">{ask.label}</p>
      {ask.reason ? <p className="v3-ask-reason">{ask.reason}</p> : null}
      <div className="v3-ask-row">
        <input
          type="password"
          autoComplete="off"
          value={value}
          placeholder={ask.placeholder ?? "Paste it here"}
          aria-label={ask.label}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" disabled={busy || value === ""} aria-label="Save" title="Save">
          <Icon name="check" />
        </button>
        <button
          type="button"
          className="v3-ask-decline"
          disabled={busy}
          onClick={() => void send(true)}
          aria-label="Decline"
          title="Decline"
        >
          <Icon name="x" />
        </button>
      </div>
      {problem !== null ? <p className="v3-problem">{problem}</p> : null}
    </form>
  );
}

export default SecretAskCard;
