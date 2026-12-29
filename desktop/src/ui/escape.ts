// Escape that acts when it is let go. Acting on the way down moves focus to the composer or the
// agent's terminal while the key still repeats, and the next Escape there stops the agent.
import { useRef, type KeyboardEvent } from "react";

export function useEscape(run: () => void) {
  const armed = useRef(false);
  return {
    onKeyDown: (event: KeyboardEvent) => { if (event.key !== "Escape") return false; event.preventDefault(); event.stopPropagation(); if (!event.repeat) armed.current = true; return true; },
    onKeyUp: (event: KeyboardEvent) => { if (event.key !== "Escape" || !armed.current) return; armed.current = false; event.preventDefault(); event.stopPropagation(); run(); },
  };
}
