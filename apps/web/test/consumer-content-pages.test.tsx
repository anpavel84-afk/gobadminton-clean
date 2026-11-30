import { createElement, type AnchorHTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EditorialPage, LegalPage, documents } from "../src/components/consumer/content/ContentPages";
import { CURRENT_APPLICATION_VERSION } from "../src/lib/releases";
import {
  HELP_PAGE,
  ABOUT_PAGE,
  LEGAL_PAGE,
  LEGAL_DOCUMENTS,
  isLegalDocumentSlug,
} from "@gobadminton/contracts/public-content";

vi.mock("next/link", () => ({ default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => createElement("a", props) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/about" }));

describe("content pages reading footer", () => {
  it("keeps editorial/legal reading layout and does not emit a PROD /releases link on SSR", () => {
    const about = renderToStaticMarkup(createElement(EditorialPage));
    expect(about).toContain("О GoBadminton");
    expect(about).toContain("mobile-reading-footer");
    expect(about).toContain('href="/games"');
    expect(about).toContain('href="/legal"');
    expect(about).toContain('href="/help"');
    expect(about).not.toContain('href="/releases"');
    expect(about).toContain(CURRENT_APPLICATION_VERSION);

    const legal = renderToStaticMarkup(createElement(LegalPage, { document: "terms" }));
    expect(legal).toContain("Пользовательское соглашение");
    expect(legal).toContain("Не опубликовано");
    expect(legal).not.toContain('href="/releases"');
  });

  it("#522 shared public-content: web renders identical accepted copy and slug allowlist", () => {
    expect(documents).toEqual(LEGAL_DOCUMENTS);
    expect(isLegalDocumentSlug("terms")).toBe(true);
    expect(isLegalDocumentSlug("privacy")).toBe(true);
    expect(isLegalDocumentSlug("rules")).toBe(true);
    expect(isLegalDocumentSlug("cookies")).toBe(false);

    const help = renderToStaticMarkup(createElement(EditorialPage, { help: true }));
    expect(help).toContain(HELP_PAGE.title);
    expect(help).toContain(HELP_PAGE.aside.title);
    expect(help).toContain("Контакт пока не опубликован");
    expect(help).toContain('href="/about"');
    expect(help).toContain('href="/my-games"');
    expect(help).toContain('href="/messages"');

    const about = renderToStaticMarkup(createElement(EditorialPage));
    expect(about).toContain(ABOUT_PAGE.lead);
    expect(about).toContain(ABOUT_PAGE.imageBlock.strongLines[0]);

    const index = renderToStaticMarkup(createElement(LegalPage));
    expect(index).toContain(LEGAL_PAGE.availabilityNoteTitle.list);
    expect(index).toContain(LEGAL_PAGE.operatorBody);
    expect(index).toContain(LEGAL_PAGE.statusBadge);

    for (const slug of ["terms", "privacy", "rules"] as const) {
      const html = renderToStaticMarkup(createElement(LegalPage, { document: slug }));
      expect(html).toContain(LEGAL_DOCUMENTS[slug]);
      expect(html).toContain(LEGAL_PAGE.availabilityNoteTitle.indexed);
    }
  });
});
