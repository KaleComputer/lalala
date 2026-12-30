import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import {
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { VoiceFileRef } from "../VoiceInput";
import {
  addDraftFile,
  addDraftImage,
  clearDraft,
  draftItems,
  draftText,
  flushDraftText,
  noteDraftText,
  type DraftItem,
  removeDraftItem,
  restoreDraftItems,
  setDraftProblemSink,
  subscribeDraft,
} from "./composerDraft";
import { AttachmentThumb } from "./AttachmentThumb";
import { Icon } from "./Icon";
import type { LightboxPictures } from "./Lightbox";
import { RecordingWave } from "./RecordingWave";
import { rememberSentImages } from "./imageCache";
import { getReplyTo, setReplyTo, useReplyTo, withReply } from "./stores";

const isImage = (file: File) => file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name);
const MAX_FILE_MB = PROVIDER_SEND_TURN_MAX_FILE_BYTES / 1024 / 1024;
/** How an added picture or file shows in the words: only its name, where it was added. */
const attachmentName = (kind: "image" | "file", name: string) =>
  `[${kind}: ${name || (kind === "image" ? "picture" : "file")}]`;

// Empty, one compact row (+, the words, mic, send). From the first character a card: three lines of
// words (this field height) over a fixed row of buttons, growing upward a line at a time after that.
const BASE_HEIGHT = 80;
// A phone's Enter makes a new line (its send is the button); a keyboard's sends, Shift+Enter breaks.
const coarse = () => window.matchMedia("(pointer: coarse)").matches;

/** O(1) fast check for non-whitespace text without allocating a trimmed copy of long drafts. */
function hasNonWhitespace(value: string): boolean {
  const len = value.length;
  if (len === 0) return false;
  const c0 = value.charCodeAt(0);
  if (c0 > 32 && c0 < 127) return true;
  const c1 = value.charCodeAt(len - 1);
  if (c1 > 32 && c1 < 127) return true;
  return /\S/.test(value);
}

let sharedMeasureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (sharedMeasureCtx !== undefined) return sharedMeasureCtx;
  if (typeof document === "undefined") {
    sharedMeasureCtx = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  sharedMeasureCtx = canvas.getContext("2d");
  return sharedMeasureCtx;
}

/** Files dropped anywhere on the chat land here (the chat calls it). */
export type AddFiles = (files: ReadonlyArray<File>) => void;

/**
 * The chat's one field: a card whose words grow with the text to about 40% of the screen, then
 * scrolls. Completely isolated from React during typing (native DOM listeners, direct send-button
 * DOM sync, strict CSS containment, cached canvas text measurement) so every keystroke runs with
 * zero React renders and zero DOM layout reads on the hot path. The draft (words, pictures, files)
 * lives in composerDraft, so it outlasts this component, a reload and a crash until it is sent.
 */
