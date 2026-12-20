// The demo is a computer that is not there: these drive the real controller against it, so a
// screen that works in the demo is a screen that works.
import { afterEach, expect, test } from "vitest";
import { start, type Controller } from "../src/controller";
import { DEMO, demoFetch } from "../src/demo";

let app: Controller | undefined;
afterEach(() => app?.close());

const TICK_MS = 5;
const PATIENCE_MS = 3000;
async function until(check: () => unknown) {
  for (let waited = 0; !check(); waited += TICK_MS) {
    if (waited > PATIENCE_MS) throw new Error("the demo never got there");
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }
}

test("the demo lists sample lanes, shows a turn, takes an answer and replies to a message", async () => {
  app = start(DEMO, { dial: () => { throw new Error("a demo dials nothing"); }, ask: demoFetch, keep: () => undefined, deviceName: "test" });
  const state = () => app!.store.get();
  await until(() => state().projects);
  expect(state().projects!.map((p) => p.name)).toEqual(["shop", "docs-site"]);
  // One lane is waiting on the person, and says so on the list.
  expect(state().projects![0].needs).toEqual(["deps"]);

  app.open("shop", "checkout");
  await until(() => state().open?.view.loaded);
  const turn = state().open!.view.conv.turns[0];
  expect(turn.closed).toBe("done");
  expect(state().open!.view.capabilities?.commands).toContain("/review");
  expect(await app.read("/api/tree")).toContainEqual({ dir: false, path: "src/cart/total.ts" });
  expect(turn.prompt).toContain("checkout total");
  expect(Object.values(turn.calls).map((call) => call.state)).toEqual(["ok", "ok", "ok", "ok"]);

  expect(await app.send("Does it handle two codes?")).toBe(true);
  await until(() => state().open!.view.running);
  await until(() => state().open!.view.conv.turns.length === 2 && !state().open!.view.running);
  const reply = state().open!.view.conv.turns[1];
  expect(Object.values(reply.blocks)[0].text).toContain("This is a demo");
  app.leave();

  app.open("shop", "deps");
  await until(() => state().open?.cards.length === 1 && state().open?.view.loaded && state().open?.view.running);
  app.answer(state().open!.cards[0], "allow");
  await until(() => !state().open!.view.running && state().open!.cards.length === 0);
  expect(Object.values(state().open!.view.conv.turns[0].calls)[0].state).toBe("ok");
});
