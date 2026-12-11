// The app's page pairs with the T3 Code on the computer that serves it, by itself: no Settings step.
// Its server hands it a one-time pairing link and the brain thread; the page trades the link for a
// session of its own and from then on talks to T3 like lalala.talk does, through the same harness,
// at this server's `/__t3` (vite/t3proxy.mjs), so a phone behind a tunnel reaches T3 too.
import { browserBrain } from "../voice/adapters/harness/browser";
import { followBrainThread, followSharedBrain } from "../voice/adapters/harness/paired";
import { pullSyncedNow, settingsShared, subscribeSettings, syncedSettings } from "../voice/settingsStore";
import { pairWithLink, readSession } from "../voice/adapters/harness/t3";
import { voiceLog } from "../voice/voiceLog";

/** This computer's T3 as the page reaches it: through its own server. */
export const thisComputer = () => `${location.origin}/__t3`;

export async function pairThisComputer(): Promise<void> {
  // The brain thread picked last on any device wins over this tab's own and the server's.
  await pullSyncedNow();
  watchSharedBrain();
  // Already paired (here, or by hand in Settings) and following a thread: only the shared pick moves it.
  if (browserBrain() !== null) {
    followSharedBrain();
    return;
  }
  try {
    const response = await fetch("/__lalala/t3/pairing", { method: "POST", cache: "no-store" });
    // No T3 Code on this computer: Settings → Connection pairs with another one.
    if (!response.ok) return;
    const { link, threadId } = (await response.json()) as { link: string; threadId: string | null };
    const stored = readSession();
    const session = stored ?? (await pairWithLink(link, thisComputer()));
    const pick = (settingsShared() ? syncedSettings().brainThread : null) ?? threadId;
    if (pick) followBrainThread(session, pick);
    voiceLog("system", "t3.paired", { auto: true, thread: pick !== null, fresh: stored === null });
  } catch (cause) {
    voiceLog("system", "error", { where: "pair this computer", message: String(cause) });
  }
}

let watching = false;
/** Another device's pick (a new brain thread) moves this tab too: on the next look at it, or at once from another tab here. */
function watchSharedBrain() {
  if (watching) return;
  watching = true;
  subscribeSettings(followSharedBrain);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void pullSyncedNow().then(followSharedBrain);
  });
}
