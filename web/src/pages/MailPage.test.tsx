import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import MailPage from "./MailPage";
import { api, ApiError } from "../api";

vi.mock("../api", async (orig) => ({
  ...(await orig<typeof import("../api")>()),
  api: { mailTemplate: vi.fn(), mailRecipients: vi.fn(), mailPreview: vi.fn(), newsletters: vi.fn(), newsletter: vi.fn(), resumeNewsletter: vi.fn(), operators: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.mailTemplate).mockResolvedValue({ senderName: "Booqy", from: "news@booqy.se", replyTo: "hej@booqy.se" } as never);
  vi.mocked(api.mailRecipients).mockResolvedValue({ count: 2, recipients: [] });
  vi.mocked(api.operators).mockResolvedValue({ operators: [{ username: "op-1", name: "Anna A", email: "anna@booqy.test" }], canChangeEmail: false } as never);
});

describe("MailPage: the preview", () => {
  it("says so when the preview fails, instead of a skeleton forever", async () => {
    vi.mocked(api.mailPreview).mockRejectedValue(new ApiError(503, "service_unavailable", "x"));
    render(<MemoryRouter><MailPage /></MemoryRouter>);
    expect(await screen.findByText(/Booqy's fault/, {}, { timeout: 2000 })).toBeInTheDocument();
    expect(document.querySelector(".mail-preview .skel-lines")).toBeNull();
  });

  it("shows the render when the preview works", async () => {
    vi.mocked(api.mailPreview).mockResolvedValue({ subject: "s", html: "<p>Hej</p>", text: "Hej" });
    render(<MemoryRouter><MailPage /></MemoryRouter>);
    expect(await screen.findByTitle("Email preview", {}, { timeout: 2000 })).toBeInTheDocument();
  });
});

describe("MailPage: the logo picker", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a file dropped on the logo picker takes the picker's path and shows its error", async () => {
    // jsdom loads no pictures: fail every one, as a broken file would
    vi.stubGlobal("Image", class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { setTimeout(() => this.onerror?.(), 0); }
    });
    vi.mocked(api.mailTemplate).mockResolvedValue({
      senderName: "Booqy", from: "news@booqy.se", replyTo: "hej@booqy.se", accentColor: "#1a120e",
      signature: "", footer: "", logo: { kind: "booqy" },
    } as never);
    vi.mocked(api.mailPreview).mockResolvedValue({ subject: "s", html: "<p>Hej</p>", text: "Hej" });
    render(<MemoryRouter initialEntries={["/mail?tab=brand-template"]}><MailPage /></MemoryRouter>);
    const picker = (await screen.findByText("Booqy logo (built in)", {}, { timeout: 2000 })).closest("[data-drop-zone]") as HTMLElement;
    const dt = { dataTransfer: { types: ["Files"], files: [new File(["x"], "logo.png", { type: "image/png" })] } };
    fireEvent.dragEnter(picker, dt);
    expect(screen.getByText("Drop logo here")).toBeInTheDocument();
    fireEvent.drop(picker, dt);
    expect(screen.queryByText("Drop logo here")).toBeNull();
    expect(await screen.findByText(/can't open this file as a picture/)).toBeInTheDocument();
  });
});

describe("MailPage: a stalled send", () => {
  it("reads Stopped in the list and can be resumed", async () => {
    const stuck = { newsletterId: "n1", subject: "Nyheter", body: "Hej", status: "sending" as const, stalled: true,
                    createdAt: "2026-12-01T10:00:00Z", createdBy: "op-1", recipientCount: 2, sentCount: 1, failedCount: 0 };
    vi.mocked(api.newsletters).mockResolvedValue([stuck]);
    vi.mocked(api.newsletter).mockResolvedValue({ newsletter: stuck, recipients: [] });
    vi.mocked(api.resumeNewsletter).mockResolvedValue({ newsletter: stuck });
    render(<MemoryRouter initialEntries={["/mail?tab=sent"]}><MailPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Nyheter" }));
    expect(screen.getAllByText("Stopped").length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole("button", { name: "Resume sending" }));
    expect(api.resumeNewsletter).toHaveBeenCalledWith("n1");
  });
});

describe("MailPage: who sent it", () => {
  it("shows the operator's name, never the id", async () => {
    const letter = (newsletterId: string, createdBy: string) => ({ newsletterId, subject: `News ${newsletterId}`, body: "Hej", status: "sent" as const,
      createdAt: "2026-12-01T10:00:00Z", createdBy, recipientCount: 2, sentCount: 2, failedCount: 0 });
    vi.mocked(api.newsletters).mockResolvedValue([letter("n1", "op-1"), letter("n2", "op-gone")]);
    vi.mocked(api.newsletter).mockResolvedValue({ newsletter: letter("n1", "op-1"), recipients: [] });
    render(<MemoryRouter initialEntries={["/mail?tab=sent"]}><MailPage /></MemoryRouter>);
    expect(await screen.findByText("Anna A")).toBeInTheDocument();
    expect(screen.getByText("A former operator")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "News n1" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Anna A")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/op-1|op-gone/);
  });

  it("names who last saved the brand template", async () => {
    vi.mocked(api.mailTemplate).mockResolvedValue({
      senderName: "Booqy", from: "news@booqy.se", replyTo: "hej@booqy.se", accentColor: "#1a120e", signature: "", footer: "",
      logo: { kind: "booqy" }, updatedAt: "2026-12-01T10:00:00Z", updatedBy: "op-1",
    } as never);
    vi.mocked(api.mailPreview).mockResolvedValue({ subject: "s", html: "<p>Hej</p>", text: "Hej" });
    render(<MemoryRouter initialEntries={["/mail?tab=brand-template"]}><MailPage /></MemoryRouter>);
    expect(await screen.findByText(/^Last saved .* by Anna A$/)).toBeInTheDocument();
  });
});
