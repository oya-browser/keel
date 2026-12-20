// One copy action for the conversation, including offscreen lines in clipped output.
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./icons";

const FEEDBACK_MS = 2000;

/** Show a real fallback on phones where clipboard permission is missing or refused. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return "Copied";
  } catch {
    return "Couldn’t copy. Select the text manually.";
  }
}

/** Each button reports its own result without moving focus or showing stale feedback. */
export function Copy({ text, label }: { text: string | (() => string); label: string }) {
  const [result, show] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; clearTimeout(timer.current); }, []);
  const copy = async () => {
    const current = ++generation.current;
    clearTimeout(timer.current);
    const status = await copyText(typeof text === "string" ? text : text());
    if (generation.current !== current) return;
    show(status);
    timer.current = setTimeout(() => show(""), FEEDBACK_MS);
  };
  return <>
    <button type="button" class="chat-copy" aria-label={`Copy ${label}`} onClick={copy}>
      <Icon name="copy" size={16} />
    </button>
    {result && <span class="copy-result" role="status">{result}</span>}
  </>;
}

/** A separate toolbar leaves every column readable on narrow screens. */
export function CodeHeader({ text, label }: { text: string; label: string }) {
  return <div class="code-heading"><span>{label}</span><Copy label={label.toLowerCase()} text={text} /></div>;
}
