import type { Plan } from "../types";

/** The names of the plan ids until the list is there (the ids stayed when the plans became Bas, Plus and Pro). */
const PLAN_NAMES: Record<string, string> = { starter: "Bas", plus: "Plus", growth: "Pro" };

/** A plan's display name from the plans list (as the Plan tab shows it); the known name, else the id capitalised, until the list is there. */
export function planName(planId: string | null | undefined, plans?: Plan[] | null): string {
  if (!planId) return "";
  return plans?.find((p) => p.planId === planId)?.name || PLAN_NAMES[planId] || planId.charAt(0).toUpperCase() + planId.slice(1);
}
