import Link from "next/link";
import { ConsumerShell } from "../ConsumerShell";
import { ReleaseLink } from "../ReleaseLink";
import {
  documents,
  editorialPage,
  LEGAL_PAGE,
  type LegalDocumentSlug,
} from "@gobadminton/contracts/public-content";

export { documents };

function ReadingFooter() {
  return (
    <nav className="mobile-reading-footer" aria-label="Навигация по материалам">
      <Link href="/games">← К играм</Link>
      <span className="mobile-reading-footer-links">
        <Link href="/legal">Документы</Link>
        <Link href="/help">Помощь</Link>
        <ReleaseLink />
      </span>
    </nav>
  );
}
export function EditorialPage({ help = false }: { help?: boolean }) {
  const page = editorialPage(help);
  return <ConsumerShell active="none" title={page.shellTitle} mode="local" reading><div className="fr6-content content-page">
    <header className="gb-page-local-header">
      <Link className="back-link" href="/games">← На главную</Link>
    </header>
    <section className="about-hero"><div><span className="eyebrow">{page.eyebrow}</span><h1>{page.title}</h1><p>{page.lead}</p></div><img src="/discovery/badminton-gear.jpg" alt={page.heroImageAlt} /></section>
    <section className="about-content">
      <article><small>{page.articles[0].indexLabel}</small><h2>{page.articles[0].title}</h2><p>{page.articles[0].body}</p><Link href={page.articles[0].link!.href}>{page.articles[0].link!.label}</Link></article>
      <article><small>{page.articles[1].indexLabel}</small><h2>{page.articles[1].title}</h2><p>{page.articles[1].body}</p><Link href={page.articles[1].link!.href}>{page.articles[1].link!.label}</Link></article>
      <div className="about-image-block"><img src="/discovery/badminton-courts.jpg" alt={page.courtsImageAlt} /><span><strong>{page.imageBlock.strongLines[0]}<br />{page.imageBlock.strongLines[1]}</strong></span></div>
      <article><small>{page.articles[2].indexLabel}</small><h2>{page.articles[2].title}</h2><p>{page.articles[2].body}</p></article>
      <aside className="about-service"><small>{page.aside.eyebrow}</small><h3>{page.aside.title}</h3><p>{page.aside.body}</p><Link href={page.aside.links[0].href}>{page.aside.links[0].label}</Link><Link href={page.aside.links[1].href}>{page.aside.links[1].label}</Link></aside>
    </section><ReadingFooter />
  </div></ConsumerShell>;
}
export function LegalPage({ document }: { document?: LegalDocumentSlug }) {
  return <ConsumerShell active="none" title={document ? documents[document] : LEGAL_PAGE.listTitle} mode="local" reading><div className="fr6-content content-page content-page--legal">
    <header className="gb-page-local-header">
      <Link className="back-link" href={document ? "/legal" : "/help"}>← {document ? "К документам" : "К помощи"}</Link>
    </header>
    <article className="legal-document" id="document-top"><header><span className="eyebrow">{LEGAL_PAGE.documentEyebrow}</span><h1>{document ? documents[document] : LEGAL_PAGE.listTitle}</h1><span className="legal-status-badge">{LEGAL_PAGE.statusBadge}</span><p>{LEGAL_PAGE.statusLead}</p></header>
      <nav className="document-toc" aria-label={LEGAL_PAGE.tocLabel}><strong>{LEGAL_PAGE.tocLabel}</strong><a href="#availability">{LEGAL_PAGE.toc[0].label}</a><a href="#contacts">{LEGAL_PAGE.toc[1].label}</a></nav>
      <section id="availability"><h2>{LEGAL_PAGE.availabilityTitle}</h2><div className="document-note" role="status"><strong>{document ? LEGAL_PAGE.availabilityNoteTitle.indexed : LEGAL_PAGE.availabilityNoteTitle.list}</strong><p>{LEGAL_PAGE.availabilityNoteBody}</p></div></section>
      <section id="contacts"><h2>{LEGAL_PAGE.operatorTitle}</h2><p>{LEGAL_PAGE.operatorBody}</p></section>
      <footer className="document-end"><Link href="/legal">{LEGAL_PAGE.allDocumentsLabel}</Link><nav aria-label={LEGAL_PAGE.otherDocumentsLabel}>{Object.entries(documents).filter(([key]) => key !== document).map(([key, title]) => <Link key={key} href={`/legal/${key}`}>{title}</Link>)}</nav></footer>
    </article><ReadingFooter />
  </div></ConsumerShell>;
}
