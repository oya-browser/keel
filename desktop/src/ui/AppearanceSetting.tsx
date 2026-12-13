// Settings › Appearance: Dark, Light or System, and the window's zoom.
import { setAppearance, useAppearance } from "../appearance";
import { Icon } from "./icons";
import { WindowZoom } from "./WindowZoom";

export function AppearanceSetting() {
  const { mode } = useAppearance();
  return <section className="settings-section">
    <h2>Appearance</h2>
    <p className="muted">Choose a theme, or follow your system’s appearance. ⌘+ and ⌘− zoom the whole window from anywhere.</p>
    <div className="appearance-options" role="radiogroup" aria-label="Appearance">
      {([["dark", "Dark", "moon"], ["light", "Light", "sun"], ["system", "System", "monitor"]] as const).map(([value, title, icon]) => <label key={value} className={mode === value ? "selected" : ""}>
        <input type="radio" name="appearance" value={value} checked={mode === value} onChange={() => setAppearance(value)} /><Icon name={icon} size={17} /><span>{title}</span>
      </label>)}
    </div>
    <div className="appearance-zoom"><WindowZoom /></div>
  </section>;
}
