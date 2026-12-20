// Dictation in the phone's message box: the mic beside the photo button, on the shared
// recognizer (`desktop/src/voice/dictation.ts`). It writes the box and never sends.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useEffect, useRef, useState } from "preact/hooks";
import type { Turn } from "../../../desktop/src/reduce";
import { available, said, start, type Ended, type Listening } from "../../../desktop/src/voice/dictation";
import { Icon, Spinner } from "./icons";
import { canSpeak, hush, isSpeaking, latestReply, onReadAloud, readAloud, reading, setReadAloud, speak } from "./speak";

export interface Mic { supported: boolean; listening: boolean; ended?: Ended; toggle(): void; stop(): void; abort(): void }

/** One listen at a time, ended by the mic again, typing, Send, or the lane going away. */
export function useMic(text: () => string, write: (next: string) => void): Mic {
  const [supported] = useState(() => available());
  const [listening, setListening] = useState(false);
  const [ended, setEnded] = useState<Ended>();
  const current = useRef<Listening | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const begin = () => {
    setEnded(undefined);
    current.current = start({ base: text(), onText: write, onEnd: (why) => { current.current = undefined; setListening(false); setEnded(why); } });
    setListening(!!current.current);
  };
  return {
    supported, listening, ended,
    toggle: () => (current.current ? current.current.stop() : begin()),
    stop: () => current.current?.stop(),
    abort: () => current.current?.abort(),
  };
}

/** The mic button; not drawn where the page cannot dictate. */
export function MicButton({ mic, disabled }: { mic: Mic; disabled: boolean }) {
  if (!mic.supported) return null;
  return (
    <button class={`attach mic${mic.listening ? " listening" : ""}`} aria-pressed={mic.listening} aria-label={mic.listening ? "Stop dictating" : "Dictate"} disabled={disabled} onClick={mic.toggle}>
      <Icon name="mic" size={22} />
    </button>
  );
}

/** Why the last listen ended badly, with the way back. The browser page may not import the app's
 *  native code, so a refusal says where the switch is rather than offering a button to it. */
export function MicNote({ mic }: { mic: Mic }) {
  const words = mic.ended && said(mic.ended);
  if (!words) return null;
  const denied = mic.ended === "mic-denied" || mic.ended === "speech-denied";
  return (
    <p class="denied" role="status">
      {words}{denied ? " Turn it on in Settings, then try again." : ""} <button class="link" onClick={mic.toggle}>Try Again</button>
    </p>
  );
}

/** Subscribe before the stream can complete, even on the first frame of a lane. */
function useReadAloud() {
  const [, tick] = useState(0);
  useLayoutEffect(() => onReadAloud(() => tick((n) => n + 1)), []);
  return readAloud();
}

/** Keep the same accessible control on the live grid and in Chat. Retry runs directly
 * from the tap so a phone that declined automatic audio gets a user gesture. */
export function Speaking({ turns, title, children }: { turns: Turn[]; title: string; children: ComponentChildren }) {
  const enabled = useReadAloud() && canSpeak();
  const latest = enabled && latestReply(turns);
  const phase = reading();
  const busy = isSpeaking();
  const blocked = phase === "blocked" && latest;
  const label = busy ? "Stop reading" : "Read latest reply";
  const hint = phase === "starting" ? "Starting…" : busy ? "Reading…" : "";
  const toggle = () => busy ? hush() : latest && speak(latest);
  return <>
    <div class={enabled ? "bar-title audio" : "bar-title"}>
      <h1 class={blocked ? "sr" : ""} tabIndex={-1}>{title}</h1>
      <div aria-live="polite">
        {blocked ? <button class="read-help" onClick={toggle}>Couldn’t start audio. Tap to read.</button> :
          <p>{hint || children}</p>}
      </div>
    </div>
    {(latest || busy) && <button class={`attach listen ${phase}`} aria-label={label} title={label} onClick={toggle}>
      {phase === "starting" ? <Spinner /> : <Icon name="speaker" size={22} />}
    </button>}
  </>;
}

/** Keep the reason visible on phones without a speech engine. */
export function ThisPhone() {
  const on = useReadAloud();
  const available = canSpeak();
  return (
    <section class="group" aria-label="This phone">
      <label class="group-row">
        <span class="tile"><Icon name="speaker" size={18} /></span>
        <p class="notice-text"><b>Read replies aloud</b><span>{available ? "Automatically reads new replies in Chat and Terminal." : "Read aloud is unavailable on this phone."}</span></p>
        {available && <input type="checkbox" role="switch" class="switch-toggle" checked={on} onChange={(e) => setReadAloud((e.target as HTMLInputElement).checked)} />}
      </label>
    </section>
  );
}
