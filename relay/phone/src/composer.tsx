// The message field stays mounted while its actions and conversation load independently.
import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Pictures, type Picture } from "./pictures";
import { canSteer } from "./steer";
import { chatLoader } from "./chat-loader";
import { deferred } from "./deferred";
import { laneState, waiting, type Controller, type LaneInfo, type Open } from "./controller";
import { Icon } from "./icons";
import { MicNote, useMic } from "./voice";
import { composerTaps, MessageAction } from "./message-action";
import { beforeSend } from "./speak";
import { Waiting } from "./waiting";
import { awaitingChecks } from "./previews";
import { draftOptions, optionLabel, type ChatOptions } from "./chat-options";

const nextMessage = chatLoader("next-message", () => import("./next-message"));
const suggestions = chatLoader("suggestions", () => import("./suggestions"));
const NextMessage = deferred("options", () => nextMessage().then((m) => m.NextMessage));
const Suggestions = deferred("suggestions", () => suggestions().then((m) => m.Suggestions));

interface Props {
  open: Open; app: Controller; lane?: LaneInfo; chat: boolean; online: boolean; writable: boolean;
  check(): void;
  insert: RefObject<((words: string) => void) | null>;
}

/** What the empty field says, by the lane's state and the connection's. It names no agent:
 *  whether words can join a running turn is the computer's to say, and it says so if not. */
function placeholder(state: ReturnType<typeof laneState>, online: boolean, chat: boolean): string {
  if (!online) return "Write a draft";
  return state === "needs" ? "Answer the card above" : chat ? "Ask a question or describe a change…" : "Message";
}

/** The field, its pictures and its button. In a terminal lane the words are typed into the
 *  computer's terminal, and Stop is the key a person would press there. */
