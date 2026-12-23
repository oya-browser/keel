// Pins the one-click pull request's naming and when it makes a branch.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./api", () => ({ post: vi.fn(), HttpError: class extends Error { constructor(m: string, readonly status: number) { super(m); } } }));
vi.mock("./prereview", () => ({ openPullRequest: vi.fn(), startReview: vi.fn() }));
import { HttpError, post } from "./api";
import { startReview } from "./prereview";
import { branchName, clearSaving, laneUnsaved, needsBranch, saveAndReview, shareKey, shareOffer, shipTitle } from "./ship";
import type { Lane } from "./store";

const conv = (prompt: string) => ({ turns: [{ prompt }] }) as unknown as Lane["conv"];

describe("ship", () => {
  it("names the work after the lane, else its first prompt, else a default", () => {
    expect(shipTitle({ title: "Dark mode toggle", conv: conv("x") })).toBe("Dark mode toggle");
    expect(shipTitle({ title: "Untitled session", conv: conv("make the header blue\nplease") })).toBe("make the header blue");
    expect(shipTitle({ title: "Untitled session", conv: { turns: [] } as unknown as Lane["conv"] })).toBe("Changes from Oya Factory");
  });
  it("makes a safe branch name with a suffix", () => {
    expect(branchName("Fix: the Header's colour!", "ab12")).toBe("keel/fix-the-header-s-colour-ab12");
    expect(branchName("???", "ab12")).toBe("keel/changes-ab12");
  });
  it("branches only off the main line, and never in a lane with its own branch", () => {
    const git = (branch: string | null) => ({ is_repo: true, branch, changes: [] });
    expect(needsBranch({ git: git("main") })).toBe(true);
    expect(needsBranch({ git: git("feature/x") })).toBe(false);
    expect(needsBranch({ wt: "fix", git: git("keel/fix") })).toBe(false);
  });
  const work = (over: Partial<NonNullable<Lane["git"]>> = {}) => ({ is_repo: true, branch: "keel/x", changes: [], head: "aaa", ahead: 0, unsaved: 0, ...over }) as NonNullable<Lane["git"]>;
  it("offers nothing on a clean lane with nothing its base lacks", () => {
    expect(shareOffer(work())).toBeUndefined();
    expect(shareOffer(undefined)).toBeUndefined();
    // What Oya Factory keeps out of commits is not work to share.
    expect(shareOffer(work({ changes: [{ path: ".mcp.json" }] as never, unsaved: 0 }))).toBeUndefined();
  });
  it("offers a pull request for unsaved changes or commits the base lacks", () => {
    expect(shareOffer(work({ unsaved: 2 }))).toBe("open");
    expect(shareOffer(work({ ahead: 3 }))).toBe("open");
  });
  it("offers nothing once the work is in a pull request, and an update when more lands", () => {
    const pr = { url: "https://github.com/o/r/pull/7", head: "aaa" };
    expect(shareOffer(work({ ahead: 3, pr }))).toBeUndefined();
    expect(shareOffer(work({ ahead: 4, head: "bbb", pr }))).toBe("update");
    expect(shareOffer(work({ unsaved: 1, pr }))).toBe("update");
  });
  it("stays closed until the head moves or the changes do", () => {
    const git = work({ ahead: 1 });
    expect(shareOffer(git, shareKey(git))).toBeUndefined();
    expect(shareOffer(work({ ahead: 2, head: "bbb" }), shareKey(git))).toBe("open");
    expect(shareOffer(work({ ahead: 1, unsaved: 1 }), shareKey(git))).toBe("open");
  });
});

describe("a lane's uncommitted count", () => {
  const change = (path: string, dir = false) => ({ path, status: "M", label: "", staged: false, dir });
  const git = { is_repo: true, branch: "main", changes: [change("src/a.ts"), change("src/b.ts"), change("docs/", true), change("README.md")], unsaved: 4 } as unknown as NonNullable<Lane["git"]>;

  it("is the whole checkout for a lane on its own branch", () => {
    expect(laneUnsaved(git, [], false)).toBe(4);
  });
  it("is only what a shared lane's turns wrote, absolute paths and new folders included", () => {
    expect(laneUnsaved(git, [{ files: ["/Users/me/repo/src/a.ts"] }, { files: ["docs/new.md"] }], true)).toBe(2);
  });
  it("is nothing for a shared lane that wrote nothing still uncommitted", () => {
    expect(laneUnsaved(git, [], true)).toBe(0);
    expect(laneUnsaved(git, [{ files: ["src/committed.ts"] }], true)).toBe(0);
  });
  it("counts what appeared since a running turn began, heredocs and subagents included", () => {
    expect(laneUnsaved(git, [{ files: [], dirty: ["src/a.ts", "README.md"], ended: false }], true, true)).toBe(2);
    expect(laneUnsaved(git, [{ files: ["src/a.ts"], dirty: ["src/a.ts", "README.md"], ended: false }], true, true)).toBe(3);
    // A clean start is a baseline too: everything uncommitted now is the turn's.
    expect(laneUnsaved(git, [{ files: [], dirty: [], ended: false }], true, true)).toBe(4);
  });
  it("ignores the baseline of a turn cut off by a quit once the lane is idle", () => {
    expect(laneUnsaved(git, [{ files: [], dirty: [], ended: false }], true, false)).toBe(0);
  });
  it("stops guessing once the turn has ended and its files are known", () => {
    expect(laneUnsaved(git, [{ files: ["src/b.ts"], dirty: [], ended: true }], true)).toBe(1);
  });
});

