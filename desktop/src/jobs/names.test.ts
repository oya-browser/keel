// A role is only ever given to a member it belongs to.
import { expect, it } from "vitest";
import { memberName } from "./names";

it("names the part a team member plays", () => {
  expect(memberName("reviewer")).toBe("Review");
});
it("keeps a project's own helper name, even one that is also an object's property", () => {
  expect(memberName("migrations")).toBe("migrations");
  expect(memberName("constructor")).toBe("constructor");
  expect(memberName(null)).toBe("Helper");
});
