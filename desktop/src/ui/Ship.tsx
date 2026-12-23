// The chat's one door to a pull request: a single button that does the git for you.
import { useStore } from "../store";
import { usePrRun, useReview } from "../prereview";
import { clearSaving, ship, shareKey, shareOffer, STEP_WORDS, useSaving } from "../ship";
import { Working } from "./Working";
import { Icon } from "./icons";
import { freshLane, PrLink, saveHolder } from "./PreReview";
import type { Endpoint } from "../api";
import { usePlain } from "../plain";

const COPY = {
  open: { text: "Not shared yet.", button: "Open pull request" },
  update: { text: "New changes since the pull request.", button: "Update pull request" },
};
/** A chat lane's words: a version saved to GitHub, never a pull request. */
const PLAIN = {
  open: { text: "Only on this computer so far.", button: "Save to GitHub" },
  update: { text: "New changes since your last save.", button: "Save new changes" },
};
const CLOSE = "Hide until there are new changes";

/** The one line: what can be shared, the save under way and what it waits for, or why it failed. */
function ShipRow({ lane, plain, words, go, close }: { lane: string; plain: boolean; words: { text: string; button: string }; go: () => void; close: () => void }) {
  const { step, waiting, error } = useSaving(lane) ?? {};
  const holder = useStore((s) => (waiting ? saveHolder(s.lanes, lane) : ""));
  if (step) return (
    <div className="ship-row">
      <Working /><span className="ship-text" role="status">{holder ? `Saves by itself when ${holder} finishes.` : STEP_WORDS[step]}</span>
      {holder && <button className="link ship-go" onClick={() => clearSaving(lane)}>Cancel</button>}
    </div>
  );
  const failed = error && `${plain ? "Couldn’t save to GitHub" : "Didn’t work"}: ${error.split(/\n|\s+hint:/)[0].trim()}`;
  return (
    <div className="ship-row">
      <span className="ship-text" title={error}>{failed || words.text}</span>
      <button className="link ship-go" onClick={go}>{error ? "Try again" : words.button}</button>
      <button className="ghost review-close" aria-label={CLOSE} title={CLOSE} onClick={close}><Icon name="x" size={14} /></button>
    </div>
  );
}

/** Shown while the lane is idle and has work its base or its pull request lacks, until it is
 *  shared or closed. A pull request already open keeps its link here after its result is closed. */
export function ShipCard({ lane, ep, wt }: { lane: string; ep: Endpoint; wt?: string }) {
  const l = useStore((s) => s.lanes[lane]);
  const run = usePrRun(ep, wt), review = useReview(lane, ep, wt);
  const saving = useSaving(lane), step = saving?.step, error = saving?.error;
  const plain = usePlain(lane);
  const words = plain ? PLAIN : COPY;
  if (!l?.git?.is_repo || (l.running && !saving?.waiting) || l.submitting || run || review?.review) return null;
  const git = l.git, offer = shareOffer(git, l.shipDismissed);
  // The same door for more changes: opening finds the pull request and sends it the new commits.
  const go = () => void ship(lane, () => freshLane(lane), ep);
  const close = () => { clearSaving(lane); useStore.getState().dismissShip(lane, shareKey(git)); };
  const card = (offer || step || error) && <ShipRow lane={lane} plain={plain} words={words[offer ?? "open"]} go={go} close={close} />;
  if (!card && !git.pr) return null;
  return (
    <div className="strip review-strip ship-card" role="region" aria-label="Share your changes">
      {git.pr && <div className="ship-row ship-shared"><span className="small muted">{plain ? "On GitHub" : "Pull request"}</span><PrLink link={git.pr.url} /></div>}
      {card}
    </div>
  );
}