export function Composer({ open, app, online, chat, check, lane, writable, insert }: Props) {
  const saved = chat && lane ? draftOptions(app.drafts, open.scope, lane) : undefined;
  const [choice, choose] = useState(() => saved?.read());
  const [options, show] = useState(false);
  const [failedOptions, warn] = useState(false);
  const [caret, suggest] = useState<number>();
  const cache = useMemo<import("./suggestions").PathCache>(() => ({}), [open.treeRevision, online]);
  // Retiring the checkout also releases its in-flight read on the paired connection.
  useLayoutEffect(() => () => cache.current?.request.abort(), [cache]);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeOptions = () => {
    show(false);
    // A modal makes the rest of the page inert until the dialog unmounts.
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const select = (value?: ChatOptions) => {
    choose(value);
    warn(!saved?.write(value));
  };
  const [text, setText] = useState(() => chat ? app.drafts.read(open.scope) : "");
  const [unsaved, setUnsaved] = useState(false);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [taps] = useState(composerTaps);
  // A reopened composer can still show the draft of a request started on the previous visit.
  const resumedSend = useRef(chat && open.sending);
  useEffect(() => {
    if (open.sending || !resumedSend.current) return;
    resumedSend.current = false;
    setText(app.drafts.read(open.scope));
  }, [open.sending]);
  const [declined, decline] = useState("");
  const immediate = online && chat && !choice && declined !== text && canSteer(open, lane, text, pictures.length);
  const composed = !!text.trim() || pictures.length > 0;
  const deferred = chat && (!online || !!open.queued.length || (composed && open.view.running && !immediate));
  const write = (next: string) => {
    suggest(undefined);
    setText(next);
    decline("");
    setRefused("");
    if (chat) setUnsaved(!app.drafts.write(open.scope, next));
  };
  const mic = useMic(() => text, write);
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || CSS.supports("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text, composed, deferred, mic.listening, adding, open.sending]);
  useLayoutEffect(() => {
    insert.current = (words) => {
      if (open.sending) return;
      mic.abort();
      write(text ? `${text}\n${words}` : words);
      requestAnimationFrame(() => box.current?.focus());
    };
    return () => { insert.current = null; };
  });
  const send = async () => {
    if (!ready || !box.current || box.current.value !== text || !taps.begin()) return;
    mic.abort();
    beforeSend();
    setRefused("");
    const files = pictures.map(({ path, name, mime }) => ({ path, name, mime }));
    try {
      if (immediate) {
        const result = await app.steer(text);
        if (result === "declined") return decline(text);
        if (result === "blocked") return setRefused("Chat changed. Check your message and try again.");
      } else {
        const sent = chat ? app.queue(text, files, choice) : await app.send(text, files);
        if (!sent) {
          const current = app.store.get().open;
          if (!current?.failed && !current?.storageFailed && !current?.previews?.some((p) => p.unconfirmed))
            setRefused("Couldn’t send. Check the connection and try again.");
          return;
        }
      }
      if (!box.current) return;
      taps.sent();
      if (choice) select();
      setPictures([]);
      if (box.current.value === text) {
        if (immediate) setText("");
        else write("");
      }
    } finally {
      taps.end();
      box.current?.focus();
    }
  };
  const add = async (file: File | undefined) => {
    if (!file) return;
    setAdding(true);
    setRefused("");
    try {
      const { shrink } = await import("./attach");
      const bytes = await shrink(file);
      if (!box.current || app.store.get().open?.scope !== open.scope) return;
      const kept = await app.attach(bytes, "photo.jpg");
      if (kept) setPictures((now) => [...now, { ...kept, bytes }]);
      else if (box.current && !app.store.get().open?.failed) setRefused("Picture didn’t upload. Check the connection and try again.");
    } catch {
      setRefused("That file could not be read as a picture.");
    } finally {
      setAdding(false);
    }
  };
  const full = awaitingChecks(open.previews);
  const recovering = !chat && app.store.get().recovering?.has(open.scope);
  const ready = !recovering && !open.sending && !adding && !full && (online || (open.canQueue === true && !pictures.length)) && composed;
  const failure = recovering ? "Open the terminal before sending." : full ? "Check the terminal and dismiss a command before sending more." :
    open.failed ?? open.previews?.find((m) => m.unconfirmed)?.unconfirmed;
  return (
    <footer class="composer message-composer">
      {failure && <p class="failure" role="alert">{failure}{!chat && <button class="link" onClick={check}>Check terminal</button>}</p>}
      {(open.storageFailed || unsaved || failedOptions) && <p class="failure" role="alert">Couldn’t save on this phone.</p>}
      {refused && <p class="failure" role="alert">{refused}</p>}
      {open.view.error && !open.view.running && <p class="failure" role="alert">{open.view.error}</p>}
      <p class="sr" role="status">{open.sending ? "Sending…" : ""}</p>
      {chat && !text && app.drafts.legacy(open.lane) && (
        <div class="read-error">
          <span>Older draft found. Check this is the right chat.</span>
          <button class="link" onClick={() => {
            const saved = app.drafts.restore(open.scope, open.lane);
            if (saved) { setText(saved); box.current?.focus(); }
            else setUnsaved(true);
          }}>Restore</button>
        </div>
      )}
      {declined && <p class="queue-note" role="status">Couldn’t join this turn. {open.view.running ? "Queue it for the next one." : "Send as a new message."}</p>}
      {online && deferred && ready && !declined && <p class="queue-note">{open.queued.length ? "Follows earlier messages." : "Sends when this turn finishes."}</p>}
      <MicNote mic={mic} />
      <Waiting open={open} app={app} online={online} chat={chat} />
      <Pictures pictures={pictures} adding={adding} remove={(path) => setPictures((now) => now.filter((p) => p.path !== path))} />
      {!online && !open.canQueue && composed && <p class="queue-note" role="status">Reconnect to send this message.</p>}
      {!online && open.canQueue && <p class="queue-note">{pictures.length ? "Reconnect to send pictures." : "Sends when this lane is open and connected."}</p>}
      {writable && online && !options && !waiting(open).length && caret !== undefined &&
        <Suggestions key={open.treeRevision} app={app} cache={cache} wt={lane?.wt} commands={open.view.capabilities?.commands}
          field={box} caret={caret} text={text} write={write} dismiss={() => suggest(undefined)} />}
      {choice && <p class="queue-note">Next message · {optionLabel(choice)}</p>}
      <div class="message-field">
        <textarea
          ref={box} aria-label="Message" rows={1} value={text} readOnly={open.sending}
          placeholder={mic.listening ? "Listening…" : placeholder(laneState(undefined, undefined, open), online, chat)}
          onInput={(e) => {
            if (mic.listening && e.isTrusted) mic.abort();
            const field = e.currentTarget;
            write(field.value);
            const caret = field.selectionStart;
            if (!(e as InputEvent).isComposing && /(?:^|\s)[@/][^\s]*$/.test(field.value.slice(0, caret))) suggest(caret);
          }}
          onSelect={(e) => { if (e.currentTarget.selectionStart !== caret) suggest(undefined); }}
        />
        <div class="message-row">
          <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => { const input = e.currentTarget; void add(input.files?.[0]); input.value = ""; }} />
          <button class="attach" aria-label="Attach a picture" disabled={!online || recovering || adding || open.sending} onClick={() => picker.current?.click()}><Icon name="photo" size={22} /></button>
          {writable && <button class="options" ref={trigger} aria-label="Options" aria-haspopup="dialog" disabled={open.sending || mic.listening}
            onClick={() => { suggest(undefined); show(!options); }}><Icon name="adjust" size={16} />Options</button>}
          <MessageAction mic={{ ...mic, toggle: () => taps.dictate(mic) }} online={online} composed={composed} ready={ready} sending={open.sending}
            adding={adding} queue={deferred} send={() => void send()} />
        </div>
      </div>
      {options && writable && lane && <NextMessage lane={lane} models={open.view.capabilities?.models}
        current={choice} dismiss={closeOptions} choose={(value) => { select(value); closeOptions(); }} />}
    </footer>
  );
}
