// The café's flat colours: its wall board and the plates over its picture. The room is always in
// daylight, so these stay the same in both appearances rather than following the window's.
import { terminalPalette } from "./terminal";

const DARK = terminalPalette(true);
export const BOARD = { ground: "#23272a", text: DARK.foreground, muted: DARK.white, rule: "rgba(255, 255, 255, 0.14)", working: DARK.cursor, waiting: DARK.yellow, failed: DARK.red, done: "#8fdca0" };
/** What glows in the room, and what is thrown in it. */
export const LIGHT = { robot: DARK.cursor, screen: "#4fd8ff", mark: DARK.cursor, pink: "#ff4fa3" };
/** The city at night, seen through the windows. */
export const CITY = { high: "#070a24", low: "#2a1650", glow: "#c2416f", moon: "#ffe3c4", haze: "#3a1f56", warm: "#ffb35c", cool: "#7fd6ff", neon: "#33e1ff", pink: "#ff4fa3", head: "#d8f1ff", tail: "#ff4a5e" };
export const CONFETTI = [DARK.cursor, "#4fd8ff", "#ff7ac6", "#ffc94d", "#ffffff"];
/** For the layer's `style`: xterm-like, since a plate over a picture cannot take the window's tokens. */
export const CAFE_PLATES = { "--cafe-plate": "rgba(26, 26, 26, 0.92)", "--cafe-text": DARK.foreground, "--cafe-ink": BOARD.ground, "--cafe-track": BOARD.rule, "--cafe-muted": BOARD.muted, "--cafe-working": BOARD.working, "--cafe-waiting": BOARD.waiting, "--cafe-failed": BOARD.failed };
