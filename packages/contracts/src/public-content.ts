/** Shared plain Help / About / legal document copy. No React, DOM, Next, Node, or executable markup. */

export const LEGAL_DOCUMENT_SLUGS = ["terms", "privacy", "rules"] as const;
export type LegalDocumentSlug = (typeof LEGAL_DOCUMENT_SLUGS)[number];

export const LEGAL_DOCUMENTS = {
  terms: "Пользовательское соглашение",
  privacy: "Политика конфиденциальности",
  rules: "Правила сервиса",
} as const satisfies Record<LegalDocumentSlug, string>;

/** Alias retained for web `Object.hasOwn(documents, …)` callers. */
export const documents = LEGAL_DOCUMENTS;

export function isLegalDocumentSlug(value: string): value is LegalDocumentSlug {
  return Object.hasOwn(LEGAL_DOCUMENTS, value);
}

export type PublicContentLink = {
  readonly href: string;
  readonly label: string;
};

export type EditorialArticle = {
  readonly indexLabel: string;
  readonly title: string;
  readonly body: string;
  readonly link: PublicContentLink | null;
};

export type EditorialAside = {
  readonly eyebrow: string;
  readonly title: string;
  readonly body: string;
  readonly links: readonly [PublicContentLink, PublicContentLink];
};

export type EditorialPageContent = {
  readonly shellTitle: string;
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  readonly heroImageAlt: string;
  readonly articles: readonly [EditorialArticle, EditorialArticle, EditorialArticle];
  readonly imageBlock: { readonly strongLines: readonly [string, string] };
  readonly aside: EditorialAside;
  readonly courtsImageAlt: string;
};

export const HELP_PAGE = {
  shellTitle: "Помощь",
  eyebrow: "Помощь",
  title: "Всё начинается с игры",
  lead: "Как найти игру, запросить участие и общаться с игроками.",
  heroImageAlt: "Ракетки и воланы для бадминтона",
  articles: [
    {
      indexLabel: "01 · Участие",
      title: "Заявка и подтверждение",
      body: "Отправьте заявку на странице игры. Дождитесь подтверждения: отправленная заявка сама по себе не означает, что место занято за вами. Актуальный статус смотрите в «Моих играх».",
      link: { href: "/my-games", label: "Мои игры →" },
    },
    {
      indexLabel: "02 · Общение",
      title: "Личные и игровые сообщения",
      body: "Личное сообщение можно отправить без предварительного запроса, если получатель разрешает сообщения и между вами нет блокировки или других ограничений общения. Чат игры доступен её организаторам и подтверждённым участникам до завершения игры.",
      link: { href: "/messages", label: "Сообщения →" },
    },
    {
      indexLabel: "03 · Безопасность",
      title: "Общайтесь спокойно",
      body: "Пожаловаться на игрока или заблокировать личное общение можно из переписки или профиля. Блокировка не отменяет участие в игре и не закрывает общий чат. Не отправляйте пароли, коды входа и данные сессии.",
      link: null,
    },
  ],
  imageBlock: { strongLines: ["Настоящие люди.", "Большой бадминтон."] },
  aside: {
    eyebrow: "Поддержка",
    title: "Контакт пока не опубликован",
    body: "Адрес поддержки пока недоступен. Информация появится здесь после публикации.",
    links: [
      { href: "/about", label: "О сервисе →" },
      { href: "/legal", label: "Документы →" },
    ],
  },
  courtsImageAlt: "Бадминтонные площадки",
} as const satisfies EditorialPageContent;

export const ABOUT_PAGE = {
  shellTitle: "О GoBadminton",
  eyebrow: "О сервисе",
  title: "О GoBadminton",
  lead: "GoBadminton помогает находить игры, партнёров и тренерские занятия. В центре — встреча на площадке.",
  heroImageAlt: "Ракетки и воланы для бадминтона",
  articles: [
    {
      indexLabel: "01 · Идея",
      title: "Сначала игра",
      body: "Выбирайте подходящую игру по времени, месту и условиям. Узнайте подробности и отправьте заявку организатору.",
      link: { href: "/games", label: "Найти игру →" },
    },
    {
      indexLabel: "02 · Общение",
      title: "Один спортивный контекст",
      body: "Игры, игроки, тренерские занятия и общение связаны вокруг реального игрового события.",
      link: { href: "/players", label: "Найти партнёра →" },
    },
    {
      indexLabel: "03 · Принципы",
      title: "Практично и понятно",
      body: "Кто играет, где, когда и на каких условиях — главное для выбора встречи. Статус заявки и подтверждённое участие показаны отдельно.",
      link: null,
    },
  ],
  imageBlock: { strongLines: ["Настоящие люди.", "Большой бадминтон."] },
  aside: {
    eyebrow: "Материалы сервиса",
    title: "Помощь и документы",
    body: "Узнайте, как устроены участие и общение. Доступность документов указана на их страницах.",
    links: [
      { href: "/help", label: "Помощь →" },
      { href: "/legal", label: "Документы →" },
    ],
  },
  courtsImageAlt: "Бадминтонные площадки",
} as const satisfies EditorialPageContent;

export function editorialPage(help: boolean): EditorialPageContent {
  return help ? HELP_PAGE : ABOUT_PAGE;
}

export type LegalPageContent = {
  readonly statusBadge: string;
  readonly statusLead: string;
  readonly tocLabel: string;
  readonly toc: readonly { readonly href: string; readonly label: string }[];
  readonly availabilityTitle: string;
  readonly availabilityNoteTitle: { readonly indexed: string; readonly list: string };
  readonly availabilityNoteBody: string;
  readonly operatorTitle: string;
  readonly operatorBody: string;
  readonly allDocumentsLabel: string;
  readonly otherDocumentsLabel: string;
  readonly listTitle: string;
  readonly documentEyebrow: string;
};

export const LEGAL_PAGE = {
  statusBadge: "Не опубликовано",
  statusLead:
    "Тексты документов готовятся к публикации. Утверждённая редакция и дата её действия пока недоступны.",
  tocLabel: "Содержание",
  toc: [
    { href: "#availability", label: "1. Доступность документов" },
    { href: "#contacts", label: "2. Информация об операторе" },
  ],
  availabilityTitle: "Доступность документов",
  availabilityNoteTitle: {
    indexed: "Документ пока недоступен",
    list: "Документы пока недоступны",
  },
  availabilityNoteBody: "На этой странице нет действующих юридических условий. Текст появится после публикации.",
  operatorTitle: "Информация об операторе",
  operatorBody: "Сведения об операторе и контакт для обращений пока не опубликованы.",
  allDocumentsLabel: "Все документы",
  otherDocumentsLabel: "Другие документы",
  listTitle: "Документы сервиса",
  documentEyebrow: "Документ сервиса",
} as const satisfies LegalPageContent;

/** Honest source/build delivery limit — not a runtime sync claim. */
export const PUBLIC_CONTENT_UPDATE_LIMITS = {
  delivery: "source-build",
  note:
    "Тексты помощи и документов входят в сборку приложения. Уже установленный клиент не получает новые редакции автоматически; актуальная публикация на сайте DEV может отличаться до следующей сборки.",
  notStoreReady: true,
  unpublishedHonest: true,
} as const;
