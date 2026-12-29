// What a team member is called wherever a job is drawn: the plain name of the part it plays.
const ROLE: Record<string, string> = {
  pm: "Scope", designer: "Design", principal: "Plan", reviewer: "Review", security: "Security", qa: "QA", reliability: "Reliability", "oya-browser": "Browser",
};

/** A project's own helpers keep the name they were given; inventing a role for one would mislead. */
export function memberName(member?: string | null): string {
  if (!member) return "Helper";
  return Object.hasOwn(ROLE, member) ? ROLE[member] : member;
}
