// A lane whose shared working tree another session is writing goes on, on a branch of its own,
// instead of waiting: what it carries over so the agent there knows the conversation so far.
import type { Turn } from "./reduce";

/** The last turns carried: a long conversation's tail is what the next message is about. */
const TURNS = 8;
/** Per reply and in all, so a carried conversation never crowds out the message it precedes. */
const REPLY_CHARS = 1_500;
const TOTAL_CHARS = 8_000;

/** The conversation so far, as a note for the agent on the new branch — nothing a model wrote
 *  for it, only what was said: each prompt and the prose of each reply, newest kept first. */
export function carried(title: string, turns: Turn[]): string {
  const said = turns.slice(-TURNS).flatMap((t) => {
    const reply = t.steps.filter((s) => s.startsWith("b:")).map((s) => t.blocks[s.slice(2)]).filter((b) => b?.kind === "say").map((b) => b.text).join("\n").trim();
    return [t.prompt ? `Person: ${t.prompt}` : "", reply ? `Agent: ${clip(reply, REPLY_CHARS)}` : ""].filter(Boolean);
  });
  let body = said.join("\n\n");
  if (body.length > TOTAL_CHARS) body = `…${body.slice(-TOTAL_CHARS)}`;
  return `This conversation continues “${title}”, which was working in the project's shared folder while another session was changing its files. You are now on a branch of your own, cut from the last commit, so that lane's uncommitted edits are not here. The conversation so far:\n\n${body}`;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
