// lalala as T3 Code's own window: View → Use Custom Frontend… in the T3 Code desktop app, pointed
// at this build (site/out). The page is served at t3code://app and the desktop bridge hands over
// this computer's T3 address and its credential, so there is no pairing step: the tab is paired
// from the first load and follows the brain it followed last time. Everything else is lalala.talk
// as it is (layout and settings in this window, speech in it, files and terminal through T3).
import { browserBrain } from "../voice/adapters/harness/browser";
import { followBrainThread } from "../voice/adapters/harness/paired";
import { readBrainThread, readSession, saveSession } from "../voice/adapters/harness/t3";
import { openVoiceSettings } from "../voice/settingsOpen";
import { voiceLog } from "../voice/voiceLog";

/** The part of T3 Code's `window.desktopBridge` this needs (packages/contracts/src/ipc.ts upstream). */
type DesktopBridge = {
  isCustomFrontend?: () => boolean;
  getLocalEnvironmentBootstraps: () => readonly { id: string; httpBaseUrl: string | null }[];
  getLocalEnvironmentBearerToken: () => Promise<string>;
};

/** T3 Code's desktop bridge when this page runs as its window, else null (a browser tab). */
export const t3Desktop = () =>
  (globalThis as { desktopBridge?: DesktopBridge }).desktopBridge ?? null;

/** T3's own environment on this computer ("primary" upstream). */
const PRIMARY = "primary";
/** The desktop's credential lives as long as its server; asked again on every load. */
const SESSION_MS = 12 * 60 * 60 * 1000;

/** Pairs with the T3 Code whose window this is. False when not in one, or it has no local server. */
export async function pairWithT3Desktop(): Promise<boolean> {
  const bridge = t3Desktop();
  if (!bridge) return false;
  try {
    const bootstraps = bridge.getLocalEnvironmentBootstraps();
    const origin = (bootstraps.find((b) => b.id === PRIMARY) ?? bootstraps[0])?.httpBaseUrl;
    if (!origin) return false;
    const accessToken = await bridge.getLocalEnvironmentBearerToken();
    // T3 restarted since the last load: the harness that loaded with the stored session holds the
    // old credential, so it follows the thread again with the new one.
    const before = readSession();
    const renewed = before?.origin !== origin || before.accessToken !== accessToken;
    const session = saveSession({ origin, accessToken, expiresAt: Date.now() + SESSION_MS });
    const threadId = readBrainThread(origin);
    // First time in this window: Connection sets up the voice thread with this session on its own.
    if (threadId === null) openVoiceSettings("Connection");
    else if (renewed || browserBrain() === null) followBrainThread(session, threadId);
    voiceLog("system", "t3.paired", { desktop: true, thread: threadId !== null });
    return true;
  } catch (cause) {
    voiceLog("system", "error", { where: "pair with T3 Code's window", message: String(cause) });
    return false;
  }
}
