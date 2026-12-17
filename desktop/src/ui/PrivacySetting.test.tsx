// A keyless build must still explain the default-off desktop activity control.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PrivacySetting } from "./PrivacySetting";

it("shows the separate opt-in without turning it on while settings load", () => {
  const markup = renderToStaticMarkup(<PrivacySetting />);
  expect(markup).toContain("Share desktop activity with Oya");
  expect(markup).toContain("next full UTC day");
  expect(markup).toContain("clears unsent reports");
  expect(markup).not.toContain("checked=");
  expect(markup).not.toContain("sends nothing");
});
