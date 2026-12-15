# Topics

Status: the Topics card is built (mockup 2): the store and `[topic …]` tags (`src/voice/topics/`),
the card (`src/voice/templates/TopicsCard.tsx`), the brain's rules (`src/voice/brain-topics.md`),
the server's store (`/__lalala/t3/topics`), results attaching themselves and heard marks. The call
rail and "update on all" are not built. Mockups: [call](topics/topics-call.png),
[canvas card](topics/topics-card.png), [update on all](topics/topics-update-all.png).

## The idea

Everything you talk about with the brain becomes a **topic**: a small element with a number, a
title and a state. You can always see what is in play. You can tell when one has gone quiet and
been forgotten, and when an update for one has come in. "Update on all" walks through them, and
finished ones drop off. After you end a call and start a new one, the list is still there, so
you don't have to remember everything yourself. The brain also reads it, so it knows where each
thing belongs.

There is no switch: placing the card turns it on (`[card template="topics" title="Topics"]`, or
Canvases › + Template). The brain's topic rules and its `[topics: …]` line go out only while a
Topics card is on some canvas.

## What a topic is

```ts
type Topic = {
  /** Stable slug the brain picks, like a card id: "stt-accuracy". Never reused. */
  readonly id: string;
  /** The spoken handle: "what about 3". Lowest free number, kept until the topic is archived. */
  readonly n: number;
  /** ≤ 40 chars, the brain's words: "Speech-to-text accuracy". */
  readonly title: string;
  readonly state: TopicState;
  /** Who or what it waits on, one short line: "a worker", "you: pick a voice", "the lead". */
  readonly waitingOn: string | null;
  /** The latest known status in one line (what the brain would say first). */
  readonly summary: string;
  /** Brain-only metadata: where it belongs (repo, card, project, who owns it, what was decided). */
  readonly context: string;
  readonly links: {
    /** Threads working on it or where it started (role: worker | lead | source). */
    readonly threads: ReadonlyArray<{ id: string; title: string; role: string }>;
    readonly cards: ReadonlyArray<string>;
    /** Away-inbox items that belong to it (inbox/capture.ts ids). */
    readonly inbox: ReadonlyArray<string>;
  };
  readonly createdAt: string;
  /** Last change of state or summary, or the last result attached. */
  readonly updatedAt: string;
  /** Last time it played in a call (a reply carrying its tag played to the end). */
  readonly heardAt: string | null;
  readonly mentionedAt: string;
  /** The last 20 changes, newest last: created, update, state, done. */
  readonly history: ReadonlyArray<{ at: string; kind: string; text: string }>;
};

type TopicState =
  | "talking"     // being talked about right now (at most one)
  | "working"     // a worker or another thread is on it
  | "waiting-you" // the next step is yours (a decision, a login, a look)
  | "waiting"     // waits on someone else (the lead, a person, CI)
  | "open"        // nobody is on it
  | "done"
  | "dropped";
```

The app works out two flags and doesn't store them:

- **new**: `updatedAt > heardAt`. An update came in that you haven't heard.
- **quiet**: state `open`, no linked thread running, and nobody has mentioned it for 24 hours or
  two calls. This is how a forgotten topic shows up.

### Colour jobs (v3)

The colours follow v3's existing rule. Cyan means live: the topic being talked about now, and the
new-update dot. Yellow means you: anything waiting on you. Warm white is a plain working or open
topic, red outlines a quiet one, and green ticks one that's done. Paper and T3 looks restyle
them through the same tokens.

## Who creates and updates topics

**The brain does, with a tag in its reply.** The tag is never spoken and has the same attribute
style as `[card …]`. One tag works as an upsert: if the id is new, the topic is created;
otherwise the topic is updated with the fields given.

```
[topic id="stt-accuracy" title="Speech-to-text accuracy" state=working waiting="a worker"
       summary="Second model is being tested" context="lalala repo, browserSpeech; goal: kids 5–9"]
[topic id="stt-accuracy" state=waiting-you waiting="you: pick a model" summary="Model B wins by 4 points"]
[topic done id="stt-accuracy"]
[topic drop id="voice-pick"]
```

- `[topic …]` is a different tag from `[new topic]`, which keeps its job of marking an outside
  result. The parser in `audioTags.ts` style matches `[topic ` and `[topic done|drop ` only.
- A reply that carries a topic's tag makes it the one being talked about while that reply plays.
  When it plays to the end, `heardAt` is set (the same heard mark the inbox uses,
  `heardEvent.ts`).
- Tags also work in a silent `"..."` reply. The brain often learns a thread id only after
  `delegate_task` returns, and that's when it links it: `... [topic id="x" thread="<id>"]`.
- If a new topic would get the same title as an open one, the app merges it into that one. The
  brain gets told in the next line.

**The app does three things on its own, without depending on the brain:**

1. **Thread links.** A thread started from the brain thread during a turn gets linked to that
   turn's topic, i.e. the topic carried by the last tag. A `thread=` tag overrides this.
2. **Updates.** When an away-inbox item arrives from a linked thread (`InboxItem.threadId`), it
   attaches to that topic, updates `updatedAt`, and turns on the topic's new dot right away,
   before the brain has spoken. That covers "I can see an update came in" even while the
   result is still held (`topicHold.ts`).
