// Local records are paired, validated and bounded, even on the shared relay origin.
import { expect, test } from "vitest";
import { Drafts, LaneStorage, type Saved } from "../src/work";
import { save } from "../src/link";
import { PhoneStorage } from "./storage";

const pairing = { direct: true, address: "computer", r: "", k: "", token: "private", name: "test" };
const key = (device?: string) => JSON.stringify(["computer", device, "project", "lane"]);
const snapshot: Saved = { target: "a", queued: [{ id: "one", text: "first", attachments: [] }] };

test("upgrading a legacy pairing retains its draft without putting a token into any key", () => {
  const storage = new PhoneStorage();
  save(storage, pairing);
  const drafts = new Drafts(storage);
  drafts.write(key(), "keep me");
  save(storage, { ...pairing, deviceId: "id" });
  expect(drafts.read(key("id"))).toBe("keep me");
  expect(drafts.read(key())).toBe("");
  expect([...storage.values.keys()].join()).not.toContain(pairing.token);
});

test("changing pairing removes the previous drafts and submissions without touching other settings", () => {
  const storage = new PhoneStorage();
  save(storage, pairing);
  storage.setItem("notifications", "on");
  new Drafts(storage).write(key(), "keep me");
  new LaneStorage(storage, key(), () => true).write(snapshot);
  save(storage, { ...pairing, token: "next", deviceId: "new" });
  expect(storage.length).toBe(2);
  expect(storage.getItem("notifications")).toBe("on");
});

test("a stale tab cannot restore a removed submission", () => {
  const storage = new PhoneStorage();
  const current = new LaneStorage(storage, key(), () => true);
  const old = new LaneStorage(storage, key(), () => true);
  current.write(snapshot);
  old.read();
  current.write({ ...snapshot, queued: [] });
  expect(old.write(snapshot)).toBe(false);
  expect(current.read()).toBeUndefined();
});

test("bad media paths, duplicate IDs and unexpected versions cannot become automatic sends", () => {
  const storage = new PhoneStorage();
  const disk = new LaneStorage(storage, key(), () => true);
  disk.write(snapshot);
  const name = storage.key(0)!;
  const row = snapshot.queued[0];
  const attachments = [{ path: ".keel/attachments/1-../secret", name: "photo.jpg", mime: "image/jpeg" }];
  for (const invalid of [{ version: 2 }, { queued: [row, row] }, { queued: [{ ...row, attachments }] }, { queued: [{ ...row, handed: true }] }]) {
    storage.setItem(name, JSON.stringify({ version: 1, ...snapshot, ...invalid }));
    expect(() => disk.read()).toThrow();
  }
});

test("a large submission cannot overwrite the existing ordered queue", () => {
  const storage = new PhoneStorage();
  const disk = new LaneStorage(storage, key(), () => true);
  disk.write(snapshot);
  expect(disk.write({ ...snapshot, queued: [{ ...snapshot.queued[0], text: "x".repeat(524288) }] })).toBe(false);
  expect(disk.read()).toEqual(snapshot);
});

test("a full phone keeps both drafts and submissions when the new pairing cannot be saved", () => {
  const storage = new PhoneStorage();
  save(storage, pairing);
  const drafts = new Drafts(storage);
  const disk = new LaneStorage(storage, key(), () => true);
  drafts.write(key(), "retain me");
  disk.write(snapshot);
  storage.full = true;
  save(storage, { ...pairing, token: "replacement", deviceId: "new" });
  expect(drafts.read(key())).toBe("retain me");
  expect(disk.read()).toEqual(snapshot);
  expect(storage.length).toBe(3);
});

test("a draft with only a lane ID requires explicit recovery into an empty matching chat", () => {
  const storage = new PhoneStorage();
  storage.setItem("oya-factory.draft.lane", "old draft");
  const drafts = new Drafts(storage);
  const scope = key("phone");
  expect(drafts.legacy("lane")).toBe(true);
  expect(drafts.read(scope)).toBe("");
  expect(drafts.restore(key().replace("lane", "other"), "lane")).toBeUndefined();
  drafts.write(scope, "newer");
  expect(drafts.restore(scope, "lane")).toBeUndefined();
  drafts.write(scope, "");
  expect(drafts.restore(scope, "lane")).toBe("old draft");
  expect(drafts.read(scope)).toBe("old draft");
  expect(storage.getItem("oya-factory.draft.lane")).toBeNull();
  expect(drafts.legacy(scope)).toBe(false);
});

test("a version-one client cannot drain a pending steer as a fresh turn", () => {
  const storage = new PhoneStorage();
  const disk = new LaneStorage(storage, key(), () => true);
  const pending = { ...snapshot.queued[0], steerAfter: 0 };
  expect(disk.write({ ...snapshot, queued: [pending] })).toBe(true);
  const saved = JSON.parse(storage.getItem(storage.key(0)!)!);
  expect(saved.version).toBe(1);
  expect(saved.queued[0]).toMatchObject({ id: "one", failed: true });
  expect(pending.failed).toBeUndefined();
});
