import { ParticipationError, sameActor, type Actor } from './participation.ts';
import type { Venue } from './game-management.ts';
import { isVenueId } from './venues.ts';

/** Accepted-web create-game new-venue field caps. */
export const NEW_VENUE_NAME_MAX = 300 as const;
export const NEW_VENUE_ADDRESS_MAX = 1000 as const;

export const NEW_VENUE_COPY = Object.freeze({
  add: 'Добавить площадку',
  title: 'Новая площадка',
  name: 'Название площадки',
  address: 'Адрес',
  latitude: 'Широта',
  longitude: 'Долгота',
  submit: 'Сохранить площадку',
  cancel: 'К выбору из каталога',
  bookingNote: 'Новая площадка ещё не проверена. Бронирование корта — отдельно с площадкой, не через приложение.',
  duplicateTitle: 'Похожие площадки в каталоге',
  duplicateHint: 'Выберите уже существующую площадку или вернитесь к правке полей. Создать «другую» осознанно в этом шаге нельзя.',
  selectCandidate: 'Выбрать эту площадку',
  editFields: 'Исправить данные',
  sending: 'Сохраняем площадку…',
  unknown: 'Не удалось подтвердить сохранение площадки. Можно повторить только ту же отправку с прежними данными. Автоматически не повторяем.',
  reconcile: 'Повторить прежнее сохранение площадки',
  refused: 'Не удалось сохранить площадку. Проверьте данные или выберите известную площадку в городе.',
  auth: 'Вход или разрешение на сохранение истекли. Обновите проверку входа.',
  selected: (name: string, detail: { outcome: 'reused' | 'created'; lifecycleState: 'unverified' | 'verified' }) => {
    if (detail.outcome === 'reused' && detail.lifecycleState === 'verified') {
      return `Выбрана площадка: ${name}. Бронирование корта — отдельно с площадкой, не через приложение. Остальные поля формы сохранены.`;
    }
    if (detail.outcome === 'reused') {
      return `Выбрана площадка: ${name}. Площадка ещё не проверена; бронирование корта — отдельно. Остальные поля формы сохранены.`;
    }
    return `Выбрана площадка: ${name}. Новая площадка не прошла проверку; бронирование корта — отдельно. Остальные поля формы сохранены.`;
  },
  candidateSelected: (name: string) =>
    `Выбрана площадка из каталога: ${name}. Остальные поля формы сохранены.`,
} as const);

export type NewVenueDraft = Readonly<{
  name: string;
  address: string;
  latitude: string;
  longitude: string;
}>;

export type NewVenueBody = Readonly<{
  cityId: string;
  name: string;
  address: string;
  timezone: string;
  latitude: number;
  longitude: number;
}>;

/** Immutable create packet — actor/session/view/foreground/context at press time. */
export type NewVenuePacket = Readonly<{
  actor: Readonly<Actor>;
  key: string;
  body: NewVenueBody;
  viewGen: number;
  contextSerial: number;
  foregroundGen: number;
}>;

export type NewVenueLease = Readonly<{
  actor: Actor;
  viewGen: number;
  contextSerial: number;
  foregroundGen: number;
  cityId: string;
  timezone: string;
}>;

export type NewVenueCreated = Readonly<Venue & {
  lifecycleState: 'unverified' | 'verified';
  outcome: 'reused' | 'created';
}>;

export type NewVenueCandidate = Readonly<Venue & {
  lifecycleState: 'unverified' | 'verified';
}>;

export type NewVenueSnapshot = {
  actor: Actor | null;
  mode: 'idle' | 'compose' | 'duplicate';
  draft: NewVenueDraft;
  cityId: string | null;
  timezone: string | null;
  candidates: NewVenueCandidate[];
  command?: { packet: NewVenuePacket; status: 'sending' | 'unknown' };
  notice: string | null;
  lastAdmittedId: string | null;
};

