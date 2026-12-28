// Limits of the job strip and the Attention groups drawn from the same jobs.
/** More stages than this fold their oldest into one "+N", so the active stage keeps a readable width. */
export const STAGE_LIMIT = 12;
/** Up to this many stages keep their names beside the Helpers column; more need the whole pane. */
export const STAGES_NAMED = 6;
/** Finished conversations shown before "Show more"; every open lane can be one. */
export const DONE_SHOWN = 20;
/** The daemon keeps this many ended helpers per conversation, so a turn holding fewer lost none of its own. */
export const HELPER_HISTORY = 64;
/** Below this a clock would only ever read "0s". */
export const SHOWN_MS = 1000;
