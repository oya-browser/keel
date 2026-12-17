// Mid-turn messages and single-line file notes must reconcile without storing terminal input.
import { expect, test } from "vitest";
import { MAX_VISIBLE, Previews } from "../src/previews";
import { EMPTY, followed } from "../src/fold";

test("an unconfirmed terminal command never disappears to make space for a new one", () => {
  const sent = new Previews();
  const start = (id: string) => sent.typing({ id, text: id, attachments: [] }, EMPTY);
  start("old");
  sent.settle("old", "Check the terminal");
  start("done");
  sent.settle("done");
  for (let n = 1; n < MAX_VISIBLE; n++) {
    expect(start(String(n))).toBe(true);
    sent.settle(String(n), "Check the terminal");
  }
  expect(sent.rows[0].id).toBe("old");
  expect(start("full")).toBe(false);
  expect(sent.receipts()).toEqual([]);
  sent.shown("old");
  expect(start("after dismissal")).toBe(true);
});

test("a terminal submission with an image requires its own file note, even on a single line", () => {
  const sent = new Previews();
  const path = ".keel/attachments/123-picture.jpg";
  sent.typing({ id: "once", text: "inspect", attachments: [{ path, name: "picture.jpg", mime: "image/jpeg" }] }, EMPTY);
  const prompt = (turn: string, file: string) => ({ turn, op: "open", prompt: "inspect Attached files in this checkout (read them): " + file });
  const started = followed({ ...EMPTY, loaded: true }, { event: "turn", data: JSON.stringify([prompt("first", "another.jpg")]) });
  sent.transcript(started);
  expect(sent.rows).toHaveLength(1);
  expect(sent.receipts()).toEqual([]);
  sent.transcript(followed(started, { event: "turn", data: JSON.stringify([prompt("second", path)]) }));
  expect(sent.rows).toEqual([]);
});

test.each(["", "this one"])("a picture with caption '%s' appends to an existing terminal line", (text) => {
  const sent = new Previews();
  const path = ".keel/attachments/42-photo.jpg";
  sent.typing({ id: "send", text, attachments: [{ path, name: "photo.jpg", mime: "image/jpeg" }] }, EMPTY);
  sent.settle("send", "Unconfirmed");
  let view = { ...EMPTY, loaded: true };
  const echo = (turn: string, caption: string, file: string) => {
    const prompt = "please review " + caption + " Attached files in this checkout (read them): " + file;
    view = followed(view, { event: "turn", data: JSON.stringify([{ turn, op: "open", prompt }]) });
    sent.transcript(view);
  };
  echo("wrong path", text, path + ".other");
  expect(sent.rows).toHaveLength(1);
  if (text) {
    echo("wrong caption", "other", path);
    expect(sent.rows).toHaveLength(1);
  }
  echo("right", text, path);
  expect(sent.rows).toEqual([]);
});