export type NewVenuePort = {
  /**
   * Transport create. `permit` is rechecked after token await, immediately before the wire call.
   * Returns 200 reuse or 201 created; throws NewVenueError for definite/ambiguous failures.
   */
  send: (
    packet: NewVenuePacket,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<NewVenueCreated>;
  /** Apply returned/selected venue into the live create-game draft without publishing. */
  admit: (venue: Venue, notice: string, live: () => boolean) => boolean;
  /**
   * After real POST success (200/201) only — never 409 catalog select.
   * Optional photo proposal may start; ownership remains server-enforced.
   */
  afterCreate?: (created: NewVenueCreated, live: () => boolean) => void;
};

export class NewVenueError extends Error {
  readonly kind: 'network' | 'invalid' | 'authority' | 'business' | 'duplicate' | 'stale';
  readonly status: number;
  readonly code: string;
  readonly candidates: NewVenueCandidate[];
  constructor(
    kind: NewVenueError['kind'],
    status = 0,
    code = 'UNKNOWN',
    candidates: NewVenueCandidate[] = [],
  ) {
    super(kind);
    this.name = 'NewVenueError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.candidates = candidates;
  }
}

const emptyDraft = (): NewVenueDraft =>
  Object.freeze({ name: '', address: '', latitude: '', longitude: '' });

const initial = (actor: Actor | null = null): NewVenueSnapshot => ({
  actor,
  mode: 'idle',
  draft: emptyDraft(),
  cityId: null,
  timezone: null,
  candidates: [],
  notice: null,
  lastAdmittedId: null,
});

function freeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    Object.values(v as object).forEach(freeze);
    Object.freeze(v);
  }
  return v;
}

function zoneOk(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('ru', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function emptyNewVenueDraft(): NewVenueDraft {
  return emptyDraft();
}

export function newVenueWire(body: NewVenueBody): Record<string, unknown> {
  return {
    cityId: body.cityId,
    name: body.name,
    address: body.address,
    timezone: body.timezone,
    latitude: body.latitude,
    longitude: body.longitude,
  };
}

export function parseNewVenueCoords(latitude: string, longitude: string): { latitude: number; longitude: number } | null {
  const latRaw = latitude.trim();
  const lngRaw = longitude.trim();
  // Number('') === 0 — reject blank/whitespace; keep explicit "0".
  if (!latRaw || !lngRaw) return null;
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) return null;
  return { latitude: lat, longitude: lng };
}

export function canSubmitNewVenue(draft: NewVenueDraft): boolean {
  if (!draft.name.trim() || !draft.address.trim()) return false;
  if (draft.name.trim().length > NEW_VENUE_NAME_MAX || draft.address.trim().length > NEW_VENUE_ADDRESS_MAX) return false;
  return parseNewVenueCoords(draft.latitude, draft.longitude) !== null;
}

function parseSelectableVenue(value: unknown, expectedCityId?: string): NewVenueCandidate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NewVenueError('invalid');
  const r = value as Record<string, unknown>;
  if (!isVenueId(String(r.id ?? '')) || typeof r.name !== 'string' || !r.name.trim()
    || typeof r.address !== 'string' || !r.address.trim()
    || typeof r.cityId !== 'string' || !isVenueId(r.cityId)
    || typeof r.timezone !== 'string' || !zoneOk(r.timezone)
    || (expectedCityId && r.cityId !== expectedCityId)
    || (r.lifecycleState !== 'unverified' && r.lifecycleState !== 'verified')) {
    throw new NewVenueError('invalid');
  }
  return Object.freeze({
    id: r.id as string,
    name: r.name.trim().slice(0, NEW_VENUE_NAME_MAX),
    address: r.address.trim().slice(0, NEW_VENUE_ADDRESS_MAX),
    cityId: r.cityId,
    timezone: r.timezone,
    lifecycleState: r.lifecycleState,
  });
}

export function parseCreatedVenue(value: unknown, expectedCityId: string, status: number): NewVenueCreated {
  if (status !== 200 && status !== 201) throw new NewVenueError('invalid', status);
  const base = parseSelectableVenue(value, expectedCityId);
  return Object.freeze({ ...base, outcome: status === 200 ? 'reused' as const : 'created' as const });
}

