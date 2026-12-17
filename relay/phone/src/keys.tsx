// The keys a phone keyboard does not have, in a scrollable row with Keyboard and Enter
// pinned at the edges: pressed in the lane's own terminal on the computer. Ctrl is sticky: press it, then
// a letter on the keyboard.

/** What each key is called on the bar, and the name the computer knows it by. */
const KEYS: [label: string, name: string, said: string][] = [
  ["esc", "esc", "Escape"],
  ["tab", "tab", "Tab"],
  ["↑", "up", "Up"],
  ["↓", "down", "Down"],
  ["←", "left", "Left"],
  ["→", "right", "Right"],
  ["^C", "ctrl-c", "Control C"],
];

/** Keep keyboard focus, but wait for click so swiping the scrollable row never types a key. */
function pressed(act: () => void) {
  return {
    onPointerDown(event: PointerEvent) { event.preventDefault(); },
    onClick: act,
  };
}

/** Keep toolbar keys in the same order as the terminal's own keyboard stream. */
export function Keys({ press, disabled, ctrl, setCtrl, focused, keyboard }: {
  press(key: string): void; disabled: boolean; ctrl: boolean; setCtrl(on: boolean): void;
  focused: boolean; keyboard(show: boolean): void;
}) {
  return (
    <div class="term-keys" role="toolbar" aria-label="Terminal keys">
      <button class="key keyboard" disabled={disabled} {...pressed(() => keyboard(!focused))}>{focused ? "Done" : "Keyboard"}</button>
      <div class="keybar">
        <button class="key" aria-pressed={ctrl} disabled={disabled} {...pressed(() => setCtrl(!ctrl))}>ctrl</button>
        {KEYS.map(([label, name, said]) => <button key={name} class="key" aria-label={said} disabled={disabled} {...pressed(() => press(name))}>{label}</button>)}
      </div>
      <button class="key enter" disabled={disabled} aria-label="Enter" {...pressed(() => press("enter"))}>Enter</button>
    </div>
  );
}
