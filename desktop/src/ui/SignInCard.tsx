// What a message shows when its agent is signed out: the way in, and the message sent again.
import { openUrl } from "@tauri-apps/plugin-opener";
import { cancelSignIn, canResend, resend, signInAndResend, signInKey, type SignInRun } from "../resend";
import { useRun } from "../runs";
import { signIn, signsInHere } from "../sign-in";
import { AGENT_NAME, useStore } from "../store";

/** `unsure` is an agent that stopped without a reason, which an expired sign-in is one cause of.
 *  OpenCode only signs in in a terminal, and nothing says when it has, so the person does. */
export function SignInCard({ lane, turn, unsure }: { lane: string; turn: number; unsure: boolean }) {
  const agent = useStore((s) => s.lanes[lane]?.agent ?? "claude");
  const ready = useStore((s) => canResend(s.lanes[lane]));
  const next = useStore((s) => s.lanes[lane]?.conv.turns[turn + 1]?.prompt);
  const prompt = useStore((s) => s.lanes[lane]?.conv.turns[turn]?.prompt);
  const changed = useStore((s) => !!s.lanes[lane]?.conv.turns[turn]?.files.length);
  const run = useRun<SignInRun>(signInKey(lane));
  const name = AGENT_NAME[agent];
  if (next !== undefined) return <p className="chat-signin muted">{next === prompt ? "Message sent again below." : `${name} was signed out, so this message wasn’t answered.`}</p>;
  const again = <button disabled={!ready} onClick={() => void resend(lane)}>Send it again</button>;
  if (run?.running) return <div className="chat-signin" role="status">
    <p>Finish signing in to {name} in your browser. {changed ? "Then send your message again." : "Your message sends by itself."}</p>
    {run.state.page && <button onClick={() => void openUrl(run.state.page!)}>Open the sign-in page</button>}
    <button className="ghost" onClick={() => cancelSignIn(lane)}>Cancel</button>
  </div>;
  if (run?.state.done) return <div className="chat-signin" role="status">
    <p>Signed in to {name}.{changed && " This message changed files before it stopped. Check them before sending it again."}</p>
    {again}
  </div>;
  const failed = !!run;
  const why = failed ? `Couldn’t sign in to ${name}. ${run.state.why ?? "Try again, or sign in in the terminal."}`
    : unsure ? `${name} stopped before finishing. Its sign-in may have expired, or its quota may be used up.`
      : `${name} is signed out on this computer. Your message is saved.`;
  const terminal = !signsInHere(agent);
  return <div className="chat-signin" data-not-ours>
    <p role="alert" className="error">{why}</p>
    {changed && <p>It changed files before stopping. Check them before sending again.</p>}
    <button className="primary" onClick={() => void (terminal ? signIn(lane, agent) : signInAndResend(lane))}>{`Sign in to ${name}`}</button>
    {failed && !terminal && <button onClick={() => signIn(lane, agent)}>Sign in in the terminal</button>}
    {again}
    {terminal && <span className="muted small">Finish signing in in the terminal below, then send your message again.</span>}
  </div>;
}
