// The phone page's icons: a few SF Symbols-like glyphs drawn inline, so they take the text colour,
// scale with it and cost no request. Text glyphs (‹ › ✕ ■ ↑) render in whatever font the phone
// picks and never line up; these do. Decorative by default: the control carries the label.

const PATHS = {
  adjust: "M3 7h4m5 0h9M3 17h9m5 0h4M7 7a2.5 2.5 0 105 0 2.5 2.5 0 10-5 0m5 10a2.5 2.5 0 105 0 2.5 2.5 0 10-5 0",
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  up: "M12 19V6M6 11.5L12 5.5l6 6",
  send: "M3 3.5L21 12 3 20.5 5.5 12zM6 12h8",
  close: "M6 6l12 12M18 6L6 18",
  check: "M5 12.5l4.5 4.5L19 7",
  alert: "M12 6.5v7.5M12 18v.01",
  scan: "M4 9V6a2 2 0 012-2h3M15 4h3a2 2 0 012 2v3M20 15v3a2 2 0 01-2 2h-3M9 20H6a2 2 0 01-2-2v-3M8 12h8",
  link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1",
  bell: "M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0",
  terminal: "M5 7l5 5-5 5M12 17h7",
  laptop: "M5 6h14v9H5zM3 18h18",
  mic: "M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM18 11a6 6 0 01-12 0M12 17v4",
  speaker: "M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9a4 4 0 010 6M18 6.5a7.5 7.5 0 010 11",
  pause: "M8 12h8",
  photo: "M4 7a2 2 0 012-2h12a2 2 0 012 2v10a2 2 0 01-2 2H6a2 2 0 01-2-2zM4 16l4.5-4.5 3.5 3.5 3-3 5 5M9 9.5v.01",
  home: "M4 11.5L12 5l8 6.5V19a1 1 0 01-1 1h-4.5v-5.5h-5V20H5a1 1 0 01-1-1z",
  chat: "M5 6h14v9h-9l-5 4z",
  globe: "M12 4a8 8 0 100 16 8 8 0 000-16zM4 12h16M12 4c2.8 2.6 2.8 13.4 0 16M12 4c-2.8 2.6-2.8 13.4 0 16",
  diff: "M8 5v6M5 8h6M13 16h6M5 20h14",
  copy: "M9 9h10v10H9zM5 15V5h10",
  sparkle: "M12 4v4M12 16v4M4 12h4M16 12h4M7 7l2 2M15 15l2 2M17 7l-2 2M9 15l-2 2",
} as const;

export type IconName = keyof typeof PATHS | "stop";

/** One icon at `size` px, stroked in the current colour. */
export function Icon({ name, size = 20, class: cls = "" }: { name: IconName; size?: number; class?: string }) {
  return (
    <svg class={`icon ${cls}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {name === "stop" ? (
        <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
      ) : (
        <path d={PATHS[name]} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      )}
    </svg>
  );
}

const PETALS = Array.from({ length: 8 }, (_, i) => i);

/** The iOS activity indicator: eight petals stepping round, rather than a spinning ring. */
export function Spinner({ size = 20 }: { size?: number }) {
  return (
    <svg class="spinner" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {PETALS.map((i) => (
        <line key={i} x1="12" y1="3" x2="12" y2="7.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity={0.25 + (i / PETALS.length) * 0.75} transform={`rotate(${i * 45} 12 12)`} />
      ))}
    </svg>
  );
}

/** Oya's mark: two rings, the lime one behind the paper one, as on the app's own icon
 *  (`packaging/icon.py` draws the same geometry). */
export function OyaMark({ size = 24 }: { size?: number }) {
  return (
    <svg class="oya-mark" width={size} height={size} viewBox="36 36 440 440" aria-hidden="true">
      <circle cx="276" cy="276" r="160" fill="none" stroke="#cdf01e" stroke-width="80" />
      <circle cx="236" cy="236" r="160" fill="none" stroke="#f7f5f0" stroke-width="80" />
    </svg>
  );
}

/** The welcome screens' mark: the app's own tile, as it sits on the home screen. */
export function AppTile() {
  return <span class="app-tile" role="img" aria-label="Oya Factory"><OyaMark size={52} /></span>;
}

/** The mark of what drives a lane, drawn from what the computer sent: this page knows no mark
 *  of its own. A plain glyph when the computer sent none. */
export function Mark({ mark, size = 18 }: { mark?: { box: string; d: string }; size?: number }) {
  return (
    <span class="mark" aria-hidden="true">
      {/* A computer on an older version sends no mark: a plain glyph, never an empty box. */}
      {mark ? <svg width={size} height={size} viewBox={mark.box} fill="currentColor" fill-rule="evenodd"><path d={mark.d} /></svg> : <Icon name="sparkle" size={size} />}
    </span>
  );
}
