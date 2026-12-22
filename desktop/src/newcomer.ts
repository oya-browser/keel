// Whether anybody has sent a first message here yet. Until then the window leaves out what only
// means something afterwards: pairing a phone, recommendations, a second layout, trust.
import { useStore } from "./store";

export const useNewcomer = () => useStore((s) => !Object.values(s.lanes).some((l) => l.known));
