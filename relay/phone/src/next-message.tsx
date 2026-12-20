// A phone-sized editor for one submission. Committing the choice never mutates desktop lane defaults.
import { useEffect, useRef, useState } from "preact/hooks";
import { effortChoices, EFFORT_LABEL, modelProblem, type Effort } from "../../../desktop/src/chat-constants";
import type { ChatOptions } from "./chat-options";
import type { LaneInfo } from "./controller";
import { Icon } from "./icons";

interface Props {
  lane: LaneInfo;
  models?: [string, string][];
  current?: ChatOptions;
  choose(value?: ChatOptions): void;
  dismiss(): void;
}

/** Keep typing a model possible before the first turn reports any models. */
function Model({ value, models, placeholder, change }: {
  value: string; models: Props["models"]; placeholder?: string; change(value: string): void;
}) {
  return <label>Model
    <input class="field" value={value} type="text" aria-label="Model" list="chat-models"
      placeholder={placeholder || "Enter model name"} autoCapitalize="none" spellcheck={false}
      onInput={(event) => change(event.currentTarget.value)} />
    <datalist id="chat-models">{models?.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</datalist>
  </label>;
}

/** Use the native modal focus trap. Escape or Close discards only uncommitted option edits. */
export function NextMessage({ lane, models, current, choose, dismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [model, setModel] = useState(current?.model ?? "");
  const [effort, setEffort] = useState(current?.effort);
  const value = model.trim() || effort ? { model: model.trim() || undefined, effort } : undefined;
  const levels = effortChoices(lane.agent, value?.model || lane.model || "");
  const fallback = levels.find((level) => level === lane.effort);
  const unsupported = effort && !levels.includes(effort);
  const invalid = value?.model && modelProblem(value.model, lane.agent);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} class="session-picker next-message" aria-label="Next message" onCancel={dismiss}>
    <header><h2>Next message</h2><button aria-label="Close" onClick={dismiss}><Icon name="close" /></button></header>
    <Model models={models?.filter(([id]) => !modelProblem(id, lane.agent))} value={model} placeholder={lane.model} change={setModel} />
    {invalid && <p class="failure" role="alert">{invalid}</p>}
    <label>Thinking effort
      <select class="field" value={effort ?? ""} onChange={(e) => setEffort(e.currentTarget.value as Effort || undefined)}>
        <option value="">{fallback ? EFFORT_LABEL[fallback] : "Normal thinking"} (default)</option>
        {unsupported && <option value={effort} disabled>{EFFORT_LABEL[effort]}</option>}
        {levels.map((level) => <option key={level} value={level}>{EFFORT_LABEL[level]}</option>)}
      </select>
    </label>
    {unsupported && <p class="failure" role="alert">Choose a model or reduce the thinking effort.</p>}
    <button class="wide primary" disabled={!!invalid || !!unsupported} onClick={() => choose(value)}>Done</button>
    <button class="wide" onClick={() => choose()}>Use lane defaults</button>
  </dialog>;
}
