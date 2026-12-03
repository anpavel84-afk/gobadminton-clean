import type { ManagementSnapshot } from './game-management.ts';
import type { Game } from '@gobadminton/contracts/game-types';
import { ParticipationError, sameActor, type Actor, type ManagedGame } from './participation.ts';
import { parseInvitation, type GameInvitation } from './messages.ts';

/** Instant fields the invitation chooser shares with server publish/start/deadline gates. */
export type InvitationEligibilityGame = {
  status: string;
  startsAt: string;
  applicationDeadlineAt: string;
};

/**
 * Managed game may be offered for a new invitation only while published, with
 * parseable instants, a strictly future startsAt, and a deadline that has not
 * passed (aligned with invitations.service: now > deadline / now >= start).
 */
export function isGameOpenForInvitation(game: InvitationEligibilityGame, now = Date.now()): boolean {
  return invitationEligibilityBlockReason(game, now) === null;
}

/** Why a game must not be offered or mutated; null means currently open. */
export function invitationEligibilityBlockReason(
  game: InvitationEligibilityGame,
  now = Date.now(),
): 'unpublished' | 'started' | 'deadline' | 'invalid' | null {
  const startsAt = Date.parse(game.startsAt);
  const deadlineAt = Date.parse(game.applicationDeadlineAt);
  if (!Number.isFinite(startsAt) || !Number.isFinite(deadlineAt)) return 'invalid';
  if (game.status !== 'published') return 'unpublished';
  if (now >= startsAt) return 'started';
  if (now > deadlineAt) return 'deadline';
  return null;
}

export function invitationEligibilityNotice(
  reason: Exclude<ReturnType<typeof invitationEligibilityBlockReason>, null>,
): string {
  switch (reason) {
    case 'unpublished':
      return 'Игра больше не опубликована. Обновите список.';
    case 'started':
      return 'Игра уже началась. Обновите список.';
    case 'deadline':
      return 'Запись на игру закрыта. Обновите список.';
    case 'invalid':
      return 'У игры некорректные даты. Обновите список.';
  }
}

/** Earliest instant when any currently-open game would stop being invite-eligible. */
export function nextInvitationEligibilityBoundary(
  games: InvitationEligibilityGame[],
  now = Date.now(),
): number | null {
  let next: number | null = null;
  for (const game of games) {
    if (!isGameOpenForInvitation(game, now)) continue;
    const startsAt = Date.parse(game.startsAt);
    const deadlineAt = Date.parse(game.applicationDeadlineAt);
    for (const at of [startsAt, deadlineAt + 1]) {
      if (Number.isFinite(at) && at > now) next = next == null ? at : Math.min(next, at);
    }
  }
  return next;
}

