/** The New customer form as steps: what each step asks for, when it counts
 * as done, and how full the progress bar is. Pure, so it is tested alone. */

export const STEPS = [
  { id: "company", title: "Restaurant company" },
  { id: "owner", title: "Owner login" },
  { id: "plan", title: "Plan & invoicing" },
  { id: "locations", title: "Locations" },
] as const;

export type StepId = (typeof STEPS)[number]["id"];

/** Front-loaded: the first step fills half the bar, each next one half of
 * what is left, and the last one fills it (4 steps: 50, 75, 87.5, 100). */
export function progressPct(done: number, total: number = STEPS.length): number {
  if (total <= 0 || done <= 0) return 0;
  if (done >= total) return 100;
  return 100 * (1 - 0.5 ** done);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailProblem = (v: string) => (v && !EMAIL.test(v.trim()) ? "Write the email like this: anna@restaurang.se." : undefined);

export interface StepInput {
  name: string; slug: string; orgProblem?: string;
  /** Another customer has the slug: what to say (the API still decides). */
  slugTaken?: string;
  ownerName: string; ownerEmail: string;
  planId: string;
  locationCount: number; maxLocations: number;
  /** More problems of the plan step (the Free period's plan and price after it), by field key. */
  planExtra?: Record<string, string>;
}

/** What stops a step from being done, by the field key the form uses
 * (the same keys the API reports). Empty = the step is done. */
export function stepProblems(step: StepId, s: StepInput): Record<string, string> {
  const out: Record<string, string | undefined> = {};
  if (step === "company") {
    if (!s.name.trim()) out.name = "Fill this in.";
    // the slug fills itself in from the name: only its own problem once there is a name
    if (s.name.trim()) out.slug = s.slug ? s.slugTaken : "Fill this in.";
    out.orgNumber = s.orgProblem;
  } else if (step === "owner") {
    if (!s.ownerName.trim()) out.ownerName = "Fill this in.";
    out.ownerEmail = s.ownerEmail.trim() ? emailProblem(s.ownerEmail) : "Fill this in.";
  } else if (step === "plan") {
    if (!s.planId) out.planId = "Pick a plan.";
    else Object.assign(out, s.planExtra);
  } else if (step === "locations") {
    if (s.locationCount > s.maxLocations) out.locations = `The plan allows ${s.maxLocations}. Remove one, or raise Locations in Plan & invoicing.`;
  }
  return filled(out);
}

const filled = (out: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(out).filter((e): e is [string, string] => !!e[1]));

/** The optional emails under "More details": empty is fine, a typed one must look like one. */
export function detailProblems(s: { contactEmail: string; billingEmail: string; replyToEmail: string }): Record<string, string> {
  return filled({ contactEmail: emailProblem(s.contactEmail), billingEmail: emailProblem(s.billingEmail), replyToEmail: emailProblem(s.replyToEmail) });
}

/** The fields under "More details", after the steps. */
export const inMoreDetails = (key: string) => ["contactEmail", "contactPhone", "billingEmail", "senderName", "replyToEmail", "notes"].includes(key);

/** The step a field (as the API names it) lives in, so an error opens it. */
export function stepOfField(key: string): number {
  const k = key.split(".")[0];
  if (["name", "slug", "legalName", "orgNumber", "vatNumber", "address"].includes(k)) return 0;
  if (k.startsWith("owner")) return 1;
  if (k === "planId" || k === "overrides" || k === "billing" || k === "free") return 2;
  if (k === "locations") return 3;
  return -1;
}
