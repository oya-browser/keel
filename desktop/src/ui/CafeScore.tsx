// The café's score, in its corner, and what was just earned.
import { levelOf, type Score, type Win } from "../cafe/score";

export function CafeScore({ score, wins }: { score: Score; wins: Win[] }) {
  const { level, into, size } = levelOf(score.points);
  return <div className="cafe-score" title="Finished helpers, passed checks and finished jobs earn points. Kept on this computer.">
    <strong>Level {level}</strong>
    <span className="cafe-bar" role="progressbar" aria-label={`Level ${level}`} aria-valuenow={into} aria-valuemin={0} aria-valuemax={size}><i style={{ transform: `scaleX(${into / size})` }} /></span>
    <span className="num">{into}/{size}</span>
    {score.streak > 1 && <span className="cafe-streak">{score.streak} passes in a row</span>}
    <span className="cafe-wins" aria-hidden="true">{wins.map((win) => <b key={win.key}>+{win.points} {win.text}</b>)}</span>
  </div>;
}