describe("a save while a turn is using the folder", () => {
  const ep = { port: 1, token: "t" };
  const dirty = (branch: string) => ({ git: { is_repo: true, branch, changes: [{}], unsaved: 1 } }) as unknown as Lane;
  const busy = new HttpError("in use", 409);
  const calls = () => vi.mocked(post).mock.calls.map(([, path]) => path);
  beforeEach(() => { vi.useFakeTimers(); vi.mocked(post).mockReset().mockResolvedValue(undefined); vi.mocked(startReview).mockReset().mockResolvedValue(true); clearSaving("l"); });
  afterEach(() => { vi.useRealTimers(); });

  it("waits for the turn and then branches, commits and reviews once each", async () => {
    let lane = dirty("main");
    vi.mocked(post).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockImplementationOnce(() => { lane = dirty("keel/x"); return Promise.resolve(undefined); }).mockRejectedValueOnce(busy);
    const saved = saveAndReview("l", () => Promise.resolve(lane), ep, "x");
    // A second press while it waits is the same save.
    void saveAndReview("l", () => Promise.resolve(lane), ep, "x");
    await vi.advanceTimersByTimeAsync(5000);
    await saved;
    expect(calls()).toEqual(["/api/git/branch", "/api/git/branch", "/api/git/branch", "/api/git/commit", "/api/git/commit"]);
    expect(startReview).toHaveBeenCalledOnce();
  });
  it("makes no branch when the turn it waited for made one", async () => {
    let lane = dirty("main");
    vi.mocked(post).mockImplementationOnce(() => { lane = dirty("fix"); return Promise.reject(busy); });
    const saved = saveAndReview("l", () => Promise.resolve(lane), ep, "x");
    await vi.advanceTimersByTimeAsync(2000);
    await saved;
    expect(calls()).toEqual(["/api/git/branch", "/api/git/commit"]);
  });
  it("changes nothing after a cancel", async () => {
    vi.mocked(post).mockRejectedValue(busy);
    const saved = saveAndReview("l", () => Promise.resolve(dirty("main")), ep, "x");
    await vi.advanceTimersByTimeAsync(10);
    clearSaving("l");
    await vi.advanceTimersByTimeAsync(5000);
    await saved;
    expect(calls()).toHaveLength(1);
    expect(startReview).not.toHaveBeenCalled();
  });
  it("ends with its lane: nothing is reviewed for one closed while it waited", async () => {
    let lane: Lane | undefined = dirty("fix");
    vi.mocked(post).mockImplementationOnce(() => { lane = undefined; return Promise.reject(busy); });
    const saved = saveAndReview("l", () => Promise.resolve(lane), ep, "x");
    await vi.advanceTimersByTimeAsync(2000);
    await saved;
    expect(calls()).toHaveLength(1);
    expect(startReview).not.toHaveBeenCalled();
  });
  it("is one save when it is cancelled and pressed again at once", async () => {
    vi.mocked(post).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    void saveAndReview("l", () => Promise.resolve(dirty("fix")), ep, "x");
    await vi.advanceTimersByTimeAsync(10);
    clearSaving("l");
    const again = saveAndReview("l", () => Promise.resolve(dirty("fix")), ep, "x");
    await vi.advanceTimersByTimeAsync(5000);
    await again;
    expect(calls()).toHaveLength(3);
    expect(startReview).toHaveBeenCalledOnce();
  });
  it("gives up at its ceiling, and says any other failure at once", async () => {
    vi.mocked(post).mockRejectedValue(busy);
    const saved = saveAndReview("l", () => Promise.resolve(dirty("main")), ep, "x");
    await vi.advanceTimersByTimeAsync(16 * 60 * 1000);
    await saved;
    vi.mocked(post).mockReset().mockRejectedValue(new HttpError("disk full", 500));
    await saveAndReview("l", () => Promise.resolve(dirty("main")), ep, "x");
    expect(calls()).toHaveLength(1);
    expect(startReview).not.toHaveBeenCalled();
  });
});
