// A selected local browser connects on demand. Recovery belongs only to the failed lane.
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalOyaView } from "./BrowserPreference";

vi.mock("../browser-preference", () => ({}));

/** Exercise the real local panel without mounting the desktop shell or a live project. */
function panel(connection_state: string, connection_message: string) {
  const value = {
    selected: null, revision: 1, oya_offered: true, detection_error: null,
    installation: { application: "Oya", executable: "Oya" },
    effective: { backend: "local_oya", source: "lane", url: null, busy: false } as const,
    connection_state, connection_message,
  };
  const action = async () => {};
  const state = { value, error: "", busy: false, save: action, show: action, reconnect: action, setLane: action, openInOya: action, refresh: action };
  return renderToStaticMarkup(<LocalOyaView state={state} />);
}

it("announces automatic connection without a manual setup step", () => {
  const html = panel("idle", "Connects automatically on first use.");
  expect(html).toContain('role="status">Connects automatically on first use.');
  expect(html).not.toContain("Retry connection");
});

it("shows recovery outside the clipped status row", () => {
  const html = panel("unavailable", "Oya Browser denied access.");
  expect(html).toContain("Oya Browser denied access.");
  expect(html).toContain("Retry connection");
  expect(html).not.toContain("browser-status-text");
});
