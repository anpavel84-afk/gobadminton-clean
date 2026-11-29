import { sameActor } from './participation.ts';
import type { Actor } from './participation.ts';
import { NativeAuthError } from './native-auth-protocol.ts';
import { FriendshipError, ownFriendsPrerequisite, parseSocialCapabilities } from './friendships.ts';
import type { SocialCapabilities } from './friendships.ts';
import { ProfileError, type OwnProfile } from './profile.ts';
import {
  GameRecommendationError, RECOMMENDATION_RETIREMENT_WARNING, RECOMMENDATION_UNKNOWN_NOTICE,
  hideGameRecommendationPath, listGameRecommendationsPath, parseGameRecommendationDecisionReceipt,
  parseGameRecommendationList, recommendationsUiEnabled, recommendationDecisionPath,
  validUuid, withdrawGameRecommendationPath,
  type GameRecommendation, type GameRecommendationDecisionAction,
  type GameRecommendationDecisionPacket,
} from './game-recommendations.ts';

type LaneStatus = 'idle' | 'loading' | 'ready' | 'guest' | 'prerequisite' | 'unavailable' | 'error' | 'capability-off';
type Command = { packet: GameRecommendationDecisionPacket; status: 'sending' | 'unknown' };

export type MyGameRecommendationsSnapshot = {
  actor: Actor | null;
  foreground: boolean;
  episode: number;
  authority: number;
  /** My Games surface lease — lists load only while active+foreground. */
  active: boolean;
  capabilities: SocialCapabilities | null;
  receivedStatus: LaneStatus;
  receivedItems: GameRecommendation[];
  receivedCursor: string | null;
  receivedNextCursor: string | null;
  sentStatus: LaneStatus;
  sentItems: GameRecommendation[];
  sentCursor: string | null;
  sentNextCursor: string | null;
  command: Command | null;
  notice: string | null;
  successNotice: string | null;
  outstandingWarning: string | null;
};

/** Exact UI bind for UNKNOWN unlock / read-only refresh — validated at execution. */
export type MyGameRecommendationUnknownBind = {
  actor: Actor;
  packet: GameRecommendationDecisionPacket;
  episode: number;
  foreground: boolean;
  authority: number;
};

/** Exact UI bind for post-unlock warning acknowledgement — validated at execution. */
export type MyGameRecommendationWarningBind = {
  actor: Actor;
  warning: string;
  episode: number;
  foreground: boolean;
  authority: number;
};

export type MyGameRecommendationsPort = {
  capabilities: (actor: Actor) => Promise<unknown>;
  ownProfile: (actor: Actor) => Promise<OwnProfile>;
  list: (view: 'received' | 'sent', cursor: string | null, actor: Actor) => Promise<unknown>;
  decide: (packet: GameRecommendationDecisionPacket, permit: () => boolean) => Promise<unknown>;
  random: () => string;
};

const empty = (
  actor: Actor | null,
  episode: number,
  foreground = true,
  authority = 0,
): MyGameRecommendationsSnapshot => ({
  actor, foreground, episode, authority, active: false, capabilities: null,
  receivedStatus: 'idle', receivedItems: [], receivedCursor: null, receivedNextCursor: null,
  sentStatus: 'idle', sentItems: [], sentCursor: null, sentNextCursor: null,
  command: null, notice: null, successNotice: null, outstandingWarning: null,
});

/**
 * Native My Games received/sent recommendations with explicit hide/withdraw.
 * Separate from game-detail send coordinator — never auto-dispatches.
 */
export class MyGameRecommendationsCoordinator {
  private state: MyGameRecommendationsSnapshot = empty(null, 0);
  private listeners = new Set<() => void>();
  /** Shared cancel for actor/activate/foreground; lanes use dedicated counters below. */
  private sequence = 0;
  private receivedSeq = 0;
  private sentSeq = 0;
  private authority = 0;
  private viewSerial = 0;
  private quarantine: {
    actorId: string;
    command: Command | null;
    outstandingWarning: string | null;
  } | null = null;
  private port: MyGameRecommendationsPort;

