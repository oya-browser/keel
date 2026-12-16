// Inspect the check payload sent to the local GitHub stand-in, including its Markdown links.
import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { check } from "../src/githubapp";

const HEAD = "c".repeat(40);
const CHECK_URL = "https://api.github.com/repos/acme/app/check-runs";

afterEach(() => { vi.restoreAllMocks(); });

/** Keep the real request and signing path while capturing the body GitHub would display. */
async function postedCheck(passed: boolean) {
  const requests = vi.spyOn(globalThis, "fetch");
  await check(env, 1, "acme/app", HEAD, passed);
  const post = requests.mock.calls.find(([url, init]) => url === CHECK_URL && init?.method === "POST");
  const payload = JSON.parse(String(post?.[1]?.body));
  expect(payload).toMatchObject({
    name: "Oya Factory", head_sha: HEAD, status: "completed", conclusion: passed ? "success" : "failure",
  });
  return payload.output;
}

it("offers the three installation paths before explaining how to push again", async () => {
  const output = await postedCheck(false);
  expect(output.title).toBe("Not pushed through Oya Factory");
  const [reason, install, recovery] = output.summary.split("\n\n");
  expect(reason).toContain("this commit wasn't pushed by it");
  expect(install).toContain("[Download for macOS](https://github.com/oya-browser/keel-releases/releases/latest/download/OyaFactory.dmg)");
  expect(install).toContain("[download for Windows](https://github.com/oya-browser/keel-releases/releases/latest/download/OyaFactory-setup.exe)");
  expect(install).toContain("[follow the Linux installation guide](https://oyafactory.com/linux/)");
  expect(recovery).toContain("open the branch in Oya Factory");
  expect(recovery).toContain("Create pull request, or Push on an open one");
  expect(recovery).toContain("Ask the admin for an invitation");
  expect(recovery).toContain("Settings › Teams");
});

it("leaves successful checks free of installation instructions", async () => {
  expect(await postedCheck(true)).toEqual({
    title: "Pushed through Oya Factory",
    summary: "This commit was pushed by Oya Factory for a member of the team.",
  });
});
