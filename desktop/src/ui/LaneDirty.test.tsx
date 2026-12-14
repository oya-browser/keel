// The lane row's count of uncommitted files: what it says, and where it says the files are.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Dirty } from "./LaneDirty";

describe("a lane's uncommitted files", () => {
  it("names the branch the files are on", () => {
    const html = renderToStaticMarkup(<Dirty count={3} branch="fix-login" />);
    expect(html).toContain("3 uncommitted");
    expect(html).toContain('title="3 uncommitted files on keel/fix-login"');
  });

  it("says a shared lane's files are in the project's tree, in the singular for one", () => {
    expect(renderToStaticMarkup(<Dirty count={1} />)).toContain("1 uncommitted file in the project&#x27;s working tree — shared with other lanes");
  });

  it("caps the drawn number and keeps the real one for a screen reader", () => {
    const html = renderToStaticMarkup(<Dirty count={1234} />);
    expect(html).toContain("99+ uncommitted");
    expect(html).toContain(", 1234 uncommitted files");
  });
});
