import { describe, expect, it } from "vitest";
import { STEPS, detailProblems, inMoreDetails, progressPct, stepOfField, stepProblems, type StepInput } from "./newTenantSteps";

const blank: StepInput = {
  name: "", slug: "", ownerName: "", ownerEmail: "", planId: "", locationCount: 1, maxLocations: 1,
};
const noEmails = { contactEmail: "", billingEmail: "", replyToEmail: "" };

describe("progressPct", () => {
  it("is front-loaded: half for the first step, half of what is left for each next, full at the last", () => {
    expect(STEPS.map((s) => s.title)).toEqual(["Restaurant company", "Owner login", "Plan & invoicing", "Locations"]);
    expect([0, 1, 2, 3, 4].map((n) => progressPct(n))).toEqual([0, 50, 75, 87.5, 100]);
  });
  it("works for any number of steps", () => {
    expect(progressPct(1, 2)).toBe(50);
    expect(progressPct(2, 2)).toBe(100);
    expect(progressPct(3, 3)).toBe(100);
    expect(progressPct(9, 3)).toBe(100);
    expect(progressPct(1, 0)).toBe(0);
  });
});

describe("stepProblems", () => {
  it("asks for the name, then the slug, and a valid org. number", () => {
    // one error for an empty name: the slug fills itself in from it
    expect(stepProblems("company", blank)).toEqual({ name: "Fill this in." });
    expect(stepProblems("company", { ...blank, name: "Roma" })).toEqual({ slug: "Fill this in." });
    expect(stepProblems("company", { ...blank, name: "Roma", slug: "roma", orgProblem: "check digit" })).toEqual({ orgNumber: "check digit" });
    expect(stepProblems("company", { ...blank, name: "Roma", slug: "roma" })).toEqual({});
  });
  it("holds the company step while the slug is taken", () => {
    expect(stepProblems("company", { ...blank, name: "Roma", slug: "roma", slugTaken: "Taken. Try roma-2." })).toEqual({ slug: "Taken. Try roma-2." });
  });
  it("asks for the owner's name and a real email", () => {
    expect(stepProblems("owner", blank)).toEqual({ ownerName: "Fill this in.", ownerEmail: "Fill this in." });
    expect(stepProblems("owner", { ...blank, ownerName: "Lamo", ownerEmail: "lamo@" })).toEqual({ ownerEmail: "Write the email like this: anna@restaurang.se." });
    expect(stepProblems("owner", { ...blank, ownerName: "Lamo", ownerEmail: "lamo@roma.se" })).toEqual({});
  });
  it("lets the details be empty but checks emails that are typed", () => {
    expect(detailProblems(noEmails)).toEqual({});
    expect(detailProblems({ ...noEmails, billingEmail: "nope" })).toEqual({ billingEmail: "Write the email like this: anna@restaurang.se." });
  });
  it("needs a plan, and no more locations than allowed", () => {
    expect(stepProblems("plan", blank)).toEqual({ planId: "Pick a plan." });
    expect(stepProblems("plan", { ...blank, planId: "starter" })).toEqual({});
    const extra = { "free.thenPlanId": "Pick the plan after Free" };
    expect(stepProblems("plan", { ...blank, planId: "free", planExtra: extra })).toEqual(extra);
    expect(stepProblems("plan", { ...blank, planExtra: extra })).toEqual({ planId: "Pick a plan." });
    expect(Object.keys(stepProblems("locations", { ...blank, locationCount: 2 }))).toEqual(["locations"]);
  });
});

describe("stepOfField", () => {
  it("finds the step of every field the API names, or More details", () => {
    expect(stepOfField("address.city")).toBe(0);
    expect(stepOfField("ownerEmail")).toBe(1);
    expect(stepOfField("overrides.limits.phoneAgentMinutesPerMonth")).toBe(2);
    expect(stepOfField("billing.priceSek")).toBe(2);
    expect(stepOfField("locations.0.name")).toBe(3);
    for (const k of ["replyToEmail", "notes"]) {
      expect(stepOfField(k)).toBe(-1);
      expect(inMoreDetails(k)).toBe(true);
    }
    expect(stepOfField("other")).toBe(-1);
  });
});
