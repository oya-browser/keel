// Each Changes section owns one read. A request for a different checkout, a retry, or
// leaving the tab retires the old result without hiding successful sibling sections.
import { useEffect, useState } from "preact/hooks";
import type { Controller } from "./controller";

/** Treat a failed read differently from an empty response. Ignore completions after cleanup. */
export function loadSection<T>(app: Pick<Controller, "read">, path: string, show: (result: T | "failed") => void) {
  let current = true;
  const draw = (result: T | "failed") => { if (current) show(result); };
  void app.read<T>(path).then(draw, () => draw("failed"));
  return () => { current = false; };
}

/** Retry exactly the failed path and expose a loading state until its own result arrives. */
export function useSection<T>(app: Controller, path: string) {
  const [result, show] = useState<T | "failed">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    show(undefined);
    return loadSection<T>(app, path, show);
  }, [app, path, attempt]);
  return { result, retry: () => setAttempt((n) => n + 1) };
}
