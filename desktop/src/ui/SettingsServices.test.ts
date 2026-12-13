// The coding agents under Settings › Account: what counts as connected, and the order shown.
import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../streams", () => ({ open: vi.fn() }));
import { agentOrder, type AgentStatus } from "./SettingsServices";

const agent = (id: string, installed: boolean, signed_in: boolean | null): AgentStatus => ({ id, name: id, installed, signed_in, can_sign_in: true });

describe("agentOrder", () => {
  it("lists connected agents first and keeps the daemon's order within each group", () => {
    const rows = [agent("claude", true, false), agent("codex", true, true), agent("antigravity", false, null), agent("opencode", true, null)];
    expect(agentOrder(rows).map((a) => a.id)).toEqual(["codex", "opencode", "claude", "antigravity"]);
  });
});