export function inviteWhenLabel(game: Pick<ManagedGame, 'startsAt' | 'timezone'>): string {
  return new Date(game.startsAt).toLocaleString('ru-RU', {
    timeZone: game.timezone,
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function inviteCalendarParts(game: Pick<ManagedGame, 'startsAt' | 'timezone'>): { day: string; month: string } {
  const at = new Date(game.startsAt);
  return {
    day: at.toLocaleString('ru-RU', { timeZone: game.timezone, day: 'numeric' }),
    month: at.toLocaleString('ru-RU', { timeZone: game.timezone, month: 'short' }),
  };
}

export type InvitationCreateBody = Readonly<{
  inviteePublicPlayerId: string;
  expectedGameVersion: number;
}>;

/** Local ownership only — never invents conversationId for directory first-contact. */
export type InvitationOrigin = Readonly<
  | { kind: 'direct'; conversationId: string; peerId: string }
  | { kind: 'new-contact'; peerId: string; viewGeneration: number }
  | { kind: 'create-continuation'; peerId: string; token: string }
>;

export type InvitationCreatePacket = Readonly<{
  actor: Readonly<Actor>;
  key: string;
  gameId: string;
  peerId: string;
  origin: InvitationOrigin;
  surfaceGen: number;
  body: InvitationCreateBody;
}>;

export function invitationCreateWire(body: InvitationCreateBody): Record<string, unknown> {
  return {
    inviteePublicPlayerId: body.inviteePublicPlayerId,
    expectedGameVersion: body.expectedGameVersion,
  };
}

export function sameInvitationOrigin(a: InvitationOrigin, b: InvitationOrigin): boolean {
  if (a.kind !== b.kind || a.peerId !== b.peerId) return false;
  if (a.kind === 'direct' && b.kind === 'direct') return a.conversationId === b.conversationId;
  if (a.kind === 'new-contact' && b.kind === 'new-contact') return a.viewGeneration === b.viewGeneration;
  if (a.kind === 'create-continuation' && b.kind === 'create-continuation') return a.token === b.token;
  return false;
}

/**
 * Route-scoped outside-chooser progress for a first-contact host.
 * Checking keys off the live surface origin (command may not exist yet);
 * sending keys off the immutable packet peer/actor. Foreign peer → null.
 */
export function invitationRouteProgressLabel(
  snap: Pick<InvitationAuthoringSnapshot, 'checking' | 'command' | 'surface' | 'actor'>,
  peerId: string,
  routeActor: Actor | null | undefined,
): 'Проверяем игру…' | 'Отправляем…' | null {
  if (!peerId) return null;
  if (snap.checking) {
    const origin = snap.surface?.origin;
    if (!origin || origin.peerId !== peerId) return null;
    if (routeActor && !sameActor(snap.actor, routeActor)) return null;
    return 'Проверяем игру…';
  }
  const command = snap.command;
  if (command?.status === 'sending') {
    if (command.packet.peerId !== peerId) return null;
    if (routeActor && command.packet.actor.actorId !== routeActor.actorId) return null;
    return 'Отправляем…';
  }
  return null;
}

/** Actor/peer-scoped UNKNOWN — visible without live directory/send authority. */
export function invitationRouteUnknownOwned(
  snap: Pick<InvitationAuthoringSnapshot, 'command'>,
  peerId: string,
  routeActor: Actor | null | undefined,
): boolean {
  const command = snap.command;
  return !!command
    && command.status === 'unknown'
    && !!peerId
    && command.packet.peerId === peerId
    && (!routeActor || command.packet.actor.actorId === routeActor.actorId);
}

export type InvitationSurface = Readonly<{
  origin: InvitationOrigin;
  surfaceGen: number;
}>;

export type InvitationAuthoringSnapshot = {
  actor: Actor | null;
  surface: InvitationSurface | null;
  listStatus: 'idle' | 'loading' | 'ready' | 'error';
  games: ManagedGame[];
  nextCursor: string | null;
  now: number;
  checking: boolean;
  command?: { packet: InvitationCreatePacket; status: 'sending' | 'unknown' };
  receipt: GameInvitation | null;
  notice: string | null;
};

export type InvitationAuthoringPort = {
  managed: (cursor?: string) => Promise<{ items: ManagedGame[]; nextCursor: string | null }>;
  game: (id: string) => Promise<Game>;
  /**
   * Transport create. `permit` is rechecked after token/refresh await, immediately
   * before the wire call — initial send also requires a live matching surface.
   */
  send: (
    packet: InvitationCreatePacket,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<GameInvitation>;
  /** Live safety fence from MessagesCoordinator — blocked peers cannot open/send. */
  isPeerHeld: (peerId: string) => boolean;
  /**
   * Origin authority for initial send (and open/load gates). Rechecked after fresh
   * game GET and after token await. Direct may omit (surface+held suffice);
   * new-contact must bind ContactCoordinator directory permit.
   */
  mayInitialOrigin?: (origin: InvitationOrigin) => boolean;
};

const unknownNotice =
  'Пока не удалось подтвердить приглашение. Проверка повторит только прежний запрос с тем же ключом и данными. Новые приглашения пока недоступны.';

const initial = (actor: Actor | null = null): InvitationAuthoringSnapshot => ({
  actor,
  surface: null,
  listStatus: 'idle',
  games: [],
  nextCursor: null,
  now: Date.now(),
  checking: false,
  receipt: null,
  notice: null,
});

/**
 * Own DM or directory first-contact → choose managed open game → explicit create.
 * One root owner; origin discriminates local permit/navigation only. API body unchanged.
 * Retained under nativeAuth across unmount for UNKNOWN exact retry; never auto-sends.
 */
export class InvitationAuthoringCoordinator {
  private state = initial();
  private listeners = new Set<() => void>();
  private serial = 0;
  private surfaceSerial = 0;
  private continuation: { token: string; peerId: string; actor: Actor; priorGameId: string | null; claimed: boolean; gameId: string | null } | null = null;
  private quarantine: {
    actorId: string;
    packet?: InvitationCreatePacket;
  } | null = null;
  private port: InvitationAuthoringPort;
  private random: () => string;
  private clock: () => number;

  constructor(port: InvitationAuthoringPort, random: () => string, clock: () => number = Date.now) {
    this.port = port;
    this.random = random;
    this.clock = clock;
  }

  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private show(patch: Partial<InvitationAuthoringSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(fn => fn());
  }
  private current(actor: Actor | null) {
    return sameActor(actor, this.state.actor);
  }
  blocksMutations = () => !!this.state.command || this.state.checking;

  setActor(actor: Actor | null) {
    if (sameActor(actor, this.state.actor) || (!actor && !this.state.actor)) return;
    if (this.state.actor) {
      this.quarantine = {
        actorId: this.state.actor.actorId,
        packet: this.state.command?.packet,
      };
    }
    if (actor && this.quarantine?.actorId !== actor.actorId) this.quarantine = null;
    const saved = actor ? this.quarantine : null;
    if (actor) this.quarantine = null;
    this.continuation = null;
    this.serial++;
    this.surfaceSerial++;
    this.state = initial(actor ? Object.freeze({ ...actor }) : null);
    if (saved?.packet && actor) {
      const restored = Object.freeze({
        ...saved.packet,
        actor: Object.freeze({ ...actor }),
      }) as InvitationCreatePacket;
      this.show({
        command: { packet: restored, status: 'unknown' },
        notice: unknownNotice,
      });
    }
  }

  forget = () => {
    this.quarantine = null;
    this.continuation = null;
    this.serial++;
    this.surfaceSerial++;
    this.state = initial();
    this.show({});
  };

  private originPermitted(origin: InvitationOrigin): boolean {
    if (!origin.peerId || this.port.isPeerHeld(origin.peerId)) return false;
    if (origin.kind === 'direct' && !origin.conversationId) return false;
    if (origin.kind === 'create-continuation') return !!this.continuation && this.continuation.claimed && this.continuation.token === origin.token && this.continuation.peerId === origin.peerId && this.current(this.continuation.actor);
    if (this.port.mayInitialOrigin && !this.port.mayInitialOrigin(origin)) return false;
    return true;
  }

  /** Transfer only an explicitly opened, currently authorized chooser to one create screen. */
  beginCreateContinuation = (origin: InvitationOrigin, priorGameId: string | null): string | null => {
    const actor=this.state.actor, surface=this.state.surface;
    if (!actor || !surface || this.blocksMutations() || !sameInvitationOrigin(surface.origin,origin) || !this.originPermitted(origin) || origin.kind==='create-continuation') return null;
    const token=this.random();
    this.continuation={token,peerId:origin.peerId,actor:Object.freeze({...actor}),priorGameId,claimed:false,gameId:null};
    return token;
  };
  claimCreateContinuation = (token: string): {origin: InvitationOrigin; priorGameId: string | null} | null => {
    const c=this.continuation;
    if (!c || c.claimed || c.token!==token || !this.current(c.actor) || this.port.isPeerHeld(c.peerId)) return null;
    c.claimed=true;
    return {origin:Object.freeze({kind:'create-continuation',peerId:c.peerId,token:c.token}),priorGameId:c.priorGameId};
  };
  /** Preserve only the explicit transition away from the captured prior published game. */
  mayContinueFromPriorGame = (token: string, snapshot: ManagementSnapshot): boolean => {
    const c=this.continuation, game=snapshot.created;
    return !!c && c.claimed && c.token===token && c.gameId===null && !!c.priorGameId && this.current(c.actor) && sameActor(snapshot.actor,c.actor) && !!game && game.status==='published' && game.id===c.priorGameId && snapshot.creationReference?.id===game.id && snapshot.command?.status!=='sending' && snapshot.command?.status!=='unknown' && !this.port.isPeerHeld(c.peerId);
  };
  bindContinuationGame = (token: string, snapshot: ManagementSnapshot): boolean => {
    const c=this.continuation, game=snapshot.created, command=snapshot.command;
    if (!c || !c.claimed || c.token!==token || !this.current(c.actor) || !sameActor(snapshot.actor,c.actor) || !game || game.status!=='published' || game.id===c.priorGameId || snapshot.creationReference?.id!==game.id || !command || command.status!=='settled' || command.packet.kind!=='publish' || command.packet.gameId!==game.id || !sameActor(command.packet.actor,c.actor) || this.port.isPeerHeld(c.peerId) || c.gameId && c.gameId!==game.id) return false;
    c.gameId=game.id;
    return true;
  };
  retireCreateContinuation = (token: string) => {
    if (this.continuation?.token!==token) return;
    if (this.state.surface?.origin.kind==='create-continuation' && this.state.surface.origin.token===token) this.close();
    this.continuation=null;
  };

  /**
   * Bind chooser to an authoritative origin (DM direct or directory new-contact).
   * Safety-held / retired origin refuse. Returns a release that closes only this
   * surfaceGen (older cleanup cannot tear down a newer peer/surface). Does not
   * clear UNKNOWN — exact retry remains.
   */
  openOrigin = (origin: InvitationOrigin): (() => void) => {
    const noop = () => {};
    const actor = this.state.actor;
    if (!actor || !origin.peerId) return noop;
    if (!this.originPermitted(origin)) {
      this.show({ notice: 'Приглашение сейчас недоступно для этого собеседника.' });
      return noop;
    }
    if (origin.kind !== 'create-continuation' && this.continuation) this.continuation=null;
    const frozenOrigin = Object.freeze({ ...origin }) as InvitationOrigin;
    const surfaceGen = ++this.surfaceSerial;
    const surface: InvitationSurface = Object.freeze({ origin: frozenOrigin, surfaceGen });
    this.show({
      surface,
      listStatus: 'idle',
      games: [],
      nextCursor: null,
      checking: false,
      receipt: null,
      notice: this.state.command?.status === 'unknown' ? unknownNotice : null,
      now: this.clock(),
    });
    return () => this.releaseSurface(surfaceGen);
  };

  /** DM host — valid conversationId required; never used for first-contact. */
  open = (conversationId: string, peerId: string): (() => void) =>
    this.openOrigin(Object.freeze({ kind: 'direct', conversationId, peerId }));

  /** Directory first-contact — binds captured viewGeneration; no conversationId. */
  openNewContact = (peerId: string, viewGeneration: number): (() => void) =>
    this.openOrigin(Object.freeze({ kind: 'new-contact', peerId, viewGeneration }));

  /**
   * Close only the named surface generation. Safe for blur/unmount/rebind cleanup
   * after a newer open has already replaced the lease.
   */
  releaseSurface = (surfaceGen: number) => {
    if (!this.state.surface || this.state.surface.surfaceGen !== surfaceGen) return;
    this.close();
  };

  /**
   * Close live surface only while it still matches this origin lease.
   * Blurred first-contact AppState/focus cleanup cannot tear down a newer
   * DM / other-target / other-view surface (global close would).
   */
  closeOwnedOrigin = (origin: InvitationOrigin) => {
    const surface = this.state.surface;
    if (!surface || !sameInvitationOrigin(surface.origin, origin)) return;
    this.close();
  };

  /** Cancel chooser UI — returns to DM; keeps UNKNOWN packet and never auto-sends. */
  close = () => {
    this.surfaceSerial++;
    this.show({
      surface: null,
      listStatus: 'idle',
      games: [],
      nextCursor: null,
      checking: false,
      receipt: null,
      notice: this.state.command?.status === 'unknown' ? unknownNotice : null,
    });
  };

  /** Manual managed-games load with cursor pagination, dedupe, and surface fence. */
  load = async (more = false, options?: { preserveNotice?: boolean }) => {
    const actor = this.state.actor;
    const surface = this.state.surface;
    if (!actor || !surface || this.state.command || this.state.checking) return;
    if (!this.originPermitted(surface.origin)) {
      this.show({ notice: 'Приглашение сейчас недоступно для этого собеседника.' });
      return;
    }
    if (more && (this.state.listStatus !== 'ready' || !this.state.nextCursor)) return;
    if (!more && this.state.listStatus === 'loading') return;
    const serial = ++this.serial;
    const surfaceGen = surface.surfaceGen;
    const cursor = more ? this.state.nextCursor ?? undefined : undefined;
    const keepNotice = options?.preserveNotice === true ? this.state.notice : null;
    if (!more) this.show({ listStatus: 'loading', games: [], nextCursor: null, notice: keepNotice, now: this.clock() });
    else this.show({ listStatus: 'loading', notice: keepNotice });
    try {
      const page = await this.port.managed(cursor);
      if (!this.current(actor) || serial !== this.serial) return;
      if (!this.state.surface || this.state.surface.surfaceGen !== surfaceGen) return;
      if (!this.originPermitted(surface.origin)) {
        this.show({ listStatus: 'error', notice: 'Приглашение сейчас недоступно для этого собеседника.' });
        return;
      }
      const rows = new Map<string, ManagedGame>();
      for (const item of more ? this.state.games : []) rows.set(item.id, item);
      for (const item of page.items) rows.set(item.id, item);
      this.show({
        listStatus: 'ready',
        games: [...rows.values()],
        nextCursor: page.nextCursor,
        now: this.clock(),
        notice: keepNotice,
      });
    } catch {
      if (this.current(actor) && serial === this.serial && this.state.surface?.surfaceGen === surfaceGen) {
        this.show({
          listStatus: 'error',
          notice: keepNotice ?? 'Не удалось загрузить игры',
        });
      }
    }
  };

  /** Explicit invite only — fresh GET + eligibility at action time; never auto after login/refresh. */
  invite = async (gameId: string) => {
    const actor = this.state.actor;
    const surface = this.state.surface;
    if (!actor || !surface || this.state.command || this.state.checking || this.state.listStatus !== 'ready') return;
    if (!this.originPermitted(surface.origin)) {
      this.show({ notice: 'Приглашение сейчас недоступно для этого собеседника.' });
      return;
    }
    if (surface.origin.kind==='create-continuation' && this.continuation?.gameId!==gameId) return;
    const listed = this.state.games.find(g => g.id === gameId);
    if (!listed || !isGameOpenForInvitation(listed, this.clock())) {
      this.show({ notice: 'Игра сейчас недоступна. Обновите список.' });
      await this.load();
      return;
    }
    const serial = ++this.serial;
    const surfaceGen = surface.surfaceGen;
    const origin = surface.origin;
    const peerId = origin.peerId;
    this.show({ checking: true, notice: null });
    try {
      const fresh = await this.port.game(gameId);
      if (!this.current(actor) || serial !== this.serial) return;
      if (!this.state.surface || this.state.surface.surfaceGen !== surfaceGen) return;
      // Recheck origin permit after async fresh GET — click-time permission is not enough.
      if (!this.originPermitted(origin) || !sameInvitationOrigin(this.state.surface.origin, origin)) {
        this.show({ checking: false, notice: 'Приглашение сейчас недоступно для этого собеседника.' });
        return;
      }
      // Fail closed: authoritative GET must name the selected game — never invite another id.
      if (fresh.id !== gameId) {
        this.show({ checking: false, notice: 'Игра сейчас недоступна. Обновите список.' });
        await this.load(false, { preserveNotice: true });
        return;
      }
      const block = invitationEligibilityBlockReason(fresh, this.clock());
      if (block) {
        this.show({ checking: false, notice: invitationEligibilityNotice(block) });
        await this.load();
        return;
      }
      const packet: InvitationCreatePacket = Object.freeze({
        actor: Object.freeze({ ...actor }),
        key: this.random(),
        gameId,
        peerId,
        origin,
        surfaceGen,
        body: Object.freeze({
          inviteePublicPlayerId: peerId,
          expectedGameVersion: fresh.version,
        }),
      });
      this.show({ checking: false });
      await this.dispatch(packet, actor, 'initial');
    } catch (error) {
      if (!this.current(actor) || serial !== this.serial) return;
      if (!this.state.surface || this.state.surface.surfaceGen !== surfaceGen) return;
      this.show({
        checking: false,
        notice: error instanceof ParticipationError && error.status === 404
          ? 'Игра сейчас недоступна. Обновите список.'
          : 'Игра сейчас недоступна. Обновите список.',
      });
      await this.load();
    }
  };

  /** Explicit UNKNOWN retry — same frozen gameId/peer/body/key only. */
  retry = async () => {
    const { actor, command } = this.state;
    if (!actor || !command || command.status !== 'unknown') return;
    if (command.packet.actor.actorId !== actor.actorId) return;
    if (this.port.isPeerHeld(command.packet.peerId)) {
      this.show({ notice: 'Приглашение сейчас недоступно для этого собеседника.' });
      return;
    }
    await this.dispatch(command.packet, actor, 'reconcile');
  };

  /** Open detail only when the live surface still matches the receipt destination/origin. */
  takeReceiptForOrigin = (origin: InvitationOrigin): GameInvitation | null => {
    const { receipt, surface } = this.state;
    if (!receipt || !surface) return null;
    if (!sameInvitationOrigin(surface.origin, origin)) return null;
    if (receipt.inviteePublicPlayerId !== origin.peerId) return null;
    this.show({ receipt: null });
    return receipt;
  };

  /** DM convenience — same fence as takeReceiptForOrigin(direct). */
  takeReceiptForSurface = (conversationId: string, peerId: string): GameInvitation | null =>
    this.takeReceiptForOrigin(Object.freeze({ kind: 'direct', conversationId, peerId }));

  private surfaceAliveFor(packet: InvitationCreatePacket): boolean {
    const surface = this.state.surface;
    return !!surface
      && surface.surfaceGen === packet.surfaceGen
      && sameInvitationOrigin(surface.origin, packet.origin)
      && surface.origin.peerId === packet.peerId;
  }

  /**
   * @param intent `initial` requires live surface/peer/safety/origin at the post-token fence;
   *   `reconcile` keeps exact UNKNOWN authority (surface may be closed) and never auto-sends.
   */
  private async dispatch(
    packet: InvitationCreatePacket,
    authority: Actor,
    intent: 'initial' | 'reconcile',
  ) {
    this.serial++;
    this.show({ command: { packet, status: 'sending' }, notice: null, receipt: null });
    const valid = () =>
      this.current(authority)
      && this.state.command?.packet === packet
      && this.state.command.status === 'sending';
    const permit = () => {
      if (!valid()) return false;
      if (this.port.isPeerHeld(packet.peerId)) return false;
      if (intent === 'initial') {
        if (!this.surfaceAliveFor(packet)) return false;
        return this.originPermitted(packet.origin);
      }
      return true;
    };
    try {
      const ack = parseInvitation(await this.port.send(packet, authority, permit));
      if (!valid()) return;
      if (ack.gameId !== packet.gameId) throw new ParticipationError('invalid');
      if (ack.inviteePublicPlayerId !== packet.peerId) throw new ParticipationError('invalid');
      if (ack.status !== 'pending') throw new ParticipationError('invalid');
      const surfaceAlive = this.surfaceAliveFor(packet);
      this.show({
        command: undefined,
        receipt: surfaceAlive ? ack : null,
        notice: surfaceAlive ? null : 'Приглашение отправлено.',
        listStatus: this.state.listStatus === 'loading' ? 'ready' : this.state.listStatus,
      });
    } catch (error) {
      if (!valid()) return;
      // Proven zero-dispatch (token fence / surface end): clear sending, never UNKNOWN.
      if (error instanceof ParticipationError && error.kind === 'stale' && intent === 'initial') {
        this.show({ command: undefined, notice: null });
        return;
      }
      // Reconcile cancelled by safety/actor before wire — keep exact UNKNOWN for deliberate retry.
      if (error instanceof ParticipationError && error.kind === 'stale' && intent === 'reconcile') {
        this.show({
          command: { packet, status: 'unknown' },
          notice: this.port.isPeerHeld(packet.peerId)
            ? 'Приглашение сейчас недоступно для этого собеседника.'
            : unknownNotice,
        });
        return;
      }
      if (
        error instanceof ParticipationError
        && error.kind === 'business'
        && error.status < 500
        && error.code !== 'COMMAND_IN_PROGRESS'
      ) {
        const stale = error.status === 409;
        this.show({
          command: undefined,
          notice: stale
            ? 'Игра изменилась. Обновите список перед новым приглашением.'
            : error.status === 404
              ? 'Приглашение недоступно. Проверьте игру и собеседника.'
              : 'Не удалось отправить приглашение. Проверьте данные и повторите.',
        });
        if (stale && this.state.surface) void this.load(false, { preserveNotice: true });
      } else {
        this.show({ command: { packet, status: 'unknown' }, notice: unknownNotice });
      }
    }
  }
}
