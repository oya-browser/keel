// The cards that hold a turn until the person answers: a permission, a question, where a lane
// browses, a plan to approve. Only a form the computer's window has to draw is left to it.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Pending } from "./fold";
import { Icon } from "./icons";
import { Markdown } from "./markdown";
import { Clipped } from "./turn";

/** How many lines of a command are drawn before "Show all". */
const COMMAND_LINES = 6;
const QUESTION = "AskUserQuestion";
/** The choices that say no, drawn red; every other choice allows something, whatever its wording. */
const REFUSALS = new Set(["deny", "decline", "cancel", "abort"]);
const PLAN = "ExitPlanMode";
const BROWSER = "BrowserChoice";
/** What approving a plan answers with; the computer reads it as "approved", not as words. */
const PLAN_APPROVED = "keel:plan-approved";
/** What is sent next, once a plan is approved: the turn that builds it. */
const BUILD_IT = "Implement the plan I approved in Oya Factory. Proceed with the changes and verify them.";

interface Question {
  id?: string;
  question: string;
  options?: { label: string }[];
  multiSelect?: boolean;
}

const questions = (card: Pending): Question[] => {
  const asked = card.input?.questions;
  return Array.isArray(asked) ? asked.filter((q): q is Question => !!q && typeof q.question === "string") : [];
};

/** Whether this card is one a phone cannot answer: a form to fill in, or a question it cannot read. */
export function computerOnly(card: Pending): boolean {
  const input = card.input ?? {};
  // A form comes only from an agent's own runtime (`provider`). Without that test, a
  // permission to open a web page was taken for one: its input has a `url` too, and every
  // "open this site" approval was sent to the computer with nothing to tap.
  const form = !!card.provider && ("requestedSchema" in input || typeof input.url === "string");
  const unread = (card.tool === QUESTION || card.kind === "question") && !questions(card).length;
  return form || unread;
}

type Answer = (card: Pending, choice: unknown) => Promise<boolean>;
/** Send words in the lane, as the message field does: what follows an approved plan. */
type Send = (text: string) => Promise<boolean>;

function Questions({ card, answer, head }: { card: Pending; answer: Answer; head: ComponentChildren }) {
  const asked = questions(card);
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  // A question with nothing to tap is answered in words.
  const write = (i: number, words: string) => setPicked({ ...picked, [i]: words.trim() ? [words] : [] });
  const [busy, setBusy] = useState(false);
  const send = async (picks: Record<number, string[]>) => {
    setBusy(true);
    await answer(card, { answers: Object.fromEntries(asked.map((q, i) => [q.id ?? q.question, (picks[i] ?? []).join(", ")])) });
    setBusy(false);
  };
  const pick = (i: number, label: string) => {
    const q = asked[i];
    const old = picked[i] ?? [];
    const next = { ...picked, [i]: q.multiSelect ? (old.includes(label) ? old.filter((o) => o !== label) : [...old, label]) : [label] };
    setPicked(next);
    // One question with one answer is answered by the tap itself.
    if (asked.length === 1 && !q.multiSelect) void send(next);
  };
  const whole = asked.every((_, i) => picked[i]?.length);
  return (
    <Body
      head={head}
      main={asked.map((q, i) => (
        <fieldset key={i} disabled={busy}>
          <legend>{q.question}</legend>
          {q.options?.map((option) => (
            <button key={option.label} class="wide" aria-pressed={!!picked[i]?.includes(option.label)} onClick={() => pick(i, option.label)}>{option.label}</button>
          ))}
          {!q.options?.length && <textarea class="field answer" rows={2} aria-label={q.question} placeholder="Your answer" value={picked[i]?.[0] ?? ""} onInput={(e) => write(i, (e.target as HTMLTextAreaElement).value)} />}
        </fieldset>
      ))}
      actions={(asked.length > 1 || asked[0]?.multiSelect || !asked[0]?.options?.length) && [<button key="send" class="wide primary" disabled={!whole || busy} onClick={() => void send(picked)}>Send answer</button>]}
    />
  );
}

function Permission({ card, answer, head }: { card: Pending; answer: Answer; head: ComponentChildren }) {
  const [busy, setBusy] = useState(false);
  const input = card.input ?? {};
  const command = card.command || (typeof input.command === "string" ? input.command : "");
  const choices = card.provider && card.choices?.length ? card.choices : [{ label: "Allow once", value: "allow" }, { label: "Deny", value: "deny" }];
  const choose = async (value: unknown) => {
    setBusy(true);
    await answer(card, value);
    setBusy(false);
  };
  return (
    <Body
      head={head}
      main={<>
        {card.reason && <p class="dim small">{card.reason}</p>}
        {command && <Clipped text={`$ ${command}`} lines={COMMAND_LINES} />}
      </>}
      actions={choices.map((choice, i) => (
        <button key={i} class={`wide${i === 0 ? " primary" : REFUSALS.has(String(choice.value)) ? " danger" : ""}`} disabled={busy} onClick={() => void choose(choice.value)}>{choice.label}</button>
      ))}
    />
  );
}

