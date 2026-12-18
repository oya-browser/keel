// A successful merge can outlive its checkout, so test the window notice after lane closure.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStore as store, type Lane } from "../store";
import { FinishNotice } from "./FinishNotice";

const post = vi.hoisted(() => vi.fn());
vi.mock("../streams", () => ({ open: vi.fn() }));
vi.mock("../api", async (original) => ({ ...await original<typeof import("../api")>(), post }));
const ep = { port: 12345, token: "fixture" };
const project = "/repo";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const lane: Lane = { id: "test", project, title: "Test", interface: "chat", agent: "claude", known: false,
    isolated: true, wt: "feature", jobs: [], queued: [], conv: { turns: [] }, running: false, loaded: true, pending: [], draft: "" };
  store.setState({ lanes: { test: lane }, projects: { [project]: { path: project, name: "Repo", lanes: ["test"], endpoint: ep } },
    order: [project], active: "test", finishWarnings: [] });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); post.mockReset(); });

function markup() {
  const { finishWarnings, dismissFinishWarning } = store.getState();
  return renderToStaticMarkup(<FinishNotice warning={finishWarnings?.[0]} dismiss={dismissFinishWarning} />);
}

it("keeps cleanup guidance after closing a merged lane until the user dismisses it", async () => {
  const warning = "Merged into “main”. The checkout for “keel/feature” changed. Review it in Git.";
  post.mockResolvedValueOnce({ merged: true, warning }).mockResolvedValue(true);
  await store.getState().merge("test");
  expect(store.getState().lanes.test).toBeUndefined();
  expect(markup()).toContain(warning);
  store.getState().dismissFinishWarning();
  expect(markup()).toBe("");
});

it("a merge conflict keeps the lane open and separate from post-merge cleanup", async () => {
  post.mockRejectedValueOnce(new Error("Could not merge"));
  await store.getState().merge("test");
  expect(store.getState().lanes.test.error).toBe("Could not merge");
  expect(markup()).toBe("");
});
