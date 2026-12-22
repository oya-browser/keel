// Check user-pasted remotes and picker metadata before starting a project operation.
import { expect, it } from "vitest";
import { HttpError } from "../api";
import { cloneProblem, pickerProblem, repository } from "./model";

const link = "https://github.com/org/demo";
it.each([link, link + ".git", link + "/", "  https://WWW.GITHUB.COM/org/demo.git/  "])(
  "normalizes %s to one public HTTPS remote and a plain folder name", (url) => {
    expect(repository(url)).toEqual({ name: "demo", clone_url: link + ".git" });
  },
);

it.each([
  "http://github.com/org/demo", "https://github.com.other.example/org/demo", "https://user@github.com/org/demo",
  "https://github.com/org/../demo", "git@github.com:org/demo.git", link + "/tree/main", link + "?q=1",
  link + "#readme", link + "%2Fother", link + "\\extra", "https://github.com/org/.git",
  "https://github.com/org/aux.txt", "https://github.com/org/com1.git", "https://github.com/org/..",
  "https://github.com/-org/demo", "https://github.com/org/" + "r".repeat(101),
])("rejects unsafe or ambiguous input %s", (url) => {
  expect(repository(url)).toBeUndefined();
});

it("never accepts a picker row whose remote disagrees with the proposed folder", () => {
  expect(repository(link, "redirect")).toBeUndefined();
  expect(repository(link, "demo")).toBeDefined();
});

it("keeps sign-in, denied access and an offline list distinct", () => {
  expect(pickerProblem(new HttpError("sign-in", 400))).toBe("sign-in");
  expect(pickerProblem(new HttpError("denied", 400))).toBe("denied");
  expect(pickerProblem(new TypeError("fetch failed"))).toBe("offline");
});

it("limits checkout failures to known recovery actions even for unexpected daemon output", () => {
  expect(cloneProblem(new HttpError("missing-git", 400))).toBe("missing-git");
  expect(cloneProblem(new HttpError("exists", 400))).toBe("exists");
  expect(cloneProblem(new HttpError("constructor", 400))).toBe("failed");
  expect(cloneProblem(new HttpError("private detail", 400))).toBe("failed");
});
