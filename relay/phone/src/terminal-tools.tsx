// A local photo tray shares the terminal's writer. Selecting or cancelling a photo never
// sends a keystroke, and bytes or captions never enter the Chat outbox.
import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller, LaneInfo } from "./controller";
import type { terminalStream } from "./terminal-stream";
import { shrink } from "./attach";
import { Icon } from "./icons";
import { Keys } from "./keys";
import { Pictures, type Picture } from "./pictures";

interface Options {
  app: Controller;
  lane: LaneInfo;
  stream(): ReturnType<typeof terminalStream> | undefined;
  live: boolean;
  ready: boolean;
  ctrl: boolean;
  setCtrl(on: boolean): void;
  focused: boolean;
  keyboard(show: boolean): void;
  report(text: string): void;
}

/** Check the destination both before decoding and before uploading to a checkout. */
export function sameTerminal(app: Controller, lane: LaneInfo) {
  const { projects, open } = app.store.get();
  const info = projects?.find((p) => p.id === open?.project)?.lanes.find((l) => l.id === open?.lane);
  return !!info && info.id === lane.id && !info.elsewhere && info.interface === "terminal" &&
    info.agent === lane.agent && info.wt === lane.wt && (!lane.known || lane.session === info.session);
}

/** Serialize uploads so two photos cannot trade places while one takes longer to shrink. */
export function TerminalTools({ app, lane, stream, live, ready, ctrl, setCtrl, focused, keyboard, report }: Options) {
  const file = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const [more, expand] = useState(false);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [caption, write] = useState("");
  const [failed, retry] = useState<File[]>([]);
  const [uploading, upload] = useState(false);
  const [sending, submit] = useState(false);
  const [problem, explain] = useState("");
  const [uncertain, track] = useState<string>();
  const open = !!(pictures.length || uploading || failed.length || caption || problem);
  // A fresh CLI can acquire its first session while a photo decodes. Pin that session once known.
  const destination = useRef(lane);
  if (!destination.current.known && lane.known) destination.current = lane;
  const current = () => !!file.current && sameTerminal(app, destination.current);
  const add = async (files: File[]) => {
    if (!files.length || working.current || !current()) return;
    working.current = true;
    retry([]);
    explain("");
    upload(true);
    const remaining = files.slice();
    try {
      for (const source of files) {
        const bytes = await shrink(source);
        if (!current()) return;
        const saved = await app.attach(bytes, "photo.jpg");
        if (!current()) return;
        if (!saved) throw Error();
        setPictures((prev) => [...prev, { ...saved, bytes }]);
        remaining.shift();
      }
    } catch {
      retry(remaining);
      explain(app.store.get().open?.canRetry === false ? "Couldn’t verify this checkout. Retry when connected." :
        "Picture didn’t upload. Try again or remove it.");
    } finally {
      working.current = false;
      upload(false);
    }
  };
  const clear = () => {
    track(undefined);
    setPictures([]);
    write("");
    explain("");
    retry([]);
  };
  const send = async () => {
    if (working.current || uncertain || !ready || !live || !current() || !pictures.length || failed.length) return;
    working.current = true;
    submit(true);
    explain("");
    const files = pictures.map(({ path, name, mime }) => ({ path, name, mime }));
    try {
      const accepted = await stream()?.message(() => app.send(caption, files));
      if (!current()) return;
      if (accepted) {
        clear();
        report("Sent to terminal");
        return;
      }
      const state = app.store.get().open;
      const missed = state?.previews?.find((p) => p.unconfirmed && p.paths?.includes(files[0].path));
      track(missed?.id);
      explain(missed?.unconfirmed ?? state?.failed ?? "Couldn’t send. Check the terminal before trying again.");
    } finally {
      working.current = false;
      submit(false);
    }
  };
  const choose = () => {
    if (working.current) return;
    expand(false);
    keyboard(false);
    file.current?.click();
  };
  const awaiting = app.store.get().open?.previews?.some((p) => p.id === uncertain);
  useEffect(() => {
    // A transcript match and a manual dismissal both retire this preview.
    // Neither should generate a new success notice from a disappearing row.
    if (uncertain && !awaiting && current()) clear();
  }, [awaiting, uncertain]);
  return (
    <>
      <input ref={file} type="file" accept="image/*" multiple hidden aria-label="Choose terminal photos"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void add(files);
        }} />
      {!open ? live && <Keys press={(key) => stream()?.key(key)} disabled={!live} ctrl={ctrl} setCtrl={setCtrl}
        focused={focused} keyboard={keyboard} more={more} expand={expand} photo={choose} /> :
        <div class="term-photos" role="group" aria-label="Send pictures to terminal">
          <div class="photo-top">
            <Pictures pictures={pictures} adding={uploading} disabled={sending || uploading || !!uncertain}
              remove={(path) => setPictures(pictures.filter((p) => p.path !== path))} />
            <button class="link" disabled={sending || uploading} onClick={clear}>Cancel</button>
          </div>
          <div class="photo-info" role="status">
            <span>{uploading ? "Uploading…" : problem || "Adds to the current line and presses Enter."}</span>
            {!!failed.length && <>
              <button class="link" disabled={!live} onClick={() => void add(failed)}>Retry</button>
              <button class="link" onClick={() => { retry([]); explain(""); }}>Remove</button>
            </>}
          </div>
          <div class="compose-row">
            <button class="attach" aria-label="Add another picture" disabled={!live || sending || uploading || !!failed.length || !!uncertain} onClick={choose}><Icon name="photo" size={21} /></button>
            <textarea rows={1} aria-label="Photo caption" placeholder="Optional message" readOnly={sending || !!uncertain}
              value={caption} onInput={(e) => write(e.currentTarget.value)} />
            <button class="key enter" disabled={!pictures.length || !live || !ready || !!failed.length || uploading || sending || !!uncertain}
              onClick={() => void send()}>{sending ? "Sending…" : "Send"}</button>
          </div>
        </div>}
    </>
  );
}
