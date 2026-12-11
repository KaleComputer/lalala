# Brains

Status: concept, nothing built. Mockup: [brains.png](brains/brains.png).

## The problem

Today one browser holds one brain. lalala.talk keeps everything in the tab's `localStorage`: one
T3 pairing (`lalala.t3.session`), one brain thread (`lalala.t3.thread`), one set of canvases
(`lalala:canvases`), the settings (`lalala:settings`). Topics and the away inbox are already keyed by
thread (`lalala:topics:<thread>`, `lalala:inbox:<thread>`), but canvases, cards and drafts are not.
Settings → Voice brain can point the call at another thread or project, but that is a re-point,
not a second brain: the canvases, the chat draft and the session stay the same.

Someone who uses lalala for work and for home on the same browser needs two brains whose history,
memory, topics and canvases never mix, and a way to see at a glance which one is listening.

## The word

**Brain.** lalala already calls the thread it talks to the brain, so a user learns nothing new: you
have one brain, and you can add more. Words we don't use, because they mean something else nearby:

- *environment*: T3 Code's word for a machine running T3.
- *project*: T3 Code's word for a folder its threads work in (a brain uses one, see below).
- *workspace*: T3's project root, and `LALALA_WORKSPACE_ROOT`.
- *profile*: the browser's own profiles.
- *space*, *room*: vague, and `VoiceRoom` is the call.

## What a brain is

A brain is four things with a name and a colour:

1. **Where it thinks**: one pairing with a T3 Code (its own session, its own entry in T3's
   Settings → Connections, labelled `lalala.talk · <name>`), so revoking one leaves the others.
2. **Its memory**: one T3 project. The brain's files live there (`cards/`, `.lalala/topics.json`,
   `.lalala/inbox.json`), and so does every worker thread it starts. **One project belongs to one
   brain**: a project another brain uses is greyed out in the picker. This is the line that keeps
   memories apart, since two brains in one folder would read each other's topics and cards.
3. **Its voice thread**: the T3 thread the call talks to, with its own history and model.
4. **What you see with it**: its canvases and layout, topics, away inbox, chat draft and outbox.

```ts
type Brain = {
  readonly id: string;        // "default", or a short random id
  readonly name: string;      // "Work", "Home"; the user's word
  readonly colour: string;    // the brain button, the call pill's icon, its square in the list
  readonly origin: string;    // the paired T3 Code's address
  readonly projectId: string; // its memory
  readonly threadId: string;  // its voice thread
};
```

Nothing is shared between brains: no "ask my other brain", no cross-brain topics, no copy of a
card from one to the other. Two brains can sit on the same T3 Code (different projects) or on
different computers.

## The default brain

Pairing for the first time makes the **default brain**, named "Brain" until the user renames it.
Someone with one brain never sees the brain button, a list or the plural: lalala looks exactly like today.
The default brain keeps today's storage keys as they are, so nothing moves and nothing is lost.

## A dedicated brain

**New** in the brain list (or Settings → Brains): a name, then the same pairing steps as Connection (this T3 Code
or another one), then a project (a new one is offered first, named after the brain) and a voice
thread in it. It opens on an empty canvas.

## Switching

- **One brain button, in the chat.** With two or more brains, the composer gets one more icon-only
  button, left of the +: the brain icon in the brain's colour, on the composer's cut corners like
  the + and the mic. It sits where you type, so you see who gets your words before you send them.
  Tapping it opens a list upward, in the Canvases list's look: each brain with its colour square,
  the open one lit, then New, Rename and Forget. Tapping a brain switches. Nothing is added to the
  top bar.
- **The call shows it too.** In a call the composer is out of sight, so the top bar's live call pill
  carries the same brain icon in the brain's colour, before the phone and the time. It is not a
  second switch: tapping the pill still goes back to the chat.
- **Never by voice.** "Switch to work" would put spoken words through the wrong brain first;
  switching is a tap only.
- **The call ends on a switch.** A call belongs to one brain. The other brain's away inbox keeps
  collecting while it is not on screen, and its updates wait for it.
- **One brain per tab.** The brain is in the address (`lalala.talk/?brain=<id>`), so a bookmark or
  a second tab opens a given brain. Only one tab holds the mic at a time, as today.

## Storage

lalala.talk stays a static site: brains live in the browser and in the user's own T3 Code, never on
a lalala server.

| What | Where | Per brain? |
| --- | --- | --- |
| The list of brains (no tokens) | `localStorage` `lalala:brains` | n/a |
| Session, thread, T3 address | `lalala:b:<id>:t3.session`, `…:t3.thread`, `…:t3.address` | yes |
| Canvases, layout, templates, cards seen | `lalala:b:<id>:canvases`, … | yes |
| Topics, away inbox, outbox, chat draft | `lalala:b:<id>:topics`, … | yes |
| Mic, speech models, volume, theme | `lalala:settings` (device-wide) | no: they belong to the device |
| History, cards, topics, inbox (source of truth) | the brain's T3 thread and project on the user's computer | yes |

The default brain (`id: "default"`) reads the un-prefixed keys it uses today. Every other brain
prefixes all of them with `lalala:b:<id>:`, through one helper that every store goes through, so a
new store can't forget it.

**More devices.** A phone joins a brain by pairing with the same T3 Code and picking the same
project; it catches up from the project's files and the thread, as a second device does today.

**Forgetting a brain** removes its keys from this browser and its session from T3. Its project and
threads stay in T3 Code untouched; picking that project again brings it all back.

**The app** (the local server) follows the same shape: the default brain stays at
`.lalala/canvas.json` and its settings route; others get `.lalala/brains/<id>/`.

## Not in this concept

Accounts, cloud sync, sharing a brain with another person, moving a topic between brains.
