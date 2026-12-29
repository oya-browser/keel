// All four entry points let a running terminal ask for Chat without relaxing the reverse guard.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { TaskView } from "../delivery";
import { LaneViewSwitch } from "./LaneViewSwitch";
import { InterfaceSetting } from "./InterfaceSetting";
import { DeliveryCorrections } from "./DeliveryCorrections";

const fake = vi.hoisted(() => ({
  active: "one", chatInterface: "chat", layout: "chat",
  lanes: { one: { interface: "terminal", running: true } },
}));
vi.mock("../store", () => ({ useStore: (read: (s: typeof fake) => unknown) => read(fake) }));
vi.mock("../ide", () => ({ useIde: (read: (s: typeof fake) => unknown) => read(fake) }));

beforeEach(() => { fake.layout = "chat"; fake.lanes.one.interface = "terminal"; });

it("allows Chat in a busy lane's header and menus", () => {
  expect(render(<LaneViewSwitch lane="one" />)).not.toContain("disabled");
  expect(render(<LaneViewSwitch lane="one" menu />)).toMatch(/<button(?![^>]*disabled).*Switch to formatted chat/);
});

it("keeps a way to Chat in Coding Mode without widening the narrow header", () => {
  fake.layout = "ide";
  expect(render(<LaneViewSwitch lane="one" />)).toBe("");
  expect(render(<LaneViewSwitch lane="one" menu />)).toContain("Switch to formatted chat");
});

it("lets Settings apply Chat to a running terminal", () => {
  const html = render(<InterfaceSetting applyToLane />);
  expect(html).toContain("<button>Apply to current lane</button>");
});

it("lets a task continue in Chat while its terminal is busy", () => {
  const view = { record: { owner: { checkout: "/repo" }, task: "t", corrections: [] } } as unknown as TaskView;
  const html = render(<DeliveryCorrections lane="one" ep={{ port: 1, token: "fixture" }} view={view} />);
  expect(html).toContain("<button>Continue this task in chat</button>");
});

it("keeps Chat to Terminal disabled during a turn", () => {
  fake.lanes.one.interface = "chat";
  expect(render(<LaneViewSwitch lane="one" menu />)).toMatch(/<button disabled=.*Switch to terminal/);
});
