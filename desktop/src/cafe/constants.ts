// Timings and limits of the café, together so they can be tuned while watching it.
/** Metres a second: a brisk walk that still matches the recorded step. */
export const WALK_SPEED = 1.35;
/** Two people setting off together would move as one, so each start is held this far apart. */
export const STAGGER_MS = 400;
/** Lead and helper face each other this long when nothing is said aloud. */
export const MEET_MS = 1800;
/** With this many already on their way, the next is simply at their place. */
export const MOVING_LIMIT = 5;
/** A bubble stays long enough to read, and no longer. */
export const SAY_BASE_MS = 3500, SAY_CHAR_MS = 50, SAY_MAX_MS = 9000, SAY_CHARS = 140;
export const ACTIVITY_CHARS = 40;
/** Orders the board has room for. */
export const BOARD_ROWS = 4;
/** Below this the picture tells nobody anything, so it is not drawn. */
export const MIN_WIDTH = 320, MIN_HEIGHT = 110;
/** Above a conversation the café takes half, and thins to a strip before it gives way: the words keep at least their share. */
export const SHARED_HEIGHT = 240, SHARED_LEAST = 200, SHARED_WORDS = 140, SHARED_MOST = 460;
/** With nobody at work the picture stops being drawn after this long, so an idle window costs nothing. */
export const REST_MS = 20_000;
export const LOAD_LIMIT_MS = 20_000, LOAD_QUIET_MS = 300;
/** A frame rate held for this long is the computer's, not a hiccup's. */
export const SLOW_MS = 3000;
export const MOVING_FPS = 60, IDLE_FPS = 30;
/** A frame this far over its target counts as slow. */
export const SLOW_FACTOR = 1.6;
/** Cheaper drawings to fall back on before saying the café is slow here. */
export const QUALITY_STEPS = 2;
/** Past this many pixels a press is a look around, not a click. */
export const DRAG_PX = 5;
/** A visit to the counter, one side of a chat, a laugh, and the two halves of a party. */
export const COFFEE_MS = 7000, CHAT_MS = 3200, LAUGH_MS = 3500, CHEER_MS = 3000, DANCE_MS = 7000;
/** People away from their places at once, and how long until the next may go. */
export const OUT_LIMIT = 4, LIFE_LEAST_MS = 2200, LIFE_SPREAD_MS = 3500;
/** Free time goes on this long after anything last happened; then the room settles and stops being drawn. */
export const LIFE_MS = 180_000;
