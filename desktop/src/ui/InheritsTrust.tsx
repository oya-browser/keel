// Said before a project is made or moved into a trusted folder: it will not ask either.
import { useEffect, useState } from "react";
import { trustAbove } from "../trust-from";
import { Banner } from "./kit";

export function InheritsTrust({ folder }: { folder?: string }) {
  const [above, setAbove] = useState<string>();
  useEffect(() => {
    let live = true;
    setAbove(undefined);
    if (folder) void trustAbove(folder).then((found) => { if (live) setAbove(found); });
    return () => { live = false; };
  }, [folder]);
  return above ? <Banner tone="warn">{above} is trusted. Agents will run commands in this project without asking, and its own scripts can run when it opens.</Banner> : null;
}
