// The 4G plan, bought in the iPhone app as an App Store subscription. It goes on the account the
// paired computer is signed in to — the phone has no account of its own — so the purchase carries
// that account's purchase token, and oyafactory.com reads it back from Apple before it counts.
// In the app only: the page a browser opens never sells anything.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "preact/hooks";
import type { Controller, PlanInfo } from "./controller";
import { AppTile, Spinner } from "./icons";

import { PRODUCT } from "./sale";
export { useOnSale } from "./sale";
/** The account last heard from the computer, kept so the plan can be bought while 4G is paused. */
const KEPT = "oya-factory.plan-account";

type Phase = "idle" | "buying" | "bought" | "untold" | "pending" | "failed" | "restoring" | "restored" | "none-found" | "demo";

const SAID: Partial<Record<Phase, string>> = {
  bought: "Bought. 4G turns on within a few minutes.",
  untold: "Bought. Oya Factory hasn’t confirmed it yet; it will within a few minutes.",
  pending: "Waiting for the purchase to be approved. 4G turns on once it is.",
  failed: "The purchase didn’t go through. You weren’t charged.",
  restoring: "Looking for a purchase…",
  restored: "Restored. 4G turns on within a few minutes.",
  "none-found": "No purchase found on this Apple ID.",
  demo: "This is the demo, so nothing is bought. Pair your computer to subscribe.",
};

function kept(): PlanInfo | undefined {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

/** The account to buy for: what the computer says now, else what it said last. */
function usePlanInfo(app: Controller, demo: boolean): PlanInfo | undefined {
  const [info, setInfo] = useState(() => (demo ? undefined : kept()));
  useEffect(() => {
    void app.plan().then((now) => {
      if (!now) return;
      // The demo's sample account is never kept for a real computer's plan screen.
      if (!demo) localStorage.setItem(KEPT, JSON.stringify(now));
      setInfo(now);
    });
  }, [app]);
  return info;
}

/** The price as the App Store gives it for this phone's country; nothing while it is asked. */
function usePrice(demo: boolean): string | undefined | null {
  const [price, setPrice] = useState<string | null>();
  useEffect(() => {
    if (demo) return;
    invoke<{ price: string }>("plugin:oya|product", { id: PRODUCT }).then((p) => setPrice(p.price), () => setPrice(null));
  }, [demo]);
  return price;
}

/** What the demo shows for the price: it has no App Store to ask, and buys nothing. */
const DEMO_PRICE = "$24.99";

/** Keep cancellation reachable after loading the native plan from Settings. */
export function PlanScreen({ app, name, close, demo = false }: { app: Controller; name: string; close(): void; demo?: boolean }) {
  const info = usePlanInfo(app, demo);
  const asked = usePrice(demo);
  const price = demo ? DEMO_PRICE : asked;
  const [phase, setPhase] = useState<Phase>("idle");
  const busy = phase === "buying" || phase === "restoring";
  const buy = async () => {
    if (!info) return;
    if (demo) return setPhase("demo");
    setPhase("buying");
    const done: { state: string; recorded?: boolean } = await invoke<{ state: string; recorded?: boolean }>("plugin:oya|purchase", { id: PRODUCT, account: info.apple_account }).catch(() => ({ state: "failed" }));
    setPhase(done.state === "bought" ? (done.recorded ? "bought" : "untold") : done.state === "cancelled" ? "idle" : done.state === "pending" ? "pending" : "failed");
  };
  const restore = async () => {
    setPhase("restoring");
    const { found } = await invoke<{ found: number }>("plugin:oya|restore").catch(() => ({ found: 0 }));
    setPhase(found ? "restored" : "none-found");
  };
  const on = info?.plan === "4g" || phase === "bought" || phase === "restored";
  return (
    <main class="pair plan-screen">
      <AppTile />
      <div class="pair-body">
        <h1 tabIndex={-1}>4G plan</h1>
        <p class="dim">Reach {name} from anywhere, not only on Wi-Fi or Tailscale.</p>
        {!info && <p class="dim">Sign in on {name} first: Settings › Devices. The plan goes on that account.</p>}
        {info && on && <p>4G is on for @{info.login}.</p>}
        {info && !on && (
          <>
            <p class="price" aria-live="polite">{price ? `${price} a month` : price === null ? "The App Store didn’t answer." : <Spinner />}</p>
            <p class="dim">Renews monthly until cancelled. Cancel any time in Settings › your name › Subscriptions.</p>
            <p class="dim">Goes on the account signed in on {name}: @{info.login}.</p>
          </>
        )}
        {SAID[phase] && <p role={phase === "failed" ? "alert" : "status"}>{SAID[phase]}</p>}
        <p class="legal"><a href="https://oyafactory.com/terms/" target="_blank" rel="noopener">Terms</a> · <a href="https://oyafactory.com/privacy/" target="_blank" rel="noopener">Privacy</a></p>
      </div>
      <div class="pair-actions">
        {info && !on && <button class="wide primary" disabled={busy || !price} onClick={() => void buy()}>{phase === "buying" ? "Subscribing…" : "Subscribe"}</button>}
        <button class="link" disabled={busy} onClick={() => void restore()}>Restore Purchases</button>
        <button class="link" onClick={close}>Back to Settings</button>
      </div>
    </main>
  );
}
