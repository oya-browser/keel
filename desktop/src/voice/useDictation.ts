// The desktop composer's dictation: one listen at a time, written into the lane's draft, ended by
// every way out — the mic again, typing, Esc, Send, or the composer going away with its lane.
import { useEffect, useRef, useState } from "react";
import { available, said, start, type Listening } from "./dictation";

/** What the composer draws and calls; `supported` false means no button at all. */
export interface Dictation {
  supported: boolean;
  listening: boolean;
  /** Why the last listen ended badly, for the line above the box; cleared by the next listen. */
  message?: string;
  toggle(): void;
  /** The box's placeholder: "Listening…" while it listens. */
  placeholder(idle: string): string;
  /** A key in the box while listening: typing ends the listen and drops what is still on its way,
   *  so a late result cannot write over the key; Esc keeps it, and is spent before it can stop
   *  the turn. True when the key was Esc. */
  key(e: { key: string; preventDefault(): void }): boolean;
  stop(): void;
  abort(): void;
}

export function useDictation(draft: () => string, write: (text: string) => void): Dictation {
  const [supported] = useState(() => available());
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState<string>();
  const current = useRef<Listening | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const begin = () => {
    setMessage(undefined);
    current.current = start({
      base: draft(),
      onText: write,
      onEnd: (why) => { current.current = undefined; setListening(false); setMessage(said(why)); },
    });
    setListening(!!current.current);
    if (!current.current) setMessage(said("failed"));
  };
  return {
    supported,
    listening,
    message,
    toggle: () => (current.current ? current.current.stop() : begin()),
    placeholder: (idle) => (listening ? "Listening…" : idle),
    key: (e) => {
      if (!current.current || (e.key !== "Escape" && e.key.length !== 1)) return false;
      if (e.key !== "Escape") {
        current.current.abort();
        return false;
      }
      current.current.stop();
      e.preventDefault();
      return true;
    },
    stop: () => current.current?.stop(),
    abort: () => current.current?.abort(),
  };
}
