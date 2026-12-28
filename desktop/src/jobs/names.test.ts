// A crew name is only ever given to a member it belongs to.
import { expect, it } from "vitest";
import { memberName } from "./names";

it("names the plain role first and the crew name beside it", () => {
  expect(memberName("reviewer")).toEqual({ role: "Review", viking: "Skald" });
});
it("keeps a project's own helper name, even one that is also an object's property", () => {
  expect(memberName("migrations")).toEqual({ role: "migrations" });
  expect(memberName("constructor")).toEqual({ role: "constructor" });
  expect(memberName(null)).toEqual({ role: "Helper" });
});
