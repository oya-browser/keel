// What a team member is called on the job strip: its plain role first, its crew name beside it.
/** The plain role is what the person reads; the crew name is flavour and never stands alone. */
export interface MemberName { role: string; viking?: string }

const CREW: Record<string, MemberName> = {
  pm: { role: "Scope", viking: "Jarl" },
  designer: { role: "Design", viking: "Runecarver" },
  principal: { role: "Plan", viking: "Shipwright" },
  reviewer: { role: "Review", viking: "Skald" },
  security: { role: "Security", viking: "Shieldbearer" },
  qa: { role: "QA", viking: "Trialmaster" },
  reliability: { role: "Reliability", viking: "Watchman" },
  "oya-browser": { role: "Browser", viking: "Raven" },
};
/** The conversation's own agent, whichever one it is. */
export const MAIN_VIKING = "Smith";

/** A project's own helpers keep the name they were given; inventing a role for one would mislead. */
export function memberName(member?: string | null): MemberName {
  if (!member) return { role: "Helper" };
  return Object.hasOwn(CREW, member) ? CREW[member] : { role: member };
}
