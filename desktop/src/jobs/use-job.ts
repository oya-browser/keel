// The job on a lane, for anything that draws one. It reads facts, so streamed text redraws nothing.
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store";
import { jobFacts, jobOf, type Job } from "./model";

export function useJob(lane?: string): Job | undefined {
  const facts = useStore(useShallow((s) => { const l = lane ? s.lanes[lane] : undefined; return l && jobFacts(l, !!s.projects[l.project]?.error); }));
  return useMemo(() => facts && jobOf(facts), [facts]);
}
