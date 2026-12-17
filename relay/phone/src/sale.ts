// Native availability is queried without downloading the purchase view.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "preact/hooks";

/** The subscription in App Store Connect (`account/wrangler.jsonc`, APPLE_PRODUCT). */
export const PRODUCT = "ai.oya.factory.4g.monthly";

/** Whether the App Store sells the plan to this phone. Until Apple approves the subscription it
 *  answers nothing, and a row offering a plan nobody can buy is worse than no row. A browser has
 *  no App Store at all, so it never offers one. */
export function useOnSale(): boolean {
  const [sold, setSold] = useState(false);
  useEffect(() => {
    invoke("plugin:oya|product", { id: PRODUCT }).then(() => setSold(true), () => undefined);
  }, []);
  return sold;
}