3. **Heard.** The topic's new dot goes out when its inbox item is heard.

## What the brain reads

Like the inbox, the topics come as a line in front of the canvas tag (`brief.ts`), but not on every
message (Tim, 15 Dec: "horrible for the context"). It goes out only when the list changed since the
last one sent (a new topic, a state or summary change), when the user's words name a topic ("what
about 3", "3 is done", "drop 4", the word topic, "what did we forget", a topic's title or slug:
`wordsNameTopics` in `topics/model.ts`), or on the first message of a call. Otherwise the brain
works from the last line it saw. Up to 10 topics, each at most 120 characters, ordered: waiting
on you, new, working, quiet, open.

```
[topics: 5 open · 3 voice-pick "Pick a voice" waiting you: pick one of two · 4 release-notes "Release notes" new: draft ready · 1 stt-accuracy "Speech-to-text accuracy" working (worker) · 5 battery "Laptop battery check" quiet 2d · 2 card-layout "Card layout fix" open]
```

On request, the brain reads a topic's `context` and history through a route next to the inbox's
(`{topics}` in the prompt, like `{inbox}`). This is what makes a new brain thread (after a
rotation or a compaction) start with the whole picture.

A short section of brain prompt, `brain-topics.md`, added only when the lab is on:

- Give every new thing the user brings up a topic tag the first time it comes up. Don't tag small
  talk or one-off questions answered on the spot.
- Keep titles short and concrete. Write `context` for your future self: where it lives, who
  owns it, what has been decided.
- Mark a topic done only when the user says it is or a result proves it. Never guess.

## Done and archive

`done` and `dropped` topics stay on the call rail with a green tick (or struck out) until that
call ends. Then they move to the **Done** fold on the card, which shows today's done topics.
After 14 days they are deleted. Their number frees up once they're archived, so the numbers you
say stay small. "What did we finish today" reads the fold.

## Across calls and devices

Topics are stored in the same place as the away inbox. The app's server keeps a JSON file next to
the inbox (`/__lalala/t3/topics`, handled in `vite/t3bridge.mjs`). On lalala.talk, the tab's
harness keeps them (`harness.topics`, next to `harness.inbox`). A phone paired with the computer
reads the computer's list, so it is the same list on every device that talks to that brain.
Nothing goes anywhere else. When a call starts, the rail and the brain's first line both say what
changed since the last call.

## Voice commands

The brain handles all of these. It has the numbers from the topics line. The app only helps with
timing, so that results held for a topic play in topic order.

| Say | What happens |
| --- | --- |
| "what about 3" / "where are we on voices" | One reply about topic 3, using its summary plus a quick `t3_thread_read` of its linked thread |
| "update on all" / "go through the topics" | One topic per reply (works with One thing at a time): waiting on you first, then new, working, quiet. The rail shows "2 / 5". "Next" moves on, "stop" ends it |
| "what did we forget" | The quiet topics, one at a time |
| "3 is done" / "close 3" | `[topic done id=…]` |
| "drop 4" / "forget the battery thing" | `[topic drop id=…]` |
| "new topic: …" | Creates one even mid-topic |
| "rename 2 to …" | Updates the title |
| "show topics" | `[focus: topics]` |
| "show me 3" | `[focus: topics#voice-pick]` |

"Update on all" uses the same "asks for what's waiting" check as `oneThing.ts`
(`asksForUpdates`), so held results that belong to topics play straight after the answer, in
the order of the walk-through.

## Where you see them

**In the call** (mockups 1 and 3): HUD chips under the top bar, wrapping onto at most three
rows, with a "+N" chip for the rest. A line above them counts what needs you, what's new and
what's quiet. Each chip shows its number, a short title and one state glyph. The topic being
talked about now is filled cyan. Above the caption, a small label in Oxanium caps says which
topic the sentence you're hearing belongs to, e.g. `03 · PICK A VOICE`. Tapping a chip opens a
small sheet with the summary, what it waits on, and links. Its **Ask** button sends "what about
3". The rail never moves the wave or the caption.

**On the canvas** (mockup 2): a built-in `topics` card, like `todo` but fed straight from the
store with no `data.json`. When the lab is turned on, the app places it once. Rows are grouped
the same way as the brain's line. A tapped row expands to show the summary, waiting-on, linked
threads (each opens in T3) and the last few changes, plus Ask, Done and Drop. The Done fold is
at the bottom.

**In the chat**: nothing new at first. A topic chip on replies could come later.

## Build order (when it's a go)

1. Store, tags and the Labs switch: parse `[topic …]`, keep the JSON, add the brain line and
   `brain-topics.md`. Test with scripts like `scripts/one-thing`.
2. Call rail and the label over the caption.
3. `topics` canvas card.
4. Auto-links: child threads, inbox items, heard marks.
5. Ordering for "update on all" with the held results.

## Open choices

- Numbers or letters as the spoken handle. Numbers are easier for speech-to-text.
- Rail at the top under the bar, or just above End and Mute.
- When to clear done topics: at the end of the call (as drafted) or as soon as they're heard.
