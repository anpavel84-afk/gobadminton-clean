/** Optional official venue photo proposal — mirrors accepted web venue-photo-candidates-api + useVenuePhotoCandidate. */
import { sameActor, type Actor } from './participation.ts';
import { cloneDerivativeBytes, type AvatarDerivative } from './profile-avatar.ts';
import { httpsCreditUrl, isVenueId } from './venues.ts';

export const VENUE_CANDIDATE_RIGHTS = 'venue-candidate-rights-v1' as const;
export const VENUE_CANDIDATE_UPLOAD_MAX_BYTES = 512 * 1024;

export type CandidateEvidence = Readonly<{
  creditKind: 'photo';
  creditText: string;
  creditUrl: string;
  sourceUrl: string;
  permissionBasis: string;
  sourceAuthor?: string | null;
  sourceFingerprint?: string | null;
}>;

export type VenuePhotoCandidate = Readonly<{
  id: string;
  venueId: string;
  status: 'awaiting_review' | 'accepted' | 'rejected' | 'withdrawn';
  version: number;
  width: 1200;
  height: 400;
  evidence: CandidateEvidence;
  previewPath: string | null;
}>;

export type VenuePhotoCandidateStage =
  | 'empty'
  | 'preparing'
  | 'prepared'
  | 'confirmed'
  | 'sending'
  | 'unknown'
  | 'settled'
  | 'failed';

export type VenuePhotoCandidatePacket = Readonly<{
  actor: Readonly<Actor>;
  key: string;
  venueId: string;
  rights: typeof VENUE_CANDIDATE_RIGHTS;
  evidence: CandidateEvidence;
  derivative: AvatarDerivative;
  host: string;
  generation: number;
}>;