export function parseDuplicateCandidates(value: unknown, expectedCityId: string): NewVenueCandidate[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NewVenueError('invalid', 409, 'VENUE_POSSIBLE_DUPLICATE');
  const r = value as Record<string, unknown>;
  if (r.code !== 'VENUE_POSSIBLE_DUPLICATE' || !Array.isArray(r.candidates) || r.candidates.length < 1) {
    throw new NewVenueError('invalid', 409, 'VENUE_POSSIBLE_DUPLICATE');
  }
  const out: NewVenueCandidate[] = [];
  const seen = new Set<string>();
  for (const raw of r.candidates) {
    let candidate: NewVenueCandidate;
    try {
      candidate = parseSelectableVenue(raw, expectedCityId);
    } catch {
      continue;
    }
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    out.push(candidate);
  }
  if (!out.length) throw new NewVenueError('invalid', 409, 'VENUE_POSSIBLE_DUPLICATE');
  return out;
}

/**
 * Native create-game «Новая площадка» — POST /v1/venues only.
 * 200/201 admit into draft; 409 shows candidates for explicit existing selection.
 * Optional official photo proposal is a separate effect after canonical id (afterCreate).
 * Distinct-confirmation write remains unfinished. No auto game publication.
 */
export class NewVenueCoordinator {
  private state = initial();
  private listeners = new Set<() => void>();
  private viewGen = 0;
  private boundView: number | null = null;
  private foreground = true;
  private foregroundGen = 0;
  private contextSerial = 0;
  private quarantine: { actorId: string; packet?: NewVenuePacket; draft: NewVenueDraft; cityId: string | null; timezone: string | null } | null = null;
  /** Last create-game city/actor fence key — remount with same identity must not break UNKNOWN recovery. */
  private contextKey: string | null = null;
  /**
   * Per-dispatch ownership. Explicit UNKNOWN recovery reuses the exact packet/key/body but mints a
   * new attempt so a retired prior completion cannot hold/clear/overwrite the newer sending.
   */
  private attemptSerial = 0;
  private port: NewVenuePort;
  private random: () => string;

  constructor(port: NewVenuePort, random: () => string) {
    this.port = port;
    this.random = random;
  }

  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private show(patch: Partial<NewVenueSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(fn => fn());
  }

  private current(actor: Actor | null) {
    return sameActor(actor, this.state.actor);
  }

  private locked() {
    return this.state.command?.status === 'sending' || this.state.command?.status === 'unknown';
  }

  /** Create-game view lease — blur/unmount retires compose and in-flight admission. */
  bindView = (): (() => void) => {
    const viewGen = ++this.viewGen;
    this.boundView = viewGen;
    return () => {
      if (this.boundView === viewGen) this.boundView = null;
      this.viewGen++;
      // Already UNKNOWN: keep exact packet + city/timezone for explicit same-body recovery.
      if (this.state.command?.status === 'unknown') return;
      if (this.state.command?.status === 'sending') {
        const packet = this.state.command.packet;
        this.show({
          mode: 'idle',
          draft: emptyDraft(),
          // Retain packet city/timezone so refocus reconcile can leaseLive — never null them out.
          cityId: packet.body.cityId,
          timezone: packet.body.timezone,
          candidates: [],
          command: { packet, status: 'unknown' },
          notice: NEW_VENUE_COPY.unknown,
        });
        return;
      }
      if (this.state.mode !== 'idle') {
        this.show({
          mode: 'idle',
          draft: emptyDraft(),
          cityId: null,
          timezone: null,
          candidates: [],
          notice: null,
        });
      }
    };
  };

  setForeground = (active: boolean) => {
    if (active === this.foreground) return;
    this.foreground = active;
    this.foregroundGen++;
  };

