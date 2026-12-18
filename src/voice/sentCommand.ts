/**
 * What the brain sent out with a command of the user's own (a Telegram or mail script): v3's chat
 * shows it beside the replies, as T3 shows the command, and it is never spoken. The commands come from
 * LALALA_SENT_COMMANDS in lalala's .env (names, comma separated); `<name> [--flags] "message"` gives
 * the message, and `<name>-<kind> <file> "caption"` or `--photo <file>` a file with its caption. Pure,
 * so the dev server's bridge (vite/t3bridge.mjs) and the checks share it.
 */

export type SentMessage = {
  /** The words that went out (a file's caption); empty when a file went alone. */
  readonly text: string;
  /** A file (picture, audio, video, document) went with it. */
  readonly file: boolean;
  /** That file's path as the command named it, when it did: a picture shows in the chat too. */
  readonly path?: string;
};

/** Flags that take a file after them. */
const FILE_FLAG = /^--(?:photo|image|file|video|audio|document)$/;

/** The command's shell words, from where `at` points, up to the end of that one command. */
function shellWords(command: string, at: number): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let i = at;
  const push = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  while (i < command.length) {
    const ch = command[i]!;
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      word += command.slice(i + 1, end < 0 ? command.length : end);
      inWord = true;
      i = end < 0 ? command.length : end + 1;
      continue;
    }
    if (ch === '"') {
      inWord = true;
      i += 1;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === "\\" && i + 1 < command.length && '"\\$`\n'.includes(command[i + 1]!)) {
          if (command[i + 1] !== "\n") word += command[i + 1];
          i += 2;
          continue;
        }
        word += command[i];
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      if (command[i + 1] !== "\n") {
        word += command[i + 1];
        inWord = true;
      }
      i += 2;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === ")" || ch === ">" || ch === "<") break;
    if (ch === " " || ch === "\t") {
      push();
      i += 1;
      continue;
    }
    word += ch;
    inWord = true;
    i += 1;
  }
  push();
  return words;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The message a shell command sent with one of `commands`; null when it runs none of them. */
export function sentMessage(command: unknown, commands: ReadonlyArray<string>): SentMessage | null {
  if (typeof command !== "string" || command === "" || commands.length === 0) return null;
  const names = commands.map((name) => name.trim()).filter((name) => /^[\w.-]+$/.test(name));
  if (names.length === 0) return null;
  // The command by its name, bare or with a path, at the start of a command (not inside a quote).
  const found = new RegExp(
    `(?:^|[\\s;&|(])(?:[^\\s;&|()'"]*/)?(${names.map(escapeRe).join("|")})(-[a-z]+)?(?=[\\s;&|)]|$)`,
    "m",
  ).exec(command);
  if (found === null) return null;
  const words = shellWords(command, found.index + found[0].length);
  // `<name>-<kind>`: its first word is the file.
  let file = found[2] !== undefined;
  let fileSkipped = !file;
  let path: string | undefined;
  const text: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (text.length === 0 && FILE_FLAG.test(word)) {
      file = true;
      path ??= words[i + 1];
      i += 1;
      continue;
    }
    if (text.length === 0 && /^--?[a-z][\w-]*$/i.test(word)) continue;
    if (!fileSkipped) {
      fileSkipped = true;
      path ??= word;
      continue;
    }
    text.push(word);
  }
  const message = text.join(" ").trim();
  if (message === "" && !file) return null;
  return path ? { text: message, file, path } : { text: message, file };
}
