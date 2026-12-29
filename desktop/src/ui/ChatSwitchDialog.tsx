// A single dialog survives the menu that requested a switch and keeps force behind a second choice.
import { useEffect, useRef } from "react";
import { agentName, useStore } from "../store";
import type { ChatSwitch } from "../terminal-chat";
import { Dialog } from "./kit";
import "./ChatSwitchDialog.css";

function actionFor({ step, fresh }: ChatSwitch) {
  if (step === "failed") return "Retry";
  if (step === "force") return "Force close and switch";
  if (step === "confirm") return fresh ? "Start new chat" : "Exit and switch";
}

function Explanation({ prompt }: { prompt: ChatSwitch }) {
  const { step, title, agent, fresh, message } = prompt;
  if (step === "closing") return <p role="status">Closing terminal…</p>;
  if (message) return <p role="alert">{message}</p>;
  return <>
    {step === "force"
      ? <p role="alert">The terminal for “{title}” didn’t close. Force closing may lose unsaved work.</p>
      : <p>Closing the {agentName(agent)} terminal for “{title}” may interrupt work. Copy unsent text first.</p>}
    {fresh && <p>Chat can’t load this conversation’s history. You’ll start a new chat in the same checkout.</p>}
  </>;
}

/** Cancel stays first so Enter never proceeds from a timeout directly into a force close. */
export function ChatSwitchDialog() {
  const prompt = useStore((s) => s.chatSwitch);
  const cancel = useStore((s) => s.cancelChatSwitch);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), [prompt?.step]);
  if (!prompt) return null;
  const force = prompt.step === "force", action = actionFor(prompt);
  return <Dialog title={force ? "Force close the terminal?" : "Switch to Chat?"} onClose={cancel}>
    <div className="chat-switch">
      <Explanation prompt={prompt} />
      <div className="actions">
        <button ref={first} onClick={cancel}>{prompt.step === "blocked" ? "Close" : "Cancel"}</button>
        {action && <button className={force ? "danger" : "primary"} onClick={() => void useStore.getState().confirmChatSwitch(prompt)}>{action}</button>}
      </div>
    </div>
  </Dialog>;
}