  /**
   * Fence create-game city/actor identity. Same key is a no-op (remount/refocus safe).
   * Changed key retires compose; in-flight send → UNKNOWN with packet city retained;
   * already-UNKNOWN keeps exact packet (reconcile refuses via packet.contextSerial).
   */
  bumpContext = (key = '') => {
    if (key && this.contextKey === key) return;
    this.contextKey = key || this.contextKey;
    this.contextSerial++;
    if (this.state.command?.status === 'unknown') return;
    if (this.state.command?.status === 'sending') {
      const packet = this.state.command.packet;
      this.show({
        mode: 'idle',
        draft: emptyDraft(),
        cityId: packet.body.cityId,
        timezone: packet.body.timezone,
        candidates: [],
        command: { packet, status: 'unknown' },
        notice: NEW_VENUE_COPY.unknown,
      });
      return;
    }
    if (this.state.mode !== 'idle') {
      this.show({
        mode: 'idle',
        draft: emptyDraft(),
        cityId: null,
        timezone: null,
        candidates: [],
        notice: null,
      });
    }
  };

  private leaseLive(lease: NewVenueLease) {
    return this.current(lease.actor)
      && this.boundView === lease.viewGen
      && this.foreground
      && this.foregroundGen === lease.foregroundGen
      && this.contextSerial === lease.contextSerial
      && this.state.cityId === lease.cityId
      && this.state.timezone === lease.timezone;
  }

  setActor(actor: Actor | null) {
    if (sameActor(actor, this.state.actor) || !actor && !this.state.actor) return;
    if (this.state.actor) {
      this.quarantine = {
        actorId: this.state.actor.actorId,
        packet: this.state.command?.packet,
        draft: this.state.draft,
        cityId: this.state.cityId,
        timezone: this.state.timezone,
      };
    }
    if (actor && this.quarantine?.actorId !== actor.actorId) this.quarantine = null;
    const saved = actor ? this.quarantine : null;
    if (actor) this.quarantine = null;
    this.boundView = null;
    this.viewGen++;
    this.foreground = true;
    this.foregroundGen++;
    this.contextSerial++;
    this.contextKey = null;
    this.state = initial(actor ? Object.freeze({ ...actor }) : null);
    if (saved?.packet) {
      const restored = freeze({
        ...saved.packet,
        actor: Object.freeze({ ...actor }),
      }) as NewVenuePacket;
      this.show({
        draft: saved.draft,
        cityId: saved.cityId,
        timezone: saved.timezone,
        mode: 'idle',
        command: { packet: restored, status: 'unknown' },
        notice: NEW_VENUE_COPY.unknown,
      });
    }
  }

  forget = () => {
    this.quarantine = null;
    this.boundView = null;
    this.viewGen++;
    this.foreground = true;
    this.foregroundGen++;
    this.contextSerial++;
    this.contextKey = null;
    this.state = initial();
    this.show({});
  };

  open = (input: { cityId: string; timezone: string }) => {
    const actor = this.state.actor;
    if (!actor || this.locked() || this.boundView === null || !this.foreground) return false;
    if (!isVenueId(input.cityId) || !zoneOk(input.timezone)) return false;
    this.show({
      mode: 'compose',
      draft: emptyDraft(),
      cityId: input.cityId,
      timezone: input.timezone,
      candidates: [],
      notice: null,
      lastAdmittedId: null,
    });
    return true;
  };

  close = () => {
    if (this.state.command?.status === 'sending' || this.state.command?.status === 'unknown') return;
    this.show({
      mode: 'idle',
      draft: emptyDraft(),
      cityId: null,
      timezone: null,
      candidates: [],
      notice: null,
    });
  };

  updateDraft = (patch: Partial<NewVenueDraft>) => {
    if (!this.state.actor || this.locked() || this.state.mode === 'idle') return;
    const next = {
      name: patch.name !== undefined ? patch.name.slice(0, NEW_VENUE_NAME_MAX) : this.state.draft.name,
      address: patch.address !== undefined ? patch.address.slice(0, NEW_VENUE_ADDRESS_MAX) : this.state.draft.address,
      latitude: patch.latitude !== undefined ? patch.latitude.trim() : this.state.draft.latitude,
      longitude: patch.longitude !== undefined ? patch.longitude.trim() : this.state.draft.longitude,
    };
    this.show({
      draft: Object.freeze(next),
      mode: this.state.mode === 'duplicate' ? 'compose' : this.state.mode,
      candidates: this.state.mode === 'duplicate' ? [] : this.state.candidates,
      notice: null,
    });
  };

