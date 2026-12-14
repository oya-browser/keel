// The update dialog opens by itself once per launch, and never for a version the person skipped.
import { describe, expect, it } from "vitest";
import { offers } from "./update";

describe("when the update dialog opens by itself", () => {
  it("opens for a new version nobody has answered", () => {
    expect(offers("0.4.141", null, false)).toBe(true);
  });
  it("stays shut after Remind Me Later until the next launch", () => {
    expect(offers("0.4.141", null, true)).toBe(false);
  });
  it("stays shut for a skipped version and opens for the next one", () => {
    expect(offers("0.4.141", "0.4.141", false)).toBe(false);
    expect(offers("0.4.142", "0.4.141", false)).toBe(true);
  });
});
