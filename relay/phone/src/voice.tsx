// Dictation in the phone's message box: the mic beside the photo button, on the shared
// recognizer (`desktop/src/voice/dictation.ts`). It writes the box and never sends.
import { useEffect, useRef, useState } from "preact/hooks";
import { available, said, start, type Ended, type Listening } from "../../../desktop/src/voice/dictation";
import { Icon } from "./icons";
import { canSpeak, hush, isSpeaking, onReadAloud, readAloud, setReadAloud } from "./speak";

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

/** Redraw on read-aloud's changes: the switch and the speaking pill. */
function useReadAloud(): { on: boolean; speaking: boolean } {
  const [, tick] = useState(0);
  useEffect(() => onReadAloud(() => tick((n) => n + 1)), []);
  return { on: readAloud(), speaking: isSpeaking() };
}

/** Above the composer while a reply is read: one tap stops it. */
export function Speaking() {
  const { speaking } = useReadAloud();
  if (!speaking) return null;
  return (
    <button class="speaking" aria-live="polite" onClick={hush}>
      <Icon name="speaker" size={16} />Reading the reply aloud · Tap to stop
    </button>
  );
}

/** The "This phone" group in Settings: the read-aloud switch, where the phone can speak. */
export function ThisPhone() {
  const { on } = useReadAloud();
  if (!canSpeak()) return null;
  return (
    <section class="group" aria-label="This phone">
      <label class="group-row">
        <span class="tile"><Icon name="speaker" size={18} /></span>
        <p class="notice-text"><b>Read replies aloud</b><span>Speaks a finished reply in the lane you’re looking at.</span></p>
        <input type="checkbox" role="switch" class="switch-toggle" checked={on} onChange={(e) => setReadAloud((e.target as HTMLInputElement).checked)} />
      </label>
    </section>
  );
}