export type VenuePhotoCandidatePort = {
  upload: (
    packet: VenuePhotoCandidatePacket,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<VenuePhotoCandidate>;
  status: (
    id: string,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<VenuePhotoCandidate>;
  content: (
    candidate: VenuePhotoCandidate,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<Uint8Array>;
  withdraw: (
    id: string,
    key: string,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<VenuePhotoCandidate>;
};

export class VenuePhotoCandidateError extends Error {
  readonly kind: 'network' | 'invalid' | 'authority' | 'business';
  readonly status: number;
  readonly code: string;
  constructor(kind: VenuePhotoCandidateError['kind'], status = 0, code = 'UNKNOWN') {
    super(kind);
    this.name = 'VenuePhotoCandidateError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export const VENUE_CANDIDATE_COPY = Object.freeze({
  title: 'Фото площадки · необязательно',
  hint: 'Предложение фото не меняет фото этой игры. До принятия сотрудником оно приватное; официальная галерея и обложка остаются прежними.',
  pick: 'Выбрать фото площадки',
  formats: 'Исходник: JPEG, PNG, WebP до 10 МиБ и 50 Мп. Подготовим фрагмент 1200 × 400 до 512 КиБ без EXIF и геометок.',
  horizontal: 'Фрагмент площадки по горизонтали',
  vertical: 'Фрагмент площадки по вертикали',
  creditText: 'Подпись фото (Фото: имя автора)',
  creditUrl: 'Ссылка на автора / подпись (HTTPS)',
  sourceUrl: 'Ссылка на источник фото (HTTPS)',
  sourceAuthor: 'Автор источника (необязательно)',
  permissionBasis: 'Основание разрешения на публикацию',
  evidenceNote: 'Укажите реальные источник, автора и основание разрешения. Без обязательных ссылок и прав можно продолжить создание игры без фото площадки.',
  rights: 'Подтверждаю право передать и опубликовать фото и согласие узнаваемых людей. EXIF и геометки будут удалены.',
  confirm: 'Подтвердить фото площадки и права',
  clear: 'Без фото площадки',
  preparing: 'Подготавливаем фото площадки…',
  sending: 'Проверяем предложение фото…',
  confirmedPending: 'Фото подтверждено. Отправка начнётся только после сохранения площадки.',
  confirmedReady: 'Фото подтверждено. Отправьте его отдельно от игры.',
  send: 'Отправить подтверждённое фото',
  retry: 'Проверить / повторить ту же команду фото',
  refresh: 'Обновить статус фото',
  withdraw: 'Снять предложение фото',
  awaiting: 'Фото отправлено на рассмотрение. Оно приватное и ещё не является официальным фото площадки.',
  accepted: 'Фото принято. Официальные фотографии управляются отдельно; снять его здесь нельзя.',
  withdrawn: 'Предложение фото снято. Официальные фото не изменены.',
  rejected: 'Предложение фото отклонено. Официальные фото не изменены.',
  unavailable: 'Фото недоступно: право автора проверяет сервер, в том числе при совпадении с чужой площадкой. Площадка сохранена; создание игры можно продолжить.',
  refused: 'Сервер не подтвердил фото. Проверьте права, источник и текущий статус. Площадка сохранена; создание игры можно продолжить.',
  unknown: 'Результат фото неизвестен. Сохранены те же байты и ключ. Автоматического повтора нет; площадку и игру повторно создавать не нужно.',
  prepareFailed: 'Не удалось подготовить фото. Выберите JPEG, PNG или WebP до 10 МиБ и 50 Мп.',
  previewMissing: 'Кандидат ожидает рассмотрения. Приватный предпросмотр недоступен; обновите статус.',
  venueSaved: 'Площадка сохранена. Действия с фото не создают её или игру повторно.',
  statusLabel: (status: VenuePhotoCandidate['status']) =>
    ({ awaiting_review: 'на рассмотрении', accepted: 'принято', rejected: 'отклонено', withdrawn: 'снято' })[status],
} as const);

const clean = (text: string) => Array.from(text).every(character => {
  const code = character.charCodeAt(0);
  return code > 0x1f && (code < 0x7f || code > 0x9f);
});

const emptyEvidence = (): CandidateEvidence => Object.freeze({
  creditKind: 'photo' as const,
  creditText: '',
  creditUrl: '',
  sourceUrl: '',
  permissionBasis: '',
  sourceAuthor: null,
});

export function emptyCandidateEvidence(): CandidateEvidence {
  return emptyEvidence();
}

export function isCandidateEvidence(value: unknown): value is CandidateEvidence {
  if (!value || typeof value !== 'object') return false;
  const e = value as CandidateEvidence;
  const creditOk = typeof e.creditUrl === 'string' && httpsCreditUrl(e.creditUrl) !== null;
  const sourceOk = typeof e.sourceUrl === 'string' && httpsCreditUrl(e.sourceUrl) !== null;
  return e.creditKind === 'photo' && typeof e.creditText === 'string'
    && e.creditText.startsWith('Фото: ') && e.creditText.trim().length >= 7 && e.creditText.length <= 120 && clean(e.creditText)
    && creditOk && sourceOk && typeof e.permissionBasis === 'string'
    && e.permissionBasis.trim().length > 0 && e.permissionBasis.length <= 600 && clean(e.permissionBasis)
    && !/^(approved|licensed|ok|yes|true)$/i.test(e.permissionBasis.trim())
    && (e.sourceAuthor == null || (typeof e.sourceAuthor === 'string' && e.sourceAuthor.trim().length > 0 && e.sourceAuthor.length <= 120 && clean(e.sourceAuthor)))
    && (e.sourceFingerprint == null || (typeof e.sourceFingerprint === 'string' && /^[a-f0-9]{64}$/.test(e.sourceFingerprint)));
}

function sameEvidence(a: CandidateEvidence, b: CandidateEvidence) {
  return (['creditKind', 'creditText', 'creditUrl', 'sourceUrl', 'permissionBasis', 'sourceAuthor', 'sourceFingerprint'] as const)
    .every(key => (a[key] ?? null) === (b[key] ?? null));
}

function isPhotoId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isVenuePhotoCandidate(value: unknown, venueId: string, id?: string): value is VenuePhotoCandidate {
  if (!value || typeof value !== 'object') return false;
  const row = value as VenuePhotoCandidate;
  return isPhotoId(row.id) && (!id || row.id === id) && row.venueId === venueId && isPhotoId(row.venueId)
    && ['awaiting_review', 'accepted', 'rejected', 'withdrawn'].includes(row.status)
    && row.version === (row.status === 'awaiting_review' ? 1 : 2) && row.width === 1200 && row.height === 400
    && isCandidateEvidence(row.evidence)
    && row.previewPath === (row.status === 'awaiting_review' ? `/v1/me/venue-photo-candidates/${row.id}/content` : null);
}

export function parseVenuePhotoCandidate(value: unknown, venueId: string, id?: string): VenuePhotoCandidate {
  if (!isVenuePhotoCandidate(value, venueId, id)) throw new VenuePhotoCandidateError('invalid');
  return Object.freeze({
    id: value.id,
    venueId: value.venueId,
    status: value.status,
    version: value.version,
    width: 1200,
    height: 400,
    evidence: Object.freeze({ ...value.evidence }),
    previewPath: value.previewPath,
  });
}

/** Gallery evidence headers — UTF-8 percent-encoded ASCII ByteStrings, matching web upload. */
export function candidateEvidenceHeaders(evidence: CandidateEvidence): Record<string, string> {
  const optional = (text: string | null | undefined) => text == null ? 'null' : encodeURIComponent(text);
  return {
    'X-Photo-Rights': VENUE_CANDIDATE_RIGHTS,
    'X-Gallery-Credit-Kind': 'photo',
    'X-Gallery-Credit-Text': encodeURIComponent(evidence.creditText),
    'X-Gallery-Credit-Url': encodeURIComponent(evidence.creditUrl),
    'X-Gallery-Source-Url': encodeURIComponent(evidence.sourceUrl),
    'X-Gallery-Source-Author': optional(evidence.sourceAuthor),
    'X-Gallery-Permission-Basis': encodeURIComponent(evidence.permissionBasis),
    'X-Gallery-Source-Fingerprint': evidence.sourceFingerprint ?? 'null',
  };
}

export function admitCandidateUpload(derivative: AvatarDerivative | null | undefined): AvatarDerivative {
  if (!derivative || !['image/jpeg', 'image/png', 'image/webp'].includes(derivative.mime)) {
    throw new VenuePhotoCandidateError('invalid');
  }
  const n = derivative.bytes.byteLength;
  if (!Number.isSafeInteger(n) || n < 1 || n > VENUE_CANDIDATE_UPLOAD_MAX_BYTES) {
    throw new VenuePhotoCandidateError('invalid');
  }
  return derivative;
}

export type VenuePhotoCandidateSnapshot = {
  actor: Actor | null;
  host: string;
  stage: VenuePhotoCandidateStage;
  evidence: CandidateEvidence;
  rights: boolean;
  crop: Readonly<{ x: number; y: number }>;
  prepared: AvatarDerivative | null;
  preview: Uint8Array | null;
  previewMime: AvatarDerivative['mime'] | null;
  receipt: VenuePhotoCandidate | null;
  notice: string | null;
  canCorrectUpload: boolean;
  busy: boolean;
  canonicalVenueId: string;
  /** Bumps on AppState foreground transitions — local prepare/picker effects restart once. */
  foregroundGen: number;
};

/** Actor/host/view/authority fence for picker + local prepare — survives AppState, not remount/ABA. */
export type VenuePhotoCandidateLocalPermit = Readonly<{
  actor: Actor;
  host: string;
  authorityGen: number;
  viewGen: number;
}>;

const initial = (actor: Actor | null = null, host = '', foregroundGen = 0): VenuePhotoCandidateSnapshot => ({
  actor,
  host,
  stage: 'empty',
  evidence: emptyEvidence(),
  rights: false,
  crop: Object.freeze({ x: 0.5, y: 0.5 }),
  prepared: null,
  preview: null,
  previewMime: null,
  receipt: null,
  notice: null,
  canCorrectUpload: false,
  busy: false,
  canonicalVenueId: '',
  foregroundGen,
});

/**
 * Native create-game optional venue photo proposal.
 * Separate from game cover and comment photos. Upload only after canonical venue id;
 * 200 reuse never invents ownership. UNKNOWN holds exact key — no auto replay.
 */
export class VenuePhotoCandidateCoordinator {
  private state = initial();
  private listeners = new Set<() => void>();
  private generation = 0;
  private boundView: number | null = null;
  private viewGen = 0;
  private foreground = true;
  private foregroundGen = 0;
  private packet: VenuePhotoCandidatePacket | null = null;
  private owned: VenuePhotoCandidate | null = null;
  private withdrawal: { id: string; key: string; version: 1 } | null = null;
  private running = false;
  private attemptSerial = 0;
  private port: VenuePhotoCandidatePort;
  private random: () => string;

  constructor(port: VenuePhotoCandidatePort, random: () => string) {
    this.port = port;
    this.random = random;
  }

  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private show(patch: Partial<VenuePhotoCandidateSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(fn => fn());
  }

  private current(actor: Actor | null = this.state.actor) {
    return sameActor(actor, this.state.actor);
  }

  private locked() {
    return this.state.busy || this.running
      || this.state.stage === 'sending' || this.state.stage === 'unknown'
      || this.state.receipt?.status === 'awaiting_review';
  }

  /** Whether the optional photo UI should remain visible after new-venue compose closes. */
  shouldShow = () => {
    if (!this.state.actor) return false;
    if (this.state.canonicalVenueId || this.state.receipt) return true;
    return this.state.stage !== 'empty' || this.state.prepared !== null || Boolean(this.packet);
  };

  /**
   * Capture actor/host/view/authority for an in-flight system picker or local prepare.
   * AppState background does not retire the permit; unmount/actor/host/authority does.
   */
  captureLocalPermit = (): VenuePhotoCandidateLocalPermit | null => {
    const actor = this.state.actor;
    if (!actor || this.boundView === null) return null;
    return Object.freeze({
      actor: Object.freeze({ ...actor }),
      host: this.state.host,
      authorityGen: this.generation,
      viewGen: this.boundView,
    });
  };

  /** Pending identity while the OS library may background the app. */
  localPermitPending = (permit: VenuePhotoCandidateLocalPermit) =>
    this.current(permit.actor)
    && this.state.host === permit.host
    && this.generation === permit.authorityGen
    && this.boundView !== null
    && this.boundView === permit.viewGen;

  /** Accept local picker/prepare result — same pending identity and app foreground again. */
  localPermitLive = (permit: VenuePhotoCandidateLocalPermit) =>
    this.localPermitPending(permit) && this.foreground;

  bindView = (): (() => void) => {
    const viewGen = ++this.viewGen;
    this.boundView = viewGen;
    return () => {
      if (this.boundView === viewGen) this.boundView = null;
      this.viewGen++;
      // In-flight / UNKNOWN: keep exact packet; never auto-replay on blur.
      if (this.state.stage === 'sending') {
        this.running = false;
        this.show({
          stage: 'unknown',
          busy: false,
          preview: null,
          previewMime: null,
          notice: VENUE_CANDIDATE_COPY.unknown,
        });
      }
    };
  };

  setForeground = (active: boolean) => {
    if (active === this.foreground) return;
    this.foreground = active;
    this.foregroundGen++;
    // Notify subscribers so local prepare/picker effects can restart once on genuine return.
    this.show({ foregroundGen: this.foregroundGen });
  };

  /** Create-game city/host fence — remount with same host is a no-op. */
  bumpHost = (host = '') => {
    if (host && this.state.host === host) return;
    this.retireAuthority();
    this.show({
      ...initial(this.state.actor, host, this.foregroundGen),
      actor: this.state.actor,
      host,
      foregroundGen: this.foregroundGen,
    });
  };

  setActor(actor: Actor | null) {
    if (sameActor(actor, this.state.actor) || !actor && !this.state.actor) return;
    this.retireAuthority();
    this.state = initial(actor ? Object.freeze({ ...actor }) : null, '', this.foregroundGen);
    this.show({});
  }

  forget = () => {
    this.retireAuthority();
    this.boundView = null;
    this.viewGen++;
    this.foreground = true;
    this.foregroundGen++;
    this.state = initial(null, '', this.foregroundGen);
    this.show({});
  };

  private retireAuthority() {
    this.generation++;
    this.packet = null;
    this.owned = null;
    this.withdrawal = null;
    this.running = false;
    this.attemptSerial++;
  }

  private leaseLive(actor: Actor) {
    return this.current(actor)
      && this.boundView !== null
      && this.foreground;
  }

  updateEvidence = (patch: Partial<CandidateEvidence>) => {
    if (!this.state.actor || this.locked()) return;
    if (!this.edit()) return;
    const next = {
      creditKind: 'photo' as const,
      creditText: patch.creditText !== undefined ? patch.creditText.slice(0, 120) : this.state.evidence.creditText,
      creditUrl: patch.creditUrl !== undefined ? patch.creditUrl.slice(0, 300) : this.state.evidence.creditUrl,
      sourceUrl: patch.sourceUrl !== undefined ? patch.sourceUrl.slice(0, 300) : this.state.evidence.sourceUrl,
      permissionBasis: patch.permissionBasis !== undefined ? patch.permissionBasis.slice(0, 600) : this.state.evidence.permissionBasis,
      sourceAuthor: patch.sourceAuthor !== undefined
        ? (patch.sourceAuthor ? patch.sourceAuthor.slice(0, 120) : null)
        : (this.state.evidence.sourceAuthor ?? null),
      sourceFingerprint: this.state.evidence.sourceFingerprint ?? null,
    };
    this.show({ evidence: Object.freeze(next), notice: null });
  };

  setRights = (next: boolean) => {
    if (!this.state.actor || this.locked()) return;
    if (!this.edit()) return;
    this.show({ rights: next, notice: null });
  };

  setCrop = (crop: { x: number; y: number }) => {
    if (!this.state.actor || this.locked()) return;
    if (!this.edit()) return;
    this.show({
      crop: Object.freeze({
        x: Math.min(1, Math.max(0, crop.x)),
        y: Math.min(1, Math.max(0, crop.y)),
      }),
      prepared: null,
      preview: null,
      previewMime: null,
      stage: this.state.stage === 'empty' ? 'empty' : 'preparing',
      notice: null,
    });
  };

  /** Local prepare complete — bytes stay in coordinator memory only. */
  setPrepared = (
    derivative: AvatarDerivative | null,
    failed = false,
    permit?: VenuePhotoCandidateLocalPermit,
  ) => {
    if (permit && !this.localPermitLive(permit)) return;
    if (!this.state.actor || this.locked() && this.state.stage !== 'preparing') return;
    if (this.state.stage === 'sending' || this.state.stage === 'unknown' || this.state.receipt?.status === 'awaiting_review') return;
    if (!derivative) {
      this.show({
        prepared: null,
        preview: null,
        previewMime: null,
        stage: failed ? 'failed' : (this.state.stage === 'preparing' ? 'empty' : this.state.stage),
        notice: failed ? VENUE_CANDIDATE_COPY.prepareFailed : this.state.notice,
      });
      return;
    }
    try {
      const admitted = admitCandidateUpload(derivative);
      const bytes = cloneDerivativeBytes(admitted.bytes);
      this.show({
        prepared: Object.freeze({ mime: admitted.mime, bytes }),
        preview: bytes,
        previewMime: admitted.mime,
        stage: 'prepared',
        notice: null,
        canCorrectUpload: false,
      });
    } catch {
      this.show({
        prepared: null,
        preview: null,
        previewMime: null,
        stage: 'failed',
        notice: VENUE_CANDIDATE_COPY.prepareFailed,
      });
    }
  };

  markPreparing = (permit?: VenuePhotoCandidateLocalPermit) => {
    if (permit && !this.localPermitPending(permit)) return;
    if (!this.state.actor || this.locked()) return;
    if (!this.edit()) return;
    this.show({ stage: 'preparing', prepared: null, preview: null, previewMime: null, notice: null });
  };

  clear = () => {
    if (!this.edit()) return;
    this.packet = null;
    this.show({
      prepared: null,
      preview: null,
      previewMime: null,
      stage: 'empty',
      rights: false,
      evidence: emptyEvidence(),
      notice: null,
      canCorrectUpload: false,
      crop: Object.freeze({ x: 0.5, y: 0.5 }),
    });
  };

  /** Invalidate confirmation so field edits / re-crop can proceed. */
  edit = () => {
    if (!this.state.actor || this.locked()) return false;
    this.packet = null;
    this.withdrawal = null;
    this.owned = null;
    this.show({
      receipt: null,
      rights: this.state.rights,
      stage: this.state.prepared ? 'prepared' : (this.state.stage === 'preparing' ? 'preparing' : 'empty'),
      notice: null,
      canCorrectUpload: false,
      canonicalVenueId: this.state.canonicalVenueId,
    });
    return true;
  };

  get canConfirm() {
    return Boolean(this.state.actor)
      && !this.locked()
      && Boolean(this.state.prepared)
      && this.state.rights
      && isCandidateEvidence(this.state.evidence);
  }

  confirm = () => {
    const actor = this.state.actor;
    if (!actor || this.locked() || !this.state.prepared || !this.state.rights || !isCandidateEvidence(this.state.evidence)) return false;
    const evidence = Object.freeze({
      ...this.state.evidence,
      permissionBasis: this.state.evidence.permissionBasis.trim(),
      sourceAuthor: this.state.evidence.sourceAuthor?.trim() || null,
    });
    this.packet = Object.freeze({
      actor: Object.freeze({ ...actor }),
      key: this.random(),
      venueId: this.state.canonicalVenueId,
      rights: VENUE_CANDIDATE_RIGHTS,
      evidence,
      derivative: Object.freeze({
        mime: this.state.prepared.mime,
        bytes: cloneDerivativeBytes(this.state.prepared.bytes),
      }),
      host: this.state.host,
      generation: this.generation,
    });
    this.show({
      stage: 'confirmed',
      notice: this.state.canonicalVenueId
        ? VENUE_CANDIDATE_COPY.confirmedReady
        : VENUE_CANDIDATE_COPY.confirmedPending,
    });
    return true;
  };

  /**
   * Bind canonical venue after real POST create (200/201). Never for 409 catalog select.
   * Ownership is server-side only — reuse of a foreign venue yields 404, not client authority.
   */
  submitForVenue = (venueId: string) => {
    if (!this.state.actor || !isVenueId(venueId)) return;
    if (this.state.canonicalVenueId && this.state.canonicalVenueId !== venueId) return;
    this.show({ canonicalVenueId: venueId });
    const p = this.packet;
    if (!p || p.venueId || this.owned || this.running) return;
    if (p.generation !== this.generation || p.host !== this.state.host) return;
    this.packet = Object.freeze({ ...p, venueId });
    void this.perform('upload');
  };

  send = () => {
    if (this.state.stage !== 'confirmed') return;
    void this.perform('upload');
  };

  retry = () => {
    if (this.state.stage !== 'unknown') return;
    void this.perform(this.withdrawal ? 'withdraw' : this.owned ? 'refresh' : 'upload');
  };

  refresh = () => { void this.perform('refresh'); };
  withdraw = () => { void this.perform('withdraw'); };

  private async perform(action: 'upload' | 'refresh' | 'withdraw') {
    const actor = this.state.actor;
    if (!actor || this.running) return;
    const p = this.packet;
    const known = this.owned;
    if (action === 'upload' && (!p || !p.venueId || p.host !== this.state.host
      || p.generation !== this.generation || !sameActor(p.actor, actor) || this.withdrawal || known)) return;
    if (action !== 'upload' && !known) return;
    if (action === 'withdraw') {
      if (known?.status !== 'awaiting_review' || known.version !== 1) return;
      this.withdrawal ??= { id: known.id, key: this.random(), version: 1 };
    }
    const epoch = this.generation;
    const attempt = ++this.attemptSerial;
    this.running = true;
    this.show({
      busy: true,
      stage: 'sending',
      canCorrectUpload: action === 'upload' ? false : this.state.canCorrectUpload,
      preview: action === 'upload' ? this.state.preview : null,
      previewMime: action === 'upload' ? this.state.previewMime : null,
      notice: null,
    });
    /** In-flight mutation fence — requires running. */
    const owns = () =>
      this.attemptSerial === attempt
      && this.generation === epoch
      && this.current(actor)
      && this.running;
    const live = () => this.leaseLive(actor) && owns();
    try {
      let result: VenuePhotoCandidate;
      if (action === 'upload') {
        result = await this.port.upload(p!, actor, () => live());
      } else if (action === 'withdraw') {
        result = await this.port.withdraw(known!.id, this.withdrawal!.key, actor, () => live());
      } else {
        result = await this.port.status(known!.id, actor, () => live());
      }
      if (!owns()) return;
      if (!isVenuePhotoCandidate(result, this.state.canonicalVenueId || result.venueId, known?.id)
        || (known && result.version < known.version)
        || (action === 'upload' && (result.status !== 'awaiting_review' || !sameEvidence(result.evidence, p!.evidence)))
        || (action === 'withdraw' && result.status !== 'withdrawn')) {
        this.show({
          stage: 'unknown',
          busy: false,
          preview: null,
          previewMime: null,
          notice: VENUE_CANDIDATE_COPY.unknown,
        });
        this.running = false;
        return;
      }
      this.owned = result;
      const notice = result.status === 'awaiting_review' ? VENUE_CANDIDATE_COPY.awaiting
        : result.status === 'accepted' ? VENUE_CANDIDATE_COPY.accepted
          : result.status === 'withdrawn' ? VENUE_CANDIDATE_COPY.withdrawn
            : VENUE_CANDIDATE_COPY.rejected;
      this.show({
        receipt: result,
        stage: this.withdrawal && result.status === 'awaiting_review' ? 'unknown' : 'settled',
        busy: false,
        preview: null,
        previewMime: null,
        notice,
        canCorrectUpload: false,
      });
      this.running = false;
      if (result.status === 'awaiting_review') {
        // Exact view + foreground lifetime at content admission — not merely "some" live view later.
        const contentView = this.boundView;
        const contentFg = this.foregroundGen;
        const contentOwns = () =>
          this.attemptSerial === attempt
          && this.generation === epoch
          && this.current(actor)
          && this.owned?.id === result.id
          && this.owned?.status === 'awaiting_review'
          && contentView !== null
          && this.boundView === contentView
          && this.foreground
          && this.foregroundGen === contentFg;
        if (!contentOwns()) return;
        try {
          const bytes = await this.port.content(
            result,
            actor,
            () => contentOwns(),
          );
          if (!contentOwns()) return;
          if (!bytes.byteLength || bytes.byteLength > 5 * 1024 * 1024) throw new VenuePhotoCandidateError('invalid');
          const copy = cloneDerivativeBytes(bytes);
          this.show({ preview: copy, previewMime: 'image/png', notice: VENUE_CANDIDATE_COPY.awaiting });
        } catch {
          if (contentOwns()) this.show({ notice: VENUE_CANDIDATE_COPY.previewMissing });
        }
      }
    } catch (e) {
      if (!owns()) return;
      this.running = false;
      const authFail = (e instanceof VenuePhotoCandidateError && e.kind === 'authority')
        || (e instanceof Error && e.name === 'NativeAuthError');
      const status = e instanceof VenuePhotoCandidateError ? e.status : 0;
      const definiteClient = authFail
        || (e instanceof VenuePhotoCandidateError && e.kind === 'business'
          && status >= 400 && status < 500 && status !== 408 && status !== 409);
      if (definiteClient) {
        this.show({
          stage: action === 'upload' ? 'failed' : 'unknown',
          busy: false,
          preview: null,
          previewMime: null,
          canCorrectUpload: action === 'upload' && status === 422,
          notice: status === 404 ? VENUE_CANDIDATE_COPY.unavailable : VENUE_CANDIDATE_COPY.refused,
        });
        return;
      }
      this.show({
        stage: 'unknown',
        busy: false,
        preview: null,
        previewMime: null,
        notice: VENUE_CANDIDATE_COPY.unknown,
      });
    }
  }
}