  constructor(port: MyGameRecommendationsPort) { this.port = port; }
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private show(p: Partial<MyGameRecommendationsSnapshot>) {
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
    }) as GameRecommendationDecisionPacket;
    this.show({
      ...next,
      command: { packet: restored, status: 'unknown' },
      outstandingWarning: saved.outstandingWarning,
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  }

  forget = () => {
    this.quarantine = null;
    this.authority++;
    this.sequence++;
    this.viewSerial++;
    this.show(empty(null, this.state.episode + 1, this.state.foreground, this.authority));
  };

  unlockUnknown = (bound: MyGameRecommendationUnknownBind) => {
    const c = this.state.command;
    if (!c || c.status !== 'unknown') return;
    if (c.packet !== bound.packet) return;
    if (!sameActor(bound.actor, c.packet.actor)) return;
    if (!this.bindLive(bound)) return;
    this.quarantine = null;
    this.authority++;
    this.sequence++;
    this.show({
      command: null,
      episode: this.state.episode + 1,
      outstandingWarning: RECOMMENDATION_RETIREMENT_WARNING,
      notice: RECOMMENDATION_RETIREMENT_WARNING,
      successNotice: null,
    });
  };

  acknowledgeOutstandingWarning = (bound: MyGameRecommendationWarningBind) => {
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
      capabilities: null,
      receivedStatus: this.state.active && foreground ? 'loading' : this.state.active ? 'idle' : 'idle',
      receivedItems: [],
      receivedCursor: null,
      receivedNextCursor: null,
      sentStatus: this.state.active && foreground ? 'loading' : 'idle',
      sentItems: [],
      sentCursor: null,
      sentNextCursor: null,
      notice: this.surfaceNotice(),
      ...(this.state.command ? { command: { packet: this.state.command.packet, status: 'unknown' as const } } : {}),
    });
  };

  /**
   * Bind My Games recommendation surface. Release retires only this viewSerial.
   * Never auto-POSTs; both lanes reload explicitly while active+foreground.
   */
  activate = (): (() => void) => {
    const viewGen = ++this.viewSerial;
    this.sequence++;
    this.show({
      active: true,
      episode: this.state.episode + 1,
      capabilities: null,
      receivedStatus: 'loading',
      receivedItems: [],
      receivedCursor: null,
      receivedNextCursor: null,
      sentStatus: 'loading',
      sentItems: [],
      sentCursor: null,
      sentNextCursor: null,
      successNotice: null,
      notice: this.surfaceNotice(),
    });
    return () => {
      if (this.viewSerial !== viewGen) return;
      this.sequence++;
      this.show({
        active: false,
        episode: this.state.episode + 1,
        capabilities: null,
        receivedStatus: 'idle',
        receivedItems: [],
        receivedCursor: null,
        receivedNextCursor: null,
        sentStatus: 'idle',
        sentItems: [],
        sentCursor: null,
        sentNextCursor: null,
        notice: this.surfaceNotice(),
      });
    };
  };

  refresh = () => {
    if (!this.state.active || this.state.command || this.state.outstandingWarning) return;
    this.sequence++;
    this.show({
      capabilities: null,
      receivedStatus: 'loading',
      receivedItems: [],
      receivedCursor: null,
      receivedNextCursor: null,
      sentStatus: 'loading',
      sentItems: [],
      sentCursor: null,
      sentNextCursor: null,
      episode: this.state.episode + 1,
      successNotice: null,
      notice: null,
    });
  };

  nextReceivedPage = () => {
    if (!this.state.active || this.state.receivedStatus !== 'ready' || !this.state.receivedNextCursor) return;
    if (this.state.command || this.state.outstandingWarning) return;
    this.sequence++;
    this.show({
      receivedCursor: this.state.receivedNextCursor,
      receivedStatus: 'loading',
      episode: this.state.episode + 1,
      notice: this.state.outstandingWarning,
    });
  };

  nextSentPage = () => {
    if (!this.state.active || this.state.sentStatus !== 'ready' || !this.state.sentNextCursor) return;
    if (this.state.command || this.state.outstandingWarning) return;
    this.sequence++;
    this.show({
      sentCursor: this.state.sentNextCursor,
      sentStatus: 'loading',
      episode: this.state.episode + 1,
      notice: this.state.outstandingWarning,
    });
  };

  /**
   * Explicit READ-ONLY refresh of the lane matching the held UNKNOWN action.
   * GET only — never POSTs, never settles UNKNOWN from empty/missing rows.
   */
  refreshUnknownList = (bound: MyGameRecommendationUnknownBind) => {
    const c = this.state.command;
    if (!c || c.status !== 'unknown') return;
    if (c.packet !== bound.packet) return;
    if (!sameActor(bound.actor, c.packet.actor)) return;
    if (!this.bindLive(bound)) return;
    const received = c.packet.action === 'hide';
    this.sequence++;
    this.show({
      episode: this.state.episode + 1,
      command: { packet: c.packet, status: 'unknown' },
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
      ...(received
        ? {
          receivedStatus: 'loading' as const,
          receivedItems: [],
          receivedCursor: null,
          receivedNextCursor: null,
        }
        : {
          sentStatus: 'loading' as const,
          sentItems: [],
          sentCursor: null,
          sentNextCursor: null,
        }),
    });
  };

  loadReceived = async () => {
    await this.loadLane('received');
  };

  loadSent = async () => {
    await this.loadLane('sent');
  };

  private laneLive(
    view: 'received' | 'sent',
    actor: Actor,
    episode: number,
    laneSeq: number,
    globalSeq: number,
  ): boolean {
    if (globalSeq !== this.sequence) return false;
    if (view === 'received' ? laneSeq !== this.receivedSeq : laneSeq !== this.sentSeq) return false;
    return sameActor(actor, this.state.actor) && episode === this.state.episode;
  }

  private async loadLane(view: 'received' | 'sent') {
    const actor = this.state.actor, episode = this.state.episode, globalSeq = this.sequence;
    const laneSeq = view === 'received' ? ++this.receivedSeq : ++this.sentSeq;
    const cursor = view === 'received' ? this.state.receivedCursor : this.state.sentCursor;
    const status = view === 'received' ? this.state.receivedStatus : this.state.sentStatus;
    if (!this.state.active || !this.state.foreground || status !== 'loading') return;
    if (!actor) {
      this.show({
        receivedStatus: 'guest', sentStatus: 'guest',
        receivedItems: [], sentItems: [],
        receivedCursor: null, sentCursor: null,
        receivedNextCursor: null, sentNextCursor: null,
      });
      return;
    }
    const retained = this.state.command?.status === 'unknown'
      ? RECOMMENDATION_UNKNOWN_NOTICE
      : (this.state.outstandingWarning ?? null);
    const heldUnknown = this.state.command?.status === 'unknown' ? this.state.command.packet : null;
    try {
      listGameRecommendationsPath(view, cursor);
      let capabilities = this.state.capabilities;
      if (!capabilities || cursor === null) {
        capabilities = parseSocialCapabilities(await this.port.capabilities(actor));
        if (!this.laneLive(view, actor, episode, laneSeq, globalSeq)) return;
        if (!recommendationsUiEnabled(capabilities)) {
          const profile = await this.port.ownProfile(actor);
          if (!this.laneLive(view, actor, episode, laneSeq, globalSeq)) return;
          const statusOff: LaneStatus = ownFriendsPrerequisite(profile) ? 'prerequisite' : 'capability-off';
          // Capability gate is actor-wide — retire both lanes without inventing empty success.
          this.receivedSeq++;
          this.sentSeq++;
          this.show({
            capabilities,
            receivedStatus: statusOff,
            sentStatus: statusOff,
            receivedItems: [],
            sentItems: [],
            receivedCursor: null,
            sentCursor: null,
            receivedNextCursor: null,
            sentNextCursor: null,
            ...(retained ? { notice: retained } : {}),
            ...(heldUnknown ? { command: { packet: heldUnknown, status: 'unknown' as const } } : {}),
          });
          return;
        }
      }
      const page = parseGameRecommendationList(await this.port.list(view, cursor, actor));
      if (!this.laneLive(view, actor, episode, laneSeq, globalSeq)) return;
      if (view === 'received' ? this.state.receivedCursor !== cursor : this.state.sentCursor !== cursor) return;
      if (heldUnknown && this.state.command?.packet !== heldUnknown) return;
      if (view === 'received') {
        const items = cursor ? [...this.state.receivedItems, ...page.items] : page.items;
        const dedup = [...new Map(items.map(i => [i.id, i])).values()];
        this.show({
          capabilities,
          receivedItems: dedup,
          receivedNextCursor: page.nextCursor,
          receivedStatus: 'ready',
          notice: retained ?? this.state.notice,
          ...(heldUnknown ? { command: { packet: heldUnknown, status: 'unknown' as const } } : {}),
        });
      } else {
        const items = cursor ? [...this.state.sentItems, ...page.items] : page.items;
        const dedup = [...new Map(items.map(i => [i.id, i])).values()];
        this.show({
          capabilities,
          sentItems: dedup,
          sentNextCursor: page.nextCursor,
          sentStatus: 'ready',
          notice: retained ?? this.state.notice,
          ...(heldUnknown ? { command: { packet: heldUnknown, status: 'unknown' as const } } : {}),
        });
      }
    } catch (error) {
      if (!this.laneLive(view, actor, episode, laneSeq, globalSeq)) return;
      if (heldUnknown && this.state.command?.packet !== heldUnknown) return;
      if (error instanceof GameRecommendationError && error.kind === 'authority'
        || error instanceof NativeAuthError && error.kind === 'authority'
        || error instanceof FriendshipError && error.kind === 'authority'
        || error instanceof ProfileError && error.kind === 'authority') {
        this.receivedSeq++;
        this.sentSeq++;
        this.show({
          receivedStatus: 'guest',
          sentStatus: 'guest',
          receivedItems: [],
          sentItems: [],
          receivedCursor: null,
          sentCursor: null,
          receivedNextCursor: null,
          sentNextCursor: null,
          capabilities: null,
          ...(heldUnknown
            ? { command: { packet: heldUnknown, status: 'unknown' as const }, notice: RECOMMENDATION_UNKNOWN_NOTICE }
            : {}),
        });
        return;
      }
      const unavailable = (error instanceof GameRecommendationError || error instanceof FriendshipError)
        && error.kind === 'refused' && [403, 404, 503].includes(error.status);
      const failStatus: LaneStatus = unavailable ? 'unavailable' : 'error';
      if (view === 'received') {
        this.show({
          receivedStatus: failStatus,
          receivedNextCursor: null,
          notice: retained ?? this.state.notice,
          ...(heldUnknown
            ? { command: { packet: heldUnknown, status: 'unknown' as const } }
            : { receivedItems: [] }),
        });
      } else {
        this.show({
          sentStatus: failStatus,
          sentNextCursor: null,
          notice: retained ?? this.state.notice,
          ...(heldUnknown
            ? { command: { packet: heldUnknown, status: 'unknown' as const } }
            : { sentItems: [] }),
        });
      }
    }
  };

  hide = async (item: GameRecommendation) => {
    await this.decide(item, 'hide');
  };

  withdraw = async (item: GameRecommendation) => {
    if (item.state !== 'active') return;
    await this.decide(item, 'withdraw');
  };

  private async decide(item: GameRecommendation, action: GameRecommendationDecisionAction) {
    const s = this.state;
    if (!s.actor || !s.foreground || !s.active || s.command || s.outstandingWarning) return;
    if (!recommendationsUiEnabled(s.capabilities)) return;
    if (!validUuid(item.id) || typeof item.version !== 'number' || !Number.isInteger(item.version) || item.version < 1) return;
    if (action === 'hide') {
      if (!s.receivedItems.some(row => row.id === item.id && row.version === item.version)) return;
    } else if (!s.sentItems.some(row => row.id === item.id && row.version === item.version && row.state === 'active')) {
      return;
    }
    const path = recommendationDecisionPath(item.id, action);
    if (action === 'hide' && path !== hideGameRecommendationPath(item.id)) return;
    if (action === 'withdraw' && path !== withdrawGameRecommendationPath(item.id)) return;
    const packet = Object.freeze({
      actor: Object.freeze({ ...s.actor }),
      recommendationId: item.id,
      action,
      expectedVersion: item.version,
      key: this.port.random(),
      path,
      body: Object.freeze({ expectedVersion: item.version }),
      viewLease: s.episode,
    }) as GameRecommendationDecisionPacket;
    await this.dispatch({ packet, status: 'sending' });
  }

  private holdUnknown(packet: GameRecommendationDecisionPacket) {
    this.show({
      command: { packet, status: 'unknown' },
      notice: RECOMMENDATION_UNKNOWN_NOTICE,
    });
  }

  private async dispatch(command: Command) {
    const packet = command.packet;
    const authority = this.authority;
    const activeLease = packet.viewLease;
    this.show({ command: { packet, status: 'sending' }, notice: null, successNotice: null });
    const surfaceOk = () => sameActor(packet.actor, this.state.actor)
      && this.state.command?.packet === packet
      && activeLease === this.state.episode
      && this.state.active
      && this.state.foreground;
    const valid = () => surfaceOk() && authority === this.authority;
    const holdIfStillOwner = () => {
      if (!sameActor(packet.actor, this.state.actor) || this.state.command?.packet !== packet) return;
      this.holdUnknown(packet);
    };
    try {
      const receipt = parseGameRecommendationDecisionReceipt(
        await this.port.decide(packet, () => valid()),
        packet.action,
      );
      if (!valid()) {
        holdIfStillOwner();
        return;
      }
      // Well-shaped foreign id must not clear command / announce success — keep exact packet.
      if (receipt.id !== packet.recommendationId) {
        this.holdUnknown(packet);
        return;
      }
      // Success reloads lanes; never infers commit from a prior read.
      this.sequence++;
      this.show({
        command: null,
        episode: this.state.episode + 1,
        successNotice: packet.action === 'hide'
          ? 'Совет скрыт из вашего списка.'
          : 'Совет отозван.',
        notice: null,
        receivedStatus: 'loading',
        receivedItems: [],
        receivedCursor: null,
        receivedNextCursor: null,
        sentStatus: 'loading',
        sentItems: [],
        sentCursor: null,
        sentNextCursor: null,
      });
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
          ? 'Действие сейчас недоступно. Обновите список перед повтором.'
          : RECOMMENDATION_UNKNOWN_NOTICE,
        ...(refusal
          ? {
            receivedStatus: 'loading' as const,
            receivedItems: [],
            receivedCursor: null,
            receivedNextCursor: null,
            sentStatus: 'loading' as const,
            sentItems: [],
            sentCursor: null,
            sentNextCursor: null,
            episode: this.state.episode + 1,
          }
          : {}),
      });
      if (refusal) this.sequence++;
    }
  }
}
