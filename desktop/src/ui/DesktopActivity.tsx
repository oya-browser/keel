// Only an explicit checkbox change enrolls the installation. Never infer consent from analytics.
import { useEffect, useState } from "react";
import { activityStatus, setActivity } from "../telemetry";

type Choice = {
  enabled?: boolean;
  busy?: boolean;
  message?: string;
  retry?: () => void;
};

/** Keep the last known choice visible on failure and allow the same operation to be retried. */
function useActivityChoice() {
  const [state, show] = useState<Choice>({ busy: true });
  useEffect(() => {
    let mounted = true;
    const read = () => void activityStatus().then(
      (enabled) => { if (mounted) show({ enabled }); },
      () => { if (mounted) show({ message: "Couldn’t load your sharing preference. Close any other copies of Oya Factory and retry.", retry: read }); },
    );
    read();
    return () => { mounted = false; };
  }, []);
  function change(enabled: boolean) {
    show({ enabled: state.enabled, busy: true });
    void setActivity(enabled).then(
      (saved) => show({ enabled: saved, message: saved ? "Desktop activity sharing is on." : "Sharing is off. Unsent reports were cleared." }),
      () => show({
        enabled: false,
        message: enabled ? "Couldn’t save this change. Sharing remains off." : "Sharing stopped for now. Retry to clear saved reports and keep sharing off after restart.",
        retry: () => change(enabled),
      }),
    );
  }
  return { state, change };
}

/** Daily reporting has a different recipient and activation date from product analytics. */
export function DesktopActivity() {
  const { state, change } = useActivityChoice();
  return <div className="activity-setting">
    <label>
      <input type="checkbox" checked={state.enabled ?? false} disabled={state.busy || state.enabled === undefined}
        aria-describedby="desktop-activity-note" onChange={(event) => change(event.target.checked)} />
      Share desktop activity with Oya
    </label>
    <p id="desktop-activity-note">When enabled, Oya receives a random installation ID, app version and operating system. Starting with the next full UTC day, daily reports include agent steps, supervised runtime and project IDs unique to this installation. No prompts, code, paths or account details are included. Turning this off stops reporting immediately and clears unsent reports.</p>
    <div role="status" aria-live="polite">
      {state.message}
      {state.retry && <button type="button" onClick={state.retry}>Retry</button>}
    </div>
  </div>;
}
