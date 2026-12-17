// A fixed two-level keyboard for phones. No key sits in a scrolling or bouncing surface.
import { Icon } from "./icons";

const EXTRA: [label: string, name: string, said: string][] = [
  ["^C", "ctrl-c", "Control C"], ["←", "left", "Left"], ["↑", "up", "Up"],
  ["↓", "down", "Down"], ["→", "right", "Right"], ["Tab", "tab", "Tab"],
];
const DRAG_PX = 8;

/** Act on an intentional click only. A touch drag or cancellation cannot become a keystroke. */
export function pressed(act: () => void) {
  return {
    onPointerDown(event: PointerEvent) {
      event.preventDefault();
      const target = event.currentTarget as HTMLElement;
      target.dataset.start = [event.clientX, event.clientY].join(",");
      target.dataset.cancel = "";
    },
    onPointerMove(event: PointerEvent) {
      const data = (event.currentTarget as HTMLElement).dataset;
      if (!data.start) return;
      const [x, y] = data.start.split(",").map(Number);
      if (Math.hypot(x - event.clientX, y - event.clientY) >= DRAG_PX) data.cancel = "yes";
    },
    onPointerCancel(event: PointerEvent) { (event.currentTarget as HTMLElement).dataset.cancel = "yes"; },
    onClick(event: MouseEvent) {
      const data = (event.currentTarget as HTMLElement).dataset;
      const canceled = data.cancel;
      delete data.start;
      delete data.cancel;
      if (!canceled || !event.detail) act();
    },
    onContextMenu(event: MouseEvent) { event.preventDefault(); },
  };
}

interface Options {
  press(key: string): void; disabled: boolean; ctrl: boolean; setCtrl(on: boolean): void;
  focused: boolean; keyboard(show: boolean): void; photo(): void; more: boolean; expand(show: boolean): void;
}

/** Keep Photo, Keyboard, Ctrl, Esc, More and Enter fixed while making room for large arrows. */
export function Keys({ press, disabled, ctrl, setCtrl, focused, keyboard, photo, more, expand }: Options) {
  return (
    <div class="term-keys" role="toolbar" aria-label="Terminal keys">
      {more && <div class="term-extra">
        {EXTRA.map(([label, name, said]) => <button key={name} class="key" aria-label={said} disabled={disabled}
          {...pressed(() => press(name))}>{label}</button>)}
      </div>}
      <button class="key photo" aria-label="Attach a picture" disabled={disabled} {...pressed(photo)}><Icon name="photo" size={21} /></button>
      <button class="key keyboard" disabled={disabled} {...pressed(() => keyboard(!focused))}>
        {focused ? "Done" : <><span class="wide-key">Keyboard</span><span class="short-key">Type</span></>}
      </button>
      <button class="key" aria-pressed={ctrl} disabled={disabled} {...pressed(() => setCtrl(!ctrl))}>Ctrl</button>
      <button class="key" aria-label="Escape" disabled={disabled} {...pressed(() => press("esc"))}>Esc</button>
      <button class="key" aria-expanded={more} disabled={disabled} {...pressed(() => expand(!more))}>More</button>
      <button class="key enter" disabled={disabled} aria-label="Enter" {...pressed(() => press("enter"))}>Enter</button>
    </div>
  );
}
