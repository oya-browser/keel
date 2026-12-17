// Settings › Privacy keeps voluntary desktop reporting independent of the build's SDKs.
import { useEffect, useState } from "react";
import { setTelemetry, telemetryStatus, type TelemetryStatus } from "../telemetry";
import { DesktopActivity } from "./DesktopActivity";

/** Hide only SDK switches whose keys are missing. The activity choice still owns its own status. */
export function PrivacySetting() {
  const [s, setS] = useState<TelemetryStatus>();
  useEffect(() => { void telemetryStatus().then(setS).catch(() => {}); }, []);
  const change = (crashes: boolean, usage: boolean) => void setTelemetry(crashes, usage).then(setS).catch(() => {});
  return <section className="settings-section">
    <h2>Privacy</h2>
    <DesktopActivity />
    {s && (s.sentry || s.posthog) && <>
        <p className="muted">Error reports and usage counts help fix what breaks. They never include your prompts, code, file paths or project names. A project already open picks up a change the next time it opens.</p>
        {s.sentry && <label className="small" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={s.crashes} onChange={(e) => change(e.target.checked, s.usage)} />
          Send error and crash reports
        </label>}
        {s.posthog && <label className="small" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={s.usage} onChange={(e) => change(s.crashes, e.target.checked)} />
          Send usage counts
        </label>}
      </>}
  </section>;
}
