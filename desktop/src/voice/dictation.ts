// Dictation: speech into a message box, on the platform's own recognizer, for the desktop and the
// phone alike (the phone's build imports this file and nothing else of the desktop's but the
// reducer). It writes text and never sends: Send is still the person's tap.

/** Why a dictation ended, which is what decides what the person is told. */
export type Ended = "done" | "nothing-heard" | "mic-denied" | "speech-denied" | "network" | "ceiling" | "failed";

/** A running dictation. `stop` keeps what was heard; `abort` drops a result still on its way,
 *  for Send and for leaving the lane — `stop` delivers a final result after the box was sent. */
export interface Listening { stop(): void; abort(): void }

/** Every wait ends: a recognizer that neither hears nor errors is ended here. */
const CEILING_MS = 60_000;

/** The slice of the Web Speech API this uses; WebKit has it prefixed. */
interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerClass = new () => Recognizer;

function recognizer(scope: object = globalThis): RecognizerClass | undefined {
  const s = scope as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass; isSecureContext?: boolean };
  // A plain-http page (the Wi-Fi pairing page) has the class and no microphone.
  if (s.isSecureContext === false) return undefined;
  return s.SpeechRecognition ?? s.webkitSpeechRecognition;
}

/** Whether this page can dictate at all. Where it cannot, no button is drawn. */
export function available(scope?: object): boolean {
  return !!recognizer(scope);
}

/** What each recognizer error means for the person; anything unnamed is a plain failure. */
const ERRORS: Record<string, Ended> = {
  "not-allowed": "mic-denied",
  "audio-capture": "mic-denied",
  "service-not-allowed": "speech-denied",
  "network": "network",
  "no-speech": "nothing-heard",
  "aborted": "done",
};

/** Listen, writing `base` plus what is heard into the box as it is heard — a guess replaced in
 *  place as the recognizer corrects it — until stopped, silent, refused or out of time. */
export function start(opts: { base: string; onText(text: string): void; onEnd(why: Ended): void; lang?: string; scope?: object }): Listening | undefined {
  const Class = recognizer(opts.scope);
  if (!Class) return undefined;
  const r = new Class();
  r.continuous = true;
  r.interimResults = true;
  r.lang = opts.lang ?? (typeof navigator === "object" ? navigator.language : "en-US");
  const joined = opts.base && !/\s$/.test(opts.base) ? `${opts.base} ` : opts.base;
  let heard = "", why: Ended | undefined, dropped = false, over = false;
  const end = (reason: Ended) => {
    if (over) return;
    over = true;
    clearTimeout(ceiling);
    opts.onEnd(reason);
  };
  r.onresult = (e) => {
    if (dropped) return;
    let finished = "", guess = "";
    for (let i = 0; i < e.results.length; i++) {
      const result = e.results[i];
      if (result.isFinal) finished += result[0].transcript;
      else guess += result[0].transcript;
    }
    heard = finished + guess;
    opts.onText(joined + heard.trimStart());
  };
  r.onerror = (e) => { why ??= ERRORS[e.error] ?? "failed"; };
  r.onend = () => end(why === "done" || !why ? (heard.trim() ? "done" : "nothing-heard") : why);
  const ceiling = setTimeout(() => { why ??= "ceiling"; r.stop(); setTimeout(() => end(why ?? "ceiling"), 1_000); }, CEILING_MS);
  try {
    r.start();
  } catch {
    end("failed");
    return undefined;
  }
  return {
    stop: () => r.stop(),
    abort: () => { dropped = true; end("done"); r.abort(); },
  };
}

/** One sentence for each way a dictation can end badly; `undefined` for an ordinary end. */
export function said(why: Ended): string | undefined {
  switch (why) {
    case "done": return undefined;
    case "nothing-heard": return "Didn’t catch anything.";
    case "mic-denied": return "Microphone is off for Oya Factory.";
    case "speech-denied": return "Speech recognition is off for Oya Factory.";
    case "network": return "Dictation couldn’t reach the speech service.";
    case "ceiling": return "Dictation stopped after a minute.";
    case "failed": return "Dictation stopped unexpectedly.";
  }
}
