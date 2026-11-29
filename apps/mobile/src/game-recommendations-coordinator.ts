import { sameActor } from './participation.ts';
import type { Actor } from './participation.ts';
import { NativeAuthError } from './native-auth-protocol.ts';
import { FriendshipError, parseFriendshipList, parseSocialCapabilities } from './friendships.ts';
import type { SocialCapabilities } from './friendships.ts';
import {
  GameRecommendationError, RECOMMENDATION_RETIREMENT_WARNING, RECOMMENDATION_UNKNOWN_NOTICE,
  isRecommendableGame, listGameRecommendationsPath, parseGameRecommendationList,
  parseGameRecommendationReceipt, recommendableFriends, recommendationsUiEnabled,
  sendGameRecommendationPath, validUuid, type GameRecommendation,
  type GameRecommendationPacket, type RecommendableFriend,
} from './game-recommendations.ts';

type PickerStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'guest' | 'unavailable' | 'error' | 'capability-off';
type SentStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'guest' | 'unavailable' | 'error';
type Command = { packet: GameRecommendationPacket; status: 'sending' | 'unknown' };

export type GameRecommendationSnapshot = {
  actor: Actor | null;
  foreground: boolean;
  episode: number;
  authority: number;
  gameId: string | null;
  /** Captured eligibility for the focused game at last bind — never auto-send. */
  eligible: boolean;
  pickerOpen: boolean;
  pickerStatus: PickerStatus;
  capabilities: SocialCapabilities | null;
  friends: RecommendableFriend[];
  friendsCursor: string | null;
  friendsNextCursor: string | null;
  selectedFriendshipId: string | null;
  command: Command | null;
  sentStatus: SentStatus;
  sentPreview: GameRecommendation[];
  /** Cursor used for the in-flight / last requested sent page (null = first page). */
  sentCursor: string | null;
  /** Actor/view/asOf-bound next page from the last successful sent read. */
  sentNextCursor: string | null;
  sentHasMore: boolean;
  notice: string | null;
  successNotice: string | null;
  outstandingWarning: string | null;
};

/** Exact UI bind for UNKNOWN unlock / read-only refresh — validated at execution. */
export type RecommendationUnknownBind = {
  actor: Actor;
  packet: GameRecommendationPacket;
  episode: number;
  foreground: boolean;
  authority: number;
};

/** Exact UI bind for post-unlock warning acknowledgement — validated at execution. */
export type RecommendationWarningBind = {
  actor: Actor;
  warning: string;
  episode: number;
  foreground: boolean;
  authority: number;
};

export type GameRecommendationsPort = {
  capabilities: (actor: Actor) => Promise<unknown>;
  listFriends: (cursor: string | null, actor: Actor) => Promise<unknown>;
  listSent: (cursor: string | null, actor: Actor) => Promise<unknown>;
  send: (packet: GameRecommendationPacket, permit: () => boolean) => Promise<unknown>;
  random: () => string;
};

const empty = (
  actor: Actor | null,
  episode: number,
  foreground = true,
  authority = 0,
): GameRecommendationSnapshot => ({
  actor, foreground, episode, authority, gameId: null, eligible: false, pickerOpen: false,
  pickerStatus: 'idle', capabilities: null, friends: [], friendsCursor: null, friendsNextCursor: null,
  selectedFriendshipId: null, command: null, sentStatus: 'idle', sentPreview: [],
  sentCursor: null, sentNextCursor: null, sentHasMore: false,
  notice: null, successNotice: null, outstandingWarning: null,
});

/**
 * Root-owned public game detail recommendation. Commands never auto-dispatch on
 * open/login/return/foreground. Advice ≠ invitation/seat.
 */
