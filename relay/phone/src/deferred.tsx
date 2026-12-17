// Load secondary screens when needed, keeping their failures local and retryable.
import { useEffect, useState } from "preact/hooks";
import type { ComponentType } from "preact";
import { Spinner } from "./icons";

/** Cache only successful imports. An interrupted request must not take away navigation. */
export function deferred<P extends object>(name: string, load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  return function Screen(props: P) {
    const [phase, show] = useState(loaded ? "ready" : "loading");
    useEffect(() => {
      if (phase !== "loading") return;
      let active = true;
      void load().then((component) => {
        loaded = component;
        if (active) show("ready");
      }, () => { if (active) show("failed"); });
      return () => { active = false; };
    }, [phase]);
    const Pane = loaded;
    if (Pane) return <Pane {...props} />;
    const close = "close" in props && typeof props.close === "function" ? props.close : undefined;
    return <div class={close ? "pair" : "pane"}>
      {close && <button class="link" onClick={() => close()}>Back to Settings</button>}
      {phase === "failed" ?
        <div class="read-error" role="alert">Couldn’t load {name}. <button class="link" onClick={() => show("loading")}>Retry</button></div> :
        <div class="connecting pad" role="status"><Spinner />Opening {name}…</div>}
    </div>;
  };
}