/** Where the lane's agent browses: the same two choices the computer's card offers. */
function Browser({ card, answer, head }: { card: Pending; answer: Answer; head: ComponentChildren }) {
  const [busy, setBusy] = useState(false);
  const installed = card.input?.oya === "installed";
  const choose = async (say: string) => {
    setBusy(true);
    await answer(card, { say, decision: "allow" });
    setBusy(false);
  };
  return (
    <Body
      head={head}
      main={<p class="dim small">Inside Oya Factory keeps sign-ins with this project. Oya Browser uses the accounts you are already signed in to on the computer, and is the one you can type into from this phone. Saved for this lane.</p>}
      actions={[
        <button key="oya" class="wide primary" disabled={busy} onClick={() => void choose(installed ? "local_oya" : "install_oya")}>{installed ? "Your Oya Browser" : "Install Oya Browser"}</button>,
        <button key="in" class="wide" disabled={busy} onClick={() => void choose("embedded")}>Inside Oya Factory</button>,
      ]}
    />
  );
}

/** A plan to read and approve. Approving answers the card and sends the turn that builds it,
 *  which waits its turn behind the one that is ending. */
function Plan({ card, answer, send, head }: { card: Pending; answer: Answer; send?: Send; head: ComponentChildren }) {
  const [busy, setBusy] = useState(false);
  const plan = typeof card.input?.plan === "string" ? card.input.plan : "";
  const decide = async (approved: boolean) => {
    setBusy(true);
    const delivered = await answer(card, { say: approved ? PLAN_APPROVED : "", decision: "deny" });
    if (approved && delivered) await send?.(plan ? `${BUILD_IT}\n\n${plan}` : BUILD_IT);
    setBusy(false);
  };
  return (
    <Body
      head={head}
      main={plan ? <div class="plan"><Markdown text={plan} /></div> : <p class="dim">The plan is in the conversation above.</p>}
      actions={[
        <button key="yes" class="wide primary" disabled={busy} onClick={() => void decide(true)}>Approve and build</button>,
        <button key="no" class="wide" disabled={busy} onClick={() => void decide(false)}>Keep planning</button>,
      ]}
    />
  );
}

function title(card: Pending): string {
  if (card.tool === BROWSER) return "Where should this lane browse?";
  if (card.tool === PLAN && !card.provider) return "The agent has a plan";
  if (card.tool === QUESTION || card.kind === "question") return "The agent has a question";
  if (computerOnly(card)) return "The agent is waiting for you";
  return card.tool === "Bash" || card.command ? "The agent wants to run a command" : `The agent wants to use ${card.tool}`;
}

/** A card's words scroll; its buttons stay pinned under them, two side by side, more stacked. */
function Body({ head, main, actions }: { head: ComponentChildren; main: ComponentChildren; actions?: ComponentChildren[] | false }) {
  const count = actions ? actions.length : 0;
  return (
    <>
      <div class="card-body">{head}{main}</div>
      {count > 0 && <div class={`card-actions${count === 2 ? " pair2" : ""}`}>{actions}</div>}
    </>
  );
}

/** Announce the pending request once its deferred controls have actually mounted. */
export function Card({ card, answer, send }: { card: Pending; answer: Answer; send?: Send }) {
  useEffect(() => {
    // Wait for the actual heading to mount and never take focus from someone typing.
    if (document.activeElement instanceof HTMLTextAreaElement) return;
    document.getElementById(`card-${card.id}`)?.focus({ preventScroll: true });
  }, [card.id]);
  const question = card.tool === QUESTION || card.kind === "question";
  const head = (
    <div class="card-head">
      <span class="tile"><Icon name="alert" size={18} /></span>
      <div>
        <p>Needs you</p>
        <h2 id={`card-${card.id}`} tabIndex={-1}>{title(card)}</h2>
      </div>
    </div>
  );
  return (
    <section class="card" aria-labelledby={`card-${card.id}`}>
      {computerOnly(card) ? (
        <Body head={head} main={<p class="dim">This one is a form the computer has to show. Answer it there.</p>} />
      ) : card.tool === BROWSER ? (
        <Browser card={card} answer={answer} head={head} />
      ) : card.tool === PLAN && !card.provider ? (
        <Plan card={card} answer={answer} send={send} head={head} />
      ) : question ? (
        <Questions card={card} answer={answer} head={head} />
      ) : (
        <Permission card={card} answer={answer} head={head} />
      )}
    </section>
  );
}