export const Composer = memo(function Composer(props: {
  /** `spoken`: sent straight from the mic, so it goes into a running turn instead of behind it. */
  readonly onSend: (
    text: string,
    images: ReadonlyArray<File>,
    files: ReadonlyArray<VoiceFileRef>,
    spoken?: boolean,
  ) => boolean;
  /** T3 takes files (the app); without it, pictures only. */
  readonly canUpload: boolean;
  readonly addRef: (add: AddFiles | null) => void;
  /** A tap on a waiting picture shows it full size (the chat's viewer). */
  readonly onOpenPictures?: (pictures: LightboxPictures) => void;
}) {
  const picked = useSyncExternalStore(subscribeDraft, draftItems, draftItems);
  // The message being replied to (the chat's message menu): a quote over the box, sent before the words.
  const reply = useReplyTo();
  const [problem, setProblem] = useState<string | null>(null);
  // The mic: words spoken into the field (a tap starts, the next tap ends), never a call.
  const [mic, setMic] = useState<"off" | "starting" | "listening" | "hearing">("off");
  const dictationRef = useRef<import("./dictation").Dictation | null>(null);
  // The recording's loudness, for its waveform (set while the mic records).
  const [level, setLevel] = useState<(() => number) | null>(null);
  const recording = mic === "listening" || mic === "hearing";
  const recordingRef = useRef(false);
  recordingRef.current = mic === "listening";
  const formRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const sendBtnRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const hasTextRef = useRef(false);
  const filledRef = useRef(false);
  const grownRef = useRef(false);
  const atMaxRef = useRef(false);
  const curHeightRef = useRef(BASE_HEIGHT);
  const lastLenRef = useRef(0);
  const segStartRef = useRef(0);
  const composingRef = useRef(false);

  const metricsRef = useRef({
    singleWidth: 260,
    grownWidth: 320,
    safeSingleCols: 22,
    safeGrownCols: 28,
    lineHeight: 22,
    maxHeight: 320,
    font: '400 16px "Geist", ui-sans-serif, system-ui, -apple-system, sans-serif',
  });

  const pickedRef = useRef(picked);
  pickedRef.current = picked;

  // A file still uploading or a picture still being made small holds the send.
  const uploading = picked.some((item) =>
    item.kind === "image" ? item.preparing : item.ref === null && item.error === null,
  );
  const hasReadyAttachment = picked.some((item) => (item.kind === "image" ? !item.preparing : item.ref !== null));
  const attachmentStateRef = useRef({ uploading, hasReadyAttachment });
  attachmentStateRef.current = { uploading, hasReadyAttachment };

  const syncSendButton = () => {
    const btn = sendBtnRef.current;
    if (!btn) return;
    const { uploading: busy, hasReadyAttachment: hasAtt } = attachmentStateRef.current;
    const ready = (!busy && (hasTextRef.current || hasAtt)) || recordingRef.current;
    if (btn.disabled === ready) btn.disabled = !ready;
    btn.toggleAttribute("data-ready", ready);
  };

  // Sync send button & `data-grown` whenever attachments or problem state change (never runs during typing).
  useLayoutEffect(() => {
    formRef.current?.toggleAttribute("data-grown", grownRef.current || picked.length > 0);
    syncSendButton();
  }, [picked.length, uploading, hasReadyAttachment, problem, mic]);

  const measureWidth = (text: string): number => {
    const ctx = getMeasureCtx();
    if (!ctx) return text.length * 10;
    const m = metricsRef.current;
    if (ctx.font !== m.font) ctx.font = m.font;
    return ctx.measureText(text).width;
  };

  const applyGrownHeight = (field: HTMLTextAreaElement, shrink: boolean) => {
    const maxH = metricsRef.current.maxHeight;
    let sh: number;
    if (shrink) {
      const prevScroll = field.scrollTop;
      field.style.height = `${BASE_HEIGHT}px`;
      sh = field.scrollHeight;
      const nextH = Math.min(maxH, Math.max(BASE_HEIGHT, sh));
      curHeightRef.current = nextH;
      atMaxRef.current = sh >= maxH;
      field.style.height = `${nextH}px`;
      if (prevScroll > 0) field.scrollTop = prevScroll;
      return;
    }
    sh = field.scrollHeight;
    if (sh > curHeightRef.current) {
      const nextH = Math.min(maxH, Math.max(BASE_HEIGHT, sh));
      curHeightRef.current = nextH;
      atMaxRef.current = sh >= maxH;
      field.style.height = `${nextH}px`;
    } else if (curHeightRef.current >= maxH) {
      atMaxRef.current = true;
    }
  };

  const syncField = (field: HTMLTextAreaElement) => {
    if (composingRef.current) return;
    const value = field.value;
    const len = value.length;
    const prevLen = lastLenRef.current;
    lastLenRef.current = len;

    const nextFilled = len > 0;
    if (nextFilled !== filledRef.current) {
      filledRef.current = nextFilled;
      formRef.current?.toggleAttribute("data-filled", nextFilled);
    }

    const nextHasText = hasNonWhitespace(value);
    if (nextHasText !== hasTextRef.current) {
      hasTextRef.current = nextHasText;
      syncSendButton();
    }

    if (len === 0) {
      grownRef.current = false;
      atMaxRef.current = false;
      curHeightRef.current = BASE_HEIGHT;
      segStartRef.current = 0;
      if (field.style.height !== "") field.style.height = "";
      formRef.current?.toggleAttribute("data-grown", pickedRef.current.length > 0);
      return;
    }

    const m = metricsRef.current;

    // 1. Single-line fast path: zero DOM reads, zero DOM writes while safely under one line.
    if (!grownRef.current) {
      const appendedOne = len === prevLen + 1;
      if (appendedOne) {
        const ch = value.charCodeAt(len - 1);
        if (ch !== 10 && len <= m.safeSingleCols) return;
        if (ch !== 10 && measureWidth(value) < m.singleWidth - 6) return;
      } else {
        if (len <= m.safeSingleCols && !value.includes("\n")) return;
        if (!value.includes("\n") && measureWidth(value) < m.singleWidth - 6) return;
      }
      grownRef.current = true;
      formRef.current?.toggleAttribute("data-grown", true);
      segStartRef.current = value.lastIndexOf("\n") + 1;
      applyGrownHeight(field, false);
      return;
    }

    // 2. Capped at 40% viewport height: typing forward is 100% zero DOM reads/writes forever.
    if (atMaxRef.current) {
      if (len >= prevLen) return;
      const maxLines = Math.ceil(m.maxHeight / m.lineHeight);
      const minCols = Math.max(12, Math.floor(m.grownWidth / 10));
      if (len > maxLines * minCols * 1.35) return;
      applyGrownHeight(field, true);
      segStartRef.current = value.lastIndexOf("\n") + 1;
      return;
    }

    // 3. Multi-line growing (< maxHeight): only touch DOM layout near an actual line wrap, newline, or deletion.
    if (len === prevLen + 1) {
      const ch = value.charCodeAt(len - 1);
      if (ch === 10) {
        segStartRef.current = len;
        applyGrownHeight(field, false);
        return;
      }
      if (field.selectionStart === len) {
        if (len - segStartRef.current <= m.safeGrownCols) return;
        const seg = value.slice(segStartRef.current);
        if (measureWidth(seg) < m.grownWidth - 18) return;
        const prevH = curHeightRef.current;
        applyGrownHeight(field, false);
        if (curHeightRef.current > prevH) {
          const lastSpace = value.lastIndexOf(" ");
          segStartRef.current = lastSpace > segStartRef.current ? lastSpace + 1 : len;
        }
        return;
      }
      applyGrownHeight(field, false);
      return;
    }

    if (len > prevLen) {
      segStartRef.current = value.lastIndexOf("\n") + 1;
      applyGrownHeight(field, false);
      return;
    }

    // Deletion/cut: shrink smoothly if lines were removed.
    applyGrownHeight(field, true);
    segStartRef.current = value.lastIndexOf("\n") + 1;
  };

  // Measure cached geometry once on mount and on container/viewport resize (never per keystroke).
  useLayoutEffect(() => {
    const box = boxRef.current;
    const field = fieldRef.current;
    if (!box || !field) return;
    const updateMetrics = () => {
      const style = getComputedStyle(field);
      const fontSize = Number.parseFloat(style.fontSize) || 16;
      const lineHeight = Number.parseFloat(style.lineHeight) || 22;
      const fontFamily = style.fontFamily || "ui-sans-serif, system-ui, -apple-system, sans-serif";
      // The field's own width less its padding: it spans the card over the button row, so one width
      // holds for the single line and the grown card.
      const fieldWidth = field.clientWidth || Math.max(160, window.innerWidth - 170);
      const padX = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      const singleWidth = Math.max(60, fieldWidth - padX);
      const grownWidth = singleWidth;
      const vvH = window.visualViewport?.height;
      const vh = typeof vvH === "number" && vvH > 0 ? vvH : window.innerHeight;
      const kbdOpen = window.innerHeight - vh > 100;
      // A whole number of lines (plus the field's 14px padding), so its last step is a line too.
      const capped = kbdOpen ? Math.max(96, Math.floor(vh * 0.32)) : Math.max(120, Math.floor(vh * 0.4));
      const maxHeight = 14 + Math.floor((capped - 14) / lineHeight) * lineHeight;
      metricsRef.current = {
        singleWidth,
        grownWidth,
        safeSingleCols: Math.max(10, Math.floor(singleWidth / (fontSize * 0.72))),
        safeGrownCols: Math.max(14, Math.floor(grownWidth / (fontSize * 0.72))),
        lineHeight,
        maxHeight,
        font: `400 ${fontSize}px ${fontFamily}`,
      };
      if (grownRef.current && field.value.length > 0) {
        applyGrownHeight(field, true);
      }
    };
    updateMetrics();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(updateMetrics) : null;
    ro?.observe(box);
    ro?.observe(field);
    const vv = window.visualViewport;
    window.addEventListener("resize", updateMetrics, { passive: true });
    vv?.addEventListener("resize", updateMetrics, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateMetrics);
      vv?.removeEventListener("resize", updateMetrics);
    };
  }, []);

  // Puts the unsent words back (after a tab switch, a reload or a crash), once metrics are known.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    const words = draftText();
    if (!field || words === "" || field.value !== "") return;
    field.value = words;
    syncField(field);
  }, []);

  /** The words get only an added picture's or file's name, where the cursor is (else at the end). */
  const insertName = (name: string) => {
    const field = fieldRef.current;
    if (!field) return;
    const focused = document.activeElement === field;
    const start = focused ? field.selectionStart : field.value.length;
    const end = focused ? field.selectionEnd : field.value.length;
    const before = field.value.slice(0, start);
    const space = before === "" || /\s$/.test(before) ? "" : " ";
    field.setRangeText(`${space}${name} `, start, end, "end");
    noteDraftText(field.value);
    syncField(field);
  };
  /** Removing a picture or file takes its name out of the words too. */
  const removeItem = (item: DraftItem) => {
    removeDraftItem(item.id);
    removeName(attachmentName(item.kind, item.kind === "image" ? item.source.name : item.name));
  };
  const removeName = (name: string) => {
    const field = fieldRef.current;
    if (!field) return;
    const at = field.value.indexOf(name);
    if (at < 0) return;
    const after = field.value.slice(at + name.length).startsWith(" ") ? 1 : 0;
    field.setRangeText("", at, at + name.length + after, "end");
    noteDraftText(field.value);
    syncField(field);
  };

  const add = (incoming: ReadonlyArray<File>) => {
    if (incoming.length === 0) return;
    setProblem(null);
    for (const file of incoming) {
      if (!isImage(file)) {
        if (!props.canUpload) setProblem("Pictures only here");
        else if (file.size === 0) setProblem("Empty file");
        else if (file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) setProblem(`File too large (${MAX_FILE_MB} MB max)`);
        else {
          addDraftFile(file);
          insertName(attachmentName("file", file.name));
        }
        continue;
      }
      // Its tile shows the picture as dropped at once; it is made small for the send (HEIC too) in
      // the background, by code that loads with the first picture (Tim, 9 Dec: waiting for that
      // first held a dropped screenshot back up to 2 s).
      let failure: string | null = null;
      const added = addDraftImage(file, async (source) => {
        const { prepareImageForAttachment } = await import("~/lib/imageCompression");
        const result = await prepareImageForAttachment(source, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
        if (result.ok) return result.file;
        failure = result.reason === "unreadable" ? "Not a readable image" : "Image too large";
        return null;
      });
      const name = attachmentName("image", file.name);
      insertName(name);
      void added.then((ok) => {
        if (ok) return;
        setProblem(failure ?? "Not a readable image");
        removeName(name);
      });
    }
    fieldRef.current?.focus({ preventScroll: true });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a chosen reply puts the cursor in the field (DOM focus)
  useEffect(() => {
    if (reply !== null) fieldRef.current?.focus({ preventScroll: true });
  }, [reply]);
  const addFromOutside = useEffectEvent((incoming: ReadonlyArray<File>) => void add(incoming));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the chat (drops on the list) this field's add
  useEffect(() => {
    props.addRef((incoming) => addFromOutside(incoming));
    return () => props.addRef(null);
  }, [props.addRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the draft outlives Chat: uploads keep running, the words are written as it unmounts
  useEffect(() => {
    setDraftProblemSink(setProblem);
    void restoreDraftItems();
    return () => {
      setDraftProblemSink(null);
      flushDraftText();
    };
  }, []);

  /**
   * Spoken words go in at the cursor, like an added picture's name: the words around it are kept when
   * the recording starts, and the words so far (partials) and then the final ones go between them.
   */
  const aroundRef = useRef<{ before: string; after: string } | null>(null);
  const keepAround = () => {
    const field = fieldRef.current;
    if (!field) return;
    const focused = document.activeElement === field;
    const start = focused ? field.selectionStart : field.value.length;
    const end = focused ? field.selectionEnd : field.value.length;
    aroundRef.current = { before: field.value.slice(0, start), after: field.value.slice(end) };
  };
  /** Puts `words` between the kept words (none: back to how the field was); `done` keeps the draft. */
  const showWords = (words: string, done: boolean) => {
    const field = fieldRef.current;
    const around = aroundRef.current;
    if (!field || !around) return;
    const space = words === "" || around.before === "" || /\s$/.test(around.before) ? "" : " ";
    const head = `${around.before}${space}${words}`;
    field.value = `${head}${around.after}`;
    field.setSelectionRange(head.length, head.length);
    if (done) {
      aroundRef.current = null;
      noteDraftText(field.value);
    }
    syncField(field);
    // The newest words stay in view while they grow past the field's height.
    if (!done) field.scrollTop = field.scrollHeight;
  };
  const onPartial = useEffectEvent((words: string) => {
    if (dictationRef.current !== null) showWords(words, false);
  });
  /** Ends the recording and writes its words down; true when there were words. */
  const finishMic = async (): Promise<boolean> => {
    const dictation = dictationRef.current;
    dictationRef.current = null;
    if (!dictation) {
      setMic("off");
      return false;
    }
    setMic("hearing");
    let words = "";
    try {
      words = await dictation.stop();
      if (words === "") setProblem("Heard nothing");
    } catch {
      setProblem("Couldn't hear that, try again");
    }
    showWords(words, true);
    setLevel(null);
    setMic("off");
    if (words !== "") fieldRef.current?.focus({ preventScroll: true });
    return words !== "";
  };
  const cancelMic = () => {
    const dictation = dictationRef.current;
    dictationRef.current = null;
    dictation?.cancel();
    showWords("", true);
    setLevel(null);
    setMic("off");
  };
  const toggleMic = async () => {
    if (mic === "starting" || mic === "hearing") return;
    setProblem(null);
    if (mic === "listening") {
      await finishMic();
      return;
    }
    setMic("starting");
    try {
      const { startDictation } = await import("./dictation");
      const dictation = await startDictation((words) => onPartial(words));
      keepAround();
      dictationRef.current = dictation;
      setLevel(() => dictation.level);
      setMic("listening");
    } catch {
      setProblem("No microphone");
      setMic("off");
    }
  };
  /** Send while recording: the recording's words first, then the message with them. */
  const sendSpoken = async () => {
    if (mic !== "listening") return;
    setProblem(null);
    if (await finishMic()) submit(true);
  };
  const keyDuringMic = useEffectEvent((key: "Enter" | "Escape") => {
    if (key === "Enter") void sendSpoken();
    else if (mic === "listening") cancelMic();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a recording still open when the chat goes is dropped (frees the mic)
  useEffect(
    () => () => {
      dictationRef.current?.cancel();
      dictationRef.current = null;
    },
    [],
  );

  const submit = useEffectEvent((spoken = false) => {
    const { uploading: busy, hasReadyAttachment: hasAtt } = attachmentStateRef.current;
    if (busy || (!hasTextRef.current && !hasAtt)) return;
    const field = fieldRef.current;
    const text = field?.value.trim() ?? "";
    const curPicked = pickedRef.current;
    const curImages = curPicked.flatMap((item) => (item.kind === "image" ? [item.file] : []));
    const curFiles = curPicked.flatMap((item) => (item.kind === "file" && item.ref !== null ? [item.ref] : []));
    // Keep decoded blob URLs warm across the pending -> confirmed server message transition.
    if (curImages.length > 0) rememberSentImages(curImages);
    const ok = props.onSend(withReply(text, getReplyTo()), curImages, curFiles, spoken);
    if (!ok) {
      setProblem("Not sent");
      return;
    }
    clearDraft();
    setReplyTo(null);
    if (field) {
      field.value = "";
      if (field.style.height !== "") field.style.height = "";
    }
    hasTextRef.current = false;
    filledRef.current = false;
    grownRef.current = false;
    atMaxRef.current = false;
    curHeightRef.current = BASE_HEIGHT;
    lastLenRef.current = 0;
    segStartRef.current = 0;
    formRef.current?.toggleAttribute("data-filled", false);
    formRef.current?.toggleAttribute("data-grown", false);
    syncSendButton();
    setProblem(null);
  });

  // Bind native DOM input/keyboard/IME/paste listeners directly to the textarea so keystrokes never
  // enter React's bubble SyntheticEvent dispatcher or trigger React renders.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds native DOM listeners on the uncontrolled textarea
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;

    const isShortcut = (event: KeyboardEvent) =>
      event.ctrlKey || event.altKey || event.metaKey || event.key === "Escape";

    const onInput = (event: Event) => {
      event.stopPropagation();
      noteDraftText(field.value);
      syncField(field);
    };
    const onStop = (event: Event) => {
      event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Recording: Enter sends the spoken words, Escape drops them.
      if (recordingRef.current && (event.key === "Enter" || event.key === "Escape")) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" || !coarse()) keyDuringMic(event.key);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !composingRef.current && !coarse()) {
        event.preventDefault();
        event.stopPropagation();
        submit();
        return;
      }
      if (!isShortcut(event)) event.stopPropagation();
    };
    const onKeyPass = (event: KeyboardEvent) => {
      if (!isShortcut(event)) event.stopPropagation();
    };
    const onCompStart = (event: Event) => {
      composingRef.current = true;
      if (!filledRef.current) {
        filledRef.current = true;
        formRef.current?.toggleAttribute("data-filled", true);
      }
      event.stopPropagation();
    };
    const onCompEnd = (event: Event) => {
      composingRef.current = false;
      event.stopPropagation();
      syncField(field);
    };
    const onPaste = (event: ClipboardEvent) => {
      const pasted = [...(event.clipboardData?.files ?? [])];
      if (pasted.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      addFromOutside(pasted);
    };

    field.addEventListener("input", onInput);
    field.addEventListener("beforeinput", onStop);
    field.addEventListener("keydown", onKeyDown);
    field.addEventListener("keypress", onKeyPass);
    field.addEventListener("keyup", onKeyPass);
    field.addEventListener("compositionstart", onCompStart);
    field.addEventListener("compositionend", onCompEnd);
    field.addEventListener("paste", onPaste);
    return () => {
      field.removeEventListener("input", onInput);
      field.removeEventListener("beforeinput", onStop);
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("keypress", onKeyPass);
      field.removeEventListener("keyup", onKeyPass);
      field.removeEventListener("compositionstart", onCompStart);
      field.removeEventListener("compositionend", onCompEnd);
      field.removeEventListener("paste", onPaste);
    };
  }, []);

  const openPicture = (id: string) => {
    const images = picked.filter((item) => item.kind === "image");
    const index = images.findIndex((item) => item.id === id);
    if (index < 0 || !props.onOpenPictures) return;
    props.onOpenPictures({
      pictures: images.map((item) => ({
        id: item.id,
        type: "image" as const,
        name: item.file.name || "picture",
        mimeType: item.file.type || "image/*",
        sizeBytes: item.file.size,
        url: item.url,
      })),
      index,
    });
  };

  return (
    <div
      ref={formRef}
      className="v3-composer"
      data-v3-composer=""
      data-recording={recording ? "" : undefined}
      role="group"
      aria-label="Message composer"
    >
      <div className="v3-composer-frame" data-v3-composer-frame="">
        {reply !== null ? (
          <div className="v3-reply" data-cut="" data-v3-reply="">
            <Icon name="reply" />
            <span>
              <b>{reply.who}</b> {reply.text}
            </span>
            <button type="button" aria-label="Drop the reply" title="Drop the reply" onClick={() => setReplyTo(null)}>
              <Icon name="x" />
            </button>
          </div>
        ) : null}
        {/* Pictures and files wait outside the box, at its top right; the words hold only their names. */}
        {picked.length > 0 ? (
          <div className="v3-atts" data-v3-attachments="">
            {picked.map((item) =>
              item.kind === "image" ? (
                <div
                  key={item.id}
                  className="v3-att"
                  data-cut=""
                  data-v3-attachment="image"
                  data-preparing={item.preparing ? "" : undefined}
                >
                  <button
                    type="button"
                    className="v3-att-open"
                    aria-label="Open the picture"
                    title="Open the picture"
                    onClick={() => openPicture(item.id)}
                  >
                    <AttachmentThumb file={item.source} url={item.url} />
                  </button>
                  <button
                    type="button"
                    className="v3-att-x"
                    aria-label="Remove picture"
                    onClick={() => removeItem(item)}
                  >
                    <Icon name="x" />
                  </button>
                </div>
              ) : (
                <div
                  key={item.id}
                  className="v3-att v3-att-file"
                  data-cut=""
                  data-v3-attachment="file"
                  data-failed={item.error === null ? undefined : ""}
                  title={item.name}
                >
                  <Icon name="file-text" size={18} />
                  <span>{item.name}</span>
                  {item.ref === null && item.error === null ? (
                    <i className="v3-att-progress" style={{ transform: `scaleX(${item.progress})` }} />
                  ) : null}
                  <button
                    type="button"
                    className="v3-att-x"
                    aria-label="Remove file"
                    onClick={() => removeItem(item)}
                  >
                    <Icon name="x" />
                  </button>
                </div>
              ),
            )}
          </div>
        ) : null}
        <div ref={boxRef} className="v3-composer-box" data-cut="" data-v3-composer-box="">
        {recording ? (
          <button
            type="button"
            className="v3-plus v3-mic-cancel"
            data-cut=""
            data-v3-mic-cancel=""
            aria-label="Drop the recording"
            title="Drop the recording"
            disabled={mic === "hearing"}
            onClick={cancelMic}
          >
            <Icon name="x" />
          </button>
        ) : (
          <button
            type="button"
            className="v3-plus"
            data-cut=""
            data-v3-plus=""
            aria-label="Attach pictures or files"
            title="Attach pictures or files"
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="plus" />
          </button>
        )}
        <textarea
          ref={fieldRef}
          className="v3-field"
          rows={1}
          aria-label="Message lalala"
          enterKeyHint="send"
          autoComplete="off"
          readOnly={recording}
          placeholder={recording ? "Listening…" : undefined}
        />
        {recording ? (
          <RecordingWave
            level={level}
            live={mic === "listening"}
            label={mic === "listening" ? "Done speaking" : "Writing down your words"}
            onTap={() => void toggleMic()}
          />
        ) : null}
        <button
          type="button"
          className="v3-mic"
          data-cut=""
          data-v3-mic=""
          data-state={mic}
          aria-label={mic === "listening" ? "Done speaking" : mic === "hearing" ? "Writing down your words" : "Speak your message"}
          title={mic === "listening" ? "Done speaking" : mic === "hearing" ? "Writing down your words" : "Speak your message"}
          aria-pressed={mic === "listening"}
          onClick={() => void toggleMic()}
        >
          {mic === "listening" ? (
            <i className="v3-stop" aria-hidden="true" />
          ) : (
            <Icon name={mic === "hearing" || mic === "starting" ? "loader-circle" : "mic"} />
          )}
        </button>
        <button
          ref={sendBtnRef}
          type="button"
          className="v3-send"
          data-cut=""
          aria-label="Send"
          title="Send"
          onClick={mic === "listening" ? () => void sendSpoken() : () => submit()}
        >
          <Icon name="arrow-up" />
        </button>
        {problem !== null && !recording ? (
          <p className="v3-problem" role="status">
            {problem}
          </p>
        ) : null}
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept={props.canUpload ? undefined : "image/*"}
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          event.target.value = "";
          void add(chosen);
        }}
      />
    </div>
  );
});