  submit = async () => {
    const actor = this.state.actor;
    const { draft, cityId, timezone, mode } = this.state;
    if (!actor || !cityId || !timezone || mode === 'idle' || this.locked()) return;
    if (this.boundView === null || !this.foreground) return;
    if (!canSubmitNewVenue(draft)) {
      this.show({ notice: NEW_VENUE_COPY.refused });
      return;
    }
    const coords = parseNewVenueCoords(draft.latitude, draft.longitude);
    if (!coords) {
      this.show({ notice: NEW_VENUE_COPY.refused });
      return;
    }
    const lease: NewVenueLease = Object.freeze({
      actor: Object.freeze({ ...actor }),
      viewGen: this.boundView,
      contextSerial: this.contextSerial,
      foregroundGen: this.foregroundGen,
      cityId,
      timezone,
    });
    const packet: NewVenuePacket = freeze({
      actor: lease.actor,
      key: this.random(),
      viewGen: lease.viewGen,
      contextSerial: lease.contextSerial,
      foregroundGen: lease.foregroundGen,
      body: Object.freeze({
        cityId,
        name: draft.name.trim(),
        address: draft.address.trim(),
        timezone,
        latitude: coords.latitude,
        longitude: coords.longitude,
      }),
    });
    await this.dispatch(packet, lease);
  };

  /** Explicit existing-candidate choice after 409 — never the unfinished distinct-confirmation write. */
  selectCandidate = (candidateId: string) => {
    const actor = this.state.actor;
    if (!actor || this.locked() || this.state.mode !== 'duplicate') return false;
    if (this.boundView === null || !this.foreground) return false;
    const candidate = this.state.candidates.find(c => c.id === candidateId);
    if (!candidate || candidate.cityId !== this.state.cityId) return false;
    const lease: NewVenueLease = Object.freeze({
      actor: Object.freeze({ ...actor }),
      viewGen: this.boundView,
      contextSerial: this.contextSerial,
      foregroundGen: this.foregroundGen,
      cityId: this.state.cityId!,
      timezone: this.state.timezone!,
    });
    const live = () => this.leaseLive(lease) && this.state.mode === 'duplicate';
    const venue: Venue = {
      id: candidate.id,
      name: candidate.name,
      address: candidate.address,
      cityId: candidate.cityId,
      timezone: candidate.timezone,
    };
    if (!this.port.admit(venue, NEW_VENUE_COPY.candidateSelected(venue.name), live)) return false;
    if (!live()) return false;
    this.show({
      mode: 'idle',
      draft: emptyDraft(),
      cityId: null,
      timezone: null,
      candidates: [],
      notice: null,
      lastAdmittedId: venue.id,
    });
    return true;
  };

  editAfterDuplicate = () => {
    if (this.locked() || this.state.mode !== 'duplicate') return;
    this.show({ mode: 'compose', candidates: [], notice: null });
  };

  reconcile = async () => {
    const { actor, command } = this.state;
    if (!actor || !command || command.status !== 'unknown') return;
    if (command.packet.actor.actorId !== actor.actorId) return;
    if (this.boundView === null || !this.foreground) return;
    // Lease uses packet context/city — changed create-game context refuses without discarding packet
    // or rewriting live city to match the packet.
    const lease: NewVenueLease = Object.freeze({
      actor: Object.freeze({ ...actor }),
      viewGen: this.boundView,
      contextSerial: command.packet.contextSerial,
      foregroundGen: this.foregroundGen,
      cityId: command.packet.body.cityId,
      timezone: command.packet.body.timezone,
    });
    // Exact packet only — never mint a new key for UNKNOWN.
    await this.dispatch(command.packet, lease);
  };

