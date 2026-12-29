// Header and menu share the store's handoff, so closing a menu cannot dismiss its confirmation.
import { useStore, type ChatInterface } from "../store";
import { useIde } from "../ide";
import { Icon } from "./icons";

/** Terminal → Chat can explain and interrupt work. Chat → Terminal still requires an idle turn. */
export function LaneViewSwitch({ lane, menu = false, onSwitch }: {
  lane: string;
  menu?: boolean;
  onSwitch?: () => void;
}) {
  const coding = useIde((s) => s.layout === "ide");
  const surface = useStore((s) => s.lanes[lane]?.interface ?? "chat");
  const busy = useStore((s) => {
    const l = s.lanes[lane];
    return l?.interface !== "terminal" && !!(l?.running || l?.submitting || l?.receipt);
  });
  const hint = busy ? "Finish or stop the turn and resolve any unconfirmed message before switching views" : undefined;
  function change(value: ChatInterface) {
    onSwitch?.();
    void useStore.getState().switchInterface(lane, value);
  }
  if (coding && !(menu && surface === "terminal")) return null;
  if (menu) {
    const next = surface === "terminal" ? "chat" : "terminal";
    return <button disabled={busy} title={hint} onClick={() => change(next)}>
      <Icon name={next === "chat" ? "chat" : "terminal"} size={14} />
      {next === "chat" ? "Switch to formatted chat" : "Switch to terminal"}
    </button>;
  }
  return <div className="segmented lane-view-switch" role="group" aria-label="Lane view" title={hint}>
    <button aria-pressed={surface === "chat"} disabled={busy} onClick={() => change("chat")} title={hint ?? "Formatted chat view"}>
      <Icon name="chat" size={13} /> Chat
    </button>
    <button aria-pressed={surface === "terminal"} disabled={busy} onClick={() => change("terminal")} title={hint ?? "Agent terminal view"}>
      <Icon name="terminal" size={13} /> Terminal
    </button>
  </div>;
}