export class GameRecommendationsCoordinator {
  private state: GameRecommendationSnapshot = empty(null, 0);
  private listeners = new Set<() => void>();
  private sequence = 0;
  private authority = 0;
  private viewSerial = 0;
  /** Same-actor verified reauth may restore; other account / forget wipe. Never auto-dispatch. */
  private quarantine: {
    actorId: string;
    command: Command | null;
    outstandingWarning: string | null;
  } | null = null;
  private port: GameRecommendationsPort;

  constructor(port: GameRecommendationsPort) { this.port = port; }
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private show(p: Partial<GameRecommendationSnapshot>) {
    this.state = { ...this.state, ...p, authority: this.authority };
    this.listeners.forEach(fn => fn());
  }

  private bindLive(bound: {
    actor: Actor;
    episode: number;
    foreground: boolean;
    authority: number;
  }): boolean {
    return !!this.state.actor
      && sameActor(bound.actor, this.state.actor)
      && bound.episode === this.state.episode
      && bound.foreground === true
      && this.state.foreground
      && bound.authority === this.authority;
  }

  setActor(actor: Actor | null) {
    if (sameActor(actor, this.state.actor) || !actor && !this.state.actor) return;
    if (this.state.actor) {
      this.quarantine = (this.state.command || this.state.outstandingWarning)
        ? {
          actorId: this.state.actor.actorId,
          command: this.state.command,
          outstandingWarning: this.state.outstandingWarning,
        }
        : null;
    }
    if (actor && this.quarantine?.actorId !== actor.actorId) this.quarantine = null;
    const saved = actor ? this.quarantine : null;
    if (actor) this.quarantine = null;
    this.authority++;
    this.sequence++;
    this.viewSerial++;
    const next = empty(
      actor ? { ...actor } : null,
      this.state.episode + 1,
      this.state.foreground,
      this.authority,
    );
    if (!actor || (!saved?.command && !saved?.outstandingWarning)) {
      this.show(next);
      return;
    }
    if (!saved.command) {
      this.show({
        ...next,
        outstandingWarning: saved.outstandingWarning,
        notice: saved.outstandingWarning,
      });
      return;
    }
    const restored = Object.freeze({
      ...saved.command.packet,
      actor: Object.freeze({ ...actor }),
    }) as GameRecommendationPacket;
    const command: Command = { packet: restored, status: 'unknown' };
    this.show({
      ...next,
      command,
      outstandingWarning: saved.outstandingWarning,
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  }

  /** Explicit logout wipes parked UNKNOWN and private command state before fencing auth. */
  forget = () => {
    this.quarantine = null;
    this.authority++;
    this.sequence++;
    this.viewSerial++;
    this.show(empty(null, this.state.episode + 1, this.state.foreground, this.authority));
  };

  /**
   * Explicit local unlock of held UNKNOWN — outcome stays unknown;
   * never invents noncommit. Outstanding warning blocks new actions until ack.
   * Never same-key resend. Stale UI callbacks must carry the exact captured bind.
   */
  unlockUnknown = (bound: RecommendationUnknownBind) => {
    const c = this.state.command;
    if (!c || c.status !== 'unknown') return;
    if (c.packet !== bound.packet) return;
    if (!sameActor(bound.actor, c.packet.actor)) return;
    if (!this.bindLive(bound)) return;
    // Original-packet recovery stays reachable after the source game becomes
    // ineligible or the user navigates to another game — bind still fences
    // actor/episode/foreground/authority and exact packet identity.
    this.quarantine = null;
    this.authority++;
    this.sequence++;
    this.show({
      command: null,
      episode: this.state.episode + 1,
      pickerOpen: false,
      friends: [],
      friendsCursor: null,
      friendsNextCursor: null,
      selectedFriendshipId: null,
      pickerStatus: 'idle',
      sentStatus: 'idle',
      sentPreview: [],
      sentCursor: null,
      sentNextCursor: null,
      sentHasMore: false,
      outstandingWarning: RECOMMENDATION_RETIREMENT_WARNING,
      notice: RECOMMENDATION_RETIREMENT_WARNING,
      successNotice: null,
    });
  };

  /** Explicit acknowledgement of post-unlock warning — required before any new action. */
  acknowledgeOutstandingWarning = (bound: RecommendationWarningBind) => {
    const warning = this.state.outstandingWarning;
    if (!warning || warning !== bound.warning) return;
    if (!this.bindLive(bound)) return;
    this.show({
      outstandingWarning: null,
      notice: this.state.notice === warning ? null : this.state.notice,
    });
  };

  private surfaceNotice(): string | null {
    if (this.state.command?.status === 'unknown') return RECOMMENDATION_UNKNOWN_NOTICE;
    return this.state.outstandingWarning;
  }

  setForeground = (foreground: boolean) => {
    if (foreground === this.state.foreground) return;
    this.sequence++;
    this.show({
      foreground,
      episode: this.state.episode + 1,
      friends: [],
      friendsCursor: null,
      friendsNextCursor: null,
      capabilities: null,
      selectedFriendshipId: null,
      pickerStatus: this.state.pickerOpen ? 'loading' : 'idle',
      sentStatus: this.state.command?.status === 'unknown' ? 'idle' : this.state.sentStatus,
      sentPreview: [],
      sentCursor: null,
      sentNextCursor: null,
      sentHasMore: false,
      notice: this.surfaceNotice(),
      ...(this.state.command ? { command: { packet: this.state.command.packet, status: 'unknown' as const } } : {}),
    });
  };

  /**
   * Bind panel to a game detail. Release retires only this viewSerial.
   * Eligibility is captured; never auto-opens picker or POSTs.
   */
  focus = (
    gameId: string,
    game: { status: string; visibility: string; startsAt: string },
  ): (() => void) => {
    const noop = () => {};
    if (!validUuid(gameId)) return noop;
    const viewGen = ++this.viewSerial;
    this.sequence++;
    const eligible = isRecommendableGame(game);
    // Retain in-progress UNKNOWN sent pages when remounting the original game;
    // foreign-game focus keeps the packet but resets the read-only sent page.
    const sameUnknownGame = this.state.command?.status === 'unknown'
      && this.state.command.packet.gameId === gameId;
    this.show({
      gameId,
      eligible,
      episode: this.state.episode + 1,
      pickerOpen: false,
      pickerStatus: 'idle',
      friends: [],
      friendsCursor: null,
      friendsNextCursor: null,
      selectedFriendshipId: null,
      capabilities: null,
      sentStatus: sameUnknownGame ? this.state.sentStatus : 'idle',
      sentPreview: sameUnknownGame ? this.state.sentPreview : [],
      sentCursor: sameUnknownGame ? this.state.sentCursor : null,
      sentNextCursor: sameUnknownGame ? this.state.sentNextCursor : null,
      sentHasMore: sameUnknownGame ? this.state.sentHasMore : false,
      successNotice: null,
      notice: this.surfaceNotice(),
      ...(this.state.command && this.state.command.packet.gameId !== gameId
        ? { command: { packet: this.state.command.packet, status: 'unknown' as const } }
        : {}),
    });
    return () => {
      if (this.viewSerial !== viewGen) return;
      this.sequence++;
      this.show({
        gameId: null,
        eligible: false,
        episode: this.state.episode + 1,
        pickerOpen: false,
        pickerStatus: 'idle',
        friends: [],
        friendsCursor: null,
        friendsNextCursor: null,
        selectedFriendshipId: null,
        capabilities: null,
        notice: this.surfaceNotice(),
      });
    };
  };

  openPicker = () => {
    const s = this.state;
    if (!s.actor || !s.foreground || !s.gameId || !s.eligible || s.command || s.outstandingWarning) return;
    this.sequence++;
    this.show({
      pickerOpen: true,
      pickerStatus: 'loading',
      friends: [],
      friendsCursor: null,
      friendsNextCursor: null,
      selectedFriendshipId: null,
      capabilities: null,
      episode: this.state.episode + 1,
      successNotice: null,
      notice: null,
    });
  };

  closePicker = () => {
    if (this.state.command?.status === 'sending') return;
    this.sequence++;
    this.show({
      pickerOpen: false,
      pickerStatus: 'idle',
      friends: [],
      friendsCursor: null,
      friendsNextCursor: null,
      selectedFriendshipId: null,
      episode: this.state.episode + 1,
      notice: this.surfaceNotice(),
    });
  };

  selectFriend = (friendshipId: string) => {
    if (!this.state.pickerOpen || this.state.command || this.state.outstandingWarning) return;
    if (!this.state.friends.some(f => f.friendshipId === friendshipId)) return;
    this.show({ selectedFriendshipId: friendshipId });
  };

  nextFriendsPage = () => {
    if (!this.state.pickerOpen || this.state.pickerStatus !== 'ready' || !this.state.friendsNextCursor) return;
    if (this.state.command || this.state.outstandingWarning) return;
    this.sequence++;
    this.show({
      friendsCursor: this.state.friendsNextCursor,
      pickerStatus: 'loading',
      episode: this.state.episode + 1,
      notice: this.state.outstandingWarning,
    });
  };

  refreshFriends = () => {
    if (!this.state.pickerOpen) return;
    this.sequence++;
    this.show({
      friendsCursor: null,
      friends: [],
      friendsNextCursor: null,
      capabilities: null,
      selectedFriendshipId: null,
      pickerStatus: 'loading',
      episode: this.state.episode + 1,
      notice: this.state.outstandingWarning,
    });
  };

  /**
   * Explicit READ-ONLY refresh of own sent recommendations while UNKNOWN is held.
   * GET only — never POSTs, never settles UNKNOWN, never invents commit/noncommit.
   * Reachable from any focused game while the exact original packet bind is live.
   */
  refreshUnknownSent = (bound: RecommendationUnknownBind) => {
    const c = this.state.command;
    if (!c || c.status !== 'unknown') return;
    if (c.packet !== bound.packet) return;
    if (!sameActor(bound.actor, c.packet.actor)) return;
    if (!this.bindLive(bound)) return;
    this.sequence++;
    this.show({
      sentStatus: 'loading',
      sentPreview: [],
      sentCursor: null,
      sentNextCursor: null,
      sentHasMore: false,
      episode: this.state.episode + 1,
      command: { packet: c.packet, status: 'unknown' },
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  };

  /**
   * Explicit next-page read of own sent facts while UNKNOWN is held.
   * Preserves actor/view/asOf-bound cursor; never POSTs or settles UNKNOWN.
   */
  nextSentPage = (bound: RecommendationUnknownBind) => {
    const c = this.state.command;
    if (!c || c.status !== 'unknown') return;
    if (c.packet !== bound.packet) return;
    if (!sameActor(bound.actor, c.packet.actor)) return;
    if (!this.bindLive(bound)) return;
    if (this.state.sentStatus !== 'ready' || !this.state.sentNextCursor) return;
    this.sequence++;
    this.show({
      sentCursor: this.state.sentNextCursor,
      sentStatus: 'loading',
      episode: this.state.episode + 1,
      command: { packet: c.packet, status: 'unknown' },
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  };

  loadFriends = async () => {
    const actor = this.state.actor, episode = this.state.episode, sequence = ++this.sequence;
    const cursor = this.state.friendsCursor;
    if (!this.state.pickerOpen || !this.state.foreground || !this.state.gameId) return;
    if (!actor) { this.show({ pickerStatus: 'guest', friends: [], capabilities: null }); return; }
    const retained = this.state.command?.status === 'unknown'
      ? RECOMMENDATION_UNKNOWN_NOTICE
      : (this.state.outstandingWarning ?? null);
    this.show({ pickerStatus: 'loading', notice: retained });
    try {
      const capabilities = parseSocialCapabilities(await this.port.capabilities(actor));
      if (sequence !== this.sequence || !sameActor(actor, this.state.actor) || episode !== this.state.episode) return;
      if (!recommendationsUiEnabled(capabilities)) {
        this.show({
          capabilities, friends: [], pickerStatus: 'capability-off',
          ...(retained ? { notice: retained } : {}),
        });
        return;
      }
      const page = parseFriendshipList(await this.port.listFriends(cursor, actor));
      if (sequence !== this.sequence || !sameActor(actor, this.state.actor) || episode !== this.state.episode) return;
      if (this.state.friendsCursor !== cursor || !this.state.pickerOpen) return;
      const friends = cursor
        ? [...this.state.friends, ...recommendableFriends(page.items)]
        : recommendableFriends(page.items);
      const dedup = new Map(friends.map(f => [f.friendshipId, f]));
      const merged = [...dedup.values()];
      this.show({
        capabilities,
        friends: merged,
        friendsNextCursor: page.nextCursor,
        pickerStatus: merged.length || page.nextCursor ? 'ready' : 'empty',
        ...(retained ? { notice: retained } : {}),
      });
    } catch (error) {
      if (sequence !== this.sequence || !sameActor(actor, this.state.actor)) return;
      if (error instanceof FriendshipError && error.kind === 'authority'
        || error instanceof NativeAuthError && error.kind === 'authority'
        || error instanceof GameRecommendationError && error.kind === 'authority') {
        this.show({ pickerStatus: 'guest', friends: [], capabilities: null });
        return;
      }
      const unavailable = (error instanceof FriendshipError || error instanceof GameRecommendationError)
        && error.kind === 'refused' && [403, 404, 503].includes(error.status);
      this.show({
        pickerStatus: unavailable ? 'unavailable' : 'error', friends: [],
        notice: retained ?? (unavailable ? null : 'Не удалось загрузить друзей'),
      });
    }
  };

  loadSent = async () => {
    const actor = this.state.actor, episode = this.state.episode, sequence = ++this.sequence;
    const cursor = this.state.sentCursor;
    if (!this.state.foreground || this.state.sentStatus !== 'loading') return;
    if (!actor) {
      this.show({
        sentStatus: 'guest', sentPreview: [], sentCursor: null, sentNextCursor: null, sentHasMore: false,
      });
      return;
    }
    // Reads never settle UNKNOWN — match, miss, empty, sparse, or failed pages alike.
    const retained = this.state.command?.status === 'unknown'
      ? RECOMMENDATION_UNKNOWN_NOTICE
      : (this.state.outstandingWarning ?? null);
    const heldUnknown = this.state.command?.status === 'unknown' ? this.state.command.packet : null;
    try {
      listGameRecommendationsPath('sent', cursor);
      const page = parseGameRecommendationList(await this.port.listSent(cursor, actor));
      if (sequence !== this.sequence || !sameActor(actor, this.state.actor) || episode !== this.state.episode) return;
      if (this.state.sentCursor !== cursor) return;
      if (heldUnknown && this.state.command?.packet !== heldUnknown) return;
      const sentPreview = cursor ? [...this.state.sentPreview, ...page.items] : page.items;
      const next = page.nextCursor;
      this.show({
        sentPreview,
        sentNextCursor: next,
        sentHasMore: Boolean(next),
        sentStatus: sentPreview.length || next ? 'ready' : 'empty',
        notice: retained ?? this.state.notice,
        ...(heldUnknown ? { command: { packet: heldUnknown, status: 'unknown' as const } } : {}),
      });
    } catch (error) {
      if (sequence !== this.sequence || !sameActor(actor, this.state.actor)) return;
      if (heldUnknown && this.state.command?.packet !== heldUnknown) return;
      if (error instanceof GameRecommendationError && error.kind === 'authority'
        || error instanceof NativeAuthError && error.kind === 'authority') {
        this.show({
          sentStatus: 'guest', sentPreview: [], sentCursor: null, sentNextCursor: null, sentHasMore: false,
          ...(heldUnknown
            ? { command: { packet: heldUnknown, status: 'unknown' as const }, notice: RECOMMENDATION_UNKNOWN_NOTICE }
            : {}),
        });
        return;
      }
      const unavailable = error instanceof GameRecommendationError && error.kind === 'refused'
        && [403, 404, 503].includes(error.status);
      // Failed/stale page leaves prior preview and immutable UNKNOWN untouched.
      this.show({
        sentStatus: unavailable ? 'unavailable' : 'error',
        sentNextCursor: null,
        sentHasMore: false,
        notice: retained ?? this.state.notice,
        ...(heldUnknown
          ? { command: { packet: heldUnknown, status: 'unknown' as const } }
          : { sentPreview: [] }),
      });
    }
  };

  send = async () => {
    const s = this.state;
    if (!s.actor || !s.foreground || !s.gameId || !s.eligible || !s.pickerOpen) return;
    if (s.command || s.outstandingWarning || !s.selectedFriendshipId) return;
    if (!recommendationsUiEnabled(s.capabilities)) return;
    if (!s.friends.some(f => f.friendshipId === s.selectedFriendshipId)) return;
    const gameId = s.gameId;
    const friendshipId = s.selectedFriendshipId;
    const path = sendGameRecommendationPath(gameId);
    const packet = Object.freeze({
      actor: Object.freeze({ ...s.actor }),
      gameId,
      friendshipId,
      key: this.port.random(),
      path,
      body: Object.freeze({ friendshipId }),
      viewLease: s.episode,
    }) as GameRecommendationPacket;
    const command: Command = { packet, status: 'sending' };
    this.show({ command, notice: null, successNotice: null });
    await this.dispatch(command);
  };

  private holdUnknown(packet: GameRecommendationPacket) {
    this.show({
      command: { packet, status: 'unknown' },
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  }

  private async dispatch(command: Command) {
    const packet = command.packet;
    const authority = this.authority;
    const activeLease = packet.viewLease;
    this.show({ command: { packet, status: 'sending' }, notice: null });
    const surfaceOk = () => sameActor(packet.actor, this.state.actor)
      && this.state.command?.packet === packet
      && activeLease === this.state.episode
      && this.state.gameId === packet.gameId
      && this.state.foreground;
    const valid = () => surfaceOk() && authority === this.authority;
    const holdIfStillOwner = () => {
      if (!sameActor(packet.actor, this.state.actor) || this.state.command?.packet !== packet) return;
      this.holdUnknown(packet);
    };
    try {
      const receipt = parseGameRecommendationReceipt(
        await this.port.send(packet, () => valid()),
      );
      if (!valid()) {
        holdIfStillOwner();
        return;
      }
      // Neutral copy for both 201 new and 200 already-active — do not claim new delivery.
      this.show({
        command: null,
        pickerOpen: false,
        pickerStatus: 'idle',
        friends: [],
        friendsCursor: null,
        friendsNextCursor: null,
        selectedFriendshipId: null,
        sentStatus: 'idle',
        sentPreview: [],
        sentCursor: null,
        sentNextCursor: null,
        sentHasMore: false,
        successNotice: 'Совет записан. Место не резервируется.',
        notice: null,
      });
      return receipt;
    } catch (error) {
      if (!valid()) {
        holdIfStillOwner();
        return;
      }
      const refusal = error instanceof GameRecommendationError && error.kind === 'refused'
        && !['KEY_REUSED', 'IDEMPOTENCY_KEY_REUSED', 'COMMAND_IN_PROGRESS'].includes(error.code);
      this.show({
        command: refusal ? null : { packet, status: 'unknown' },
        notice: refusal
          ? 'Совет сейчас недоступен. Проверьте условия снова.'
          : RECOMMENDATION_UNKNOWN_NOTICE,
      });
    }
  }
}