  private async dispatch(packet: NewVenuePacket, lease: NewVenueLease) {
    if (!this.leaseLive(lease) || this.state.command?.status === 'sending') return;
    // Exact packet reuse across explicit recovery; only this dispatch may mutate the attempt.
    const attempt = ++this.attemptSerial;
    this.show({
      command: { packet, status: 'sending' },
      notice: null,
      mode: this.state.mode === 'idle' ? 'compose' : this.state.mode,
      cityId: packet.body.cityId,
      timezone: packet.body.timezone,
      candidates: [],
    });
    const ownsSending = () =>
      this.attemptSerial === attempt
      && this.state.command?.packet === packet
      && this.state.command.status === 'sending';
    const live = () => this.leaseLive(lease) && ownsSending();
    const holdIfRetired = () => {
      // Retired success holds UNKNOWN only for this attempt — never a newer same-packet send.
      if (this.current(lease.actor) && ownsSending()) {
        this.show({
          command: { packet, status: 'unknown' },
          mode: this.state.mode === 'idle' ? 'compose' : this.state.mode,
          notice: NEW_VENUE_COPY.unknown,
        });
      }
    };
    try {
      const created = await this.port.send(packet, lease.actor, () => live());
      if (!live()) {
        // Successful wire with retired lease — HOLD exact packet; never admit/publish.
        holdIfRetired();
        return;
      }
      if (created.cityId !== packet.body.cityId || created.timezone !== packet.body.timezone) {
        throw new NewVenueError('invalid');
      }
      const venue: Venue = {
        id: created.id,
        name: created.name,
        address: created.address,
        cityId: created.cityId,
        timezone: created.timezone,
      };
      const admitLive = () => this.leaseLive(lease) && ownsSending();
      const notice = NEW_VENUE_COPY.selected(venue.name, {
        outcome: created.outcome,
        lifecycleState: created.lifecycleState,
      });
      if (!this.port.admit(venue, notice, admitLive)) {
        if (admitLive()) {
          this.show({
            command: undefined,
            notice: NEW_VENUE_COPY.refused,
            mode: 'compose',
          });
        } else {
          holdIfRetired();
        }
        return;
      }
      if (!admitLive()) {
        holdIfRetired();
        return;
      }
      // Photo proposal is independent: failure must not undo venue admission or create a game.
      this.port.afterCreate?.(created, admitLive);
      this.show({
        command: undefined,
        mode: 'idle',
        draft: emptyDraft(),
        cityId: null,
        timezone: null,
        candidates: [],
        notice: null,
        lastAdmittedId: venue.id,
      });
    } catch (e) {
      if (!this.current(lease.actor)) return;
      // Owning in-flight sending only — retired completion must not clear/overwrite a newer attempt.
      if (!ownsSending()) return;
      if (e instanceof NewVenueError && e.kind === 'stale') {
        this.show({ command: undefined, notice: null });
        return;
      }
      if (e instanceof NewVenueError && e.kind === 'duplicate') {
        this.show({
          command: undefined,
          mode: 'duplicate',
          candidates: e.candidates,
          notice: NEW_VENUE_COPY.duplicateHint,
        });
        return;
      }
      if (e instanceof ParticipationError && e.kind === 'stale') {
        this.show({ command: undefined, notice: null });
        return;
      }
      const authFail = (e instanceof NewVenueError && e.kind === 'authority')
        || (e instanceof ParticipationError && e.kind === 'authority')
        || (e instanceof Error && e.name === 'NativeAuthError');
      const definite = authFail
        || (e instanceof NewVenueError && e.kind === 'business')
        || (e instanceof ParticipationError && e.kind === 'business' && e.code !== 'COMMAND_IN_PROGRESS');
      if (definite) {
        // Authority failures may already have cleared actor via AuthCoordinator.fail.
        if (!this.current(lease.actor) || !ownsSending()) return;
        this.show({
          command: undefined,
          mode: 'compose',
          candidates: [],
          notice: authFail ? NEW_VENUE_COPY.auth : NEW_VENUE_COPY.refused,
        });
        return;
      }
      // Ambiguous network / UNKNOWN — HOLD exact packet; no auto replay; no name-based guess.
      if (!ownsSending()) return;
      this.show({
        command: { packet, status: 'unknown' },
        mode: 'compose',
        candidates: [],
        notice: NEW_VENUE_COPY.unknown,
      });
    }
  }
}
