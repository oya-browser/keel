// Facts from an agent's turn shared by Chat and the Turns panel.
import type { Usage } from "./reduce";

const SLEEP_WARNING = "API Error: Your computer went to sleep mid-response. The response above may be incomplete.";
const MODEL_WARNING = /^There's an issue with the selected model \((?<model>[^()\r\n\u2028\u2029]+)\)\. It may not exist or you may not have access to it\.$/u;

/** Claude can repeat this interruption in its assistant and result frames. Match the whole
 * warning so a different API failure or any added diagnostic remains reportable. */
export function isSleepWarning(message: string): boolean {
  return message.trim() === SLEEP_WARNING;
}

/** Keep provider warnings visible without counting them as desktop failures. Only the
 * model name may vary so a second diagnostic in the same message still gets reported. */
export function isAgentWarning(message: string): boolean {
  return isSleepWarning(message) || Boolean(MODEL_WARNING.exec(message.trim())?.groups?.model.trim());
}

/** The turn's footer as `/cost` and the status line say it: how long, how much was read and
 *  written, what it cost, and how full the context is. Only what the agent reported. */
export function turnFacts(usage: Usage | undefined, ms: number | undefined): string[] {
  const out: string[] = [];
  if (ms) out.push(clock(ms));
  if (usage?.output) out.push(`${tokens(usage.input + usage.cache_read + usage.cache_write)} in · ${tokens(usage.output)} out`);
  if (typeof usage?.cost === "number") out.push(`$${usage.cost.toFixed(usage.cost < 1 ? 3 : 2)}`);
  if (usage?.context) out.push(`${tokens(usage.context)} context`);
  return out;
}
/** A token count as every surface shows it: 940, 3.1k, 81k. */
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));

/** " in 1m 23s", or nothing when the agent reported no time. */
export function duration(ms: number | undefined): string {
  if (!ms) return "";
  return ` in ${clock(ms)}`;
}

/** Seconds rounded first, so 119.7 s reads "2m 0s" and never "1m 60s". */
export function clock(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
