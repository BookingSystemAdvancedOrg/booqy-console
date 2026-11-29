import { describe, expect, it } from "vitest";
import { emailPreviewDoc } from "./emailPreview";

describe("emailPreviewDoc", () => {
  it("puts the arrow-pointer rule before the mail, which keeps its own html", () => {
    const doc = emailPreviewDoc('<p><a href="https://x.test">Boka bord</a></p>');
    expect(doc.startsWith("<style>*,*::before,*::after{cursor:default!important}</style>")).toBe(true);
    expect(doc.endsWith("Boka bord</a></p>")).toBe(true);
  });
});
