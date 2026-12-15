// Shared supervision priorities keep live inputs and durable task causes in one ordered list.
export const ATTENTION_PRIORITY={input:0,error:1,checks:2,correction:3,update:4} as const;
/** The longest pull request title GitHub takes; the daemon refuses a longer one before pushing. */
export const PR_TITLE_LIMIT = 256;
/** Give a competing dispatcher read time to finish before the single automatic recheck. */
export const CONTROLLER_RECHECK_MS = 1000;
