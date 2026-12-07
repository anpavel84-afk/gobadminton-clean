import { DEFAULT_INBOX_COUNTS_POLL_MS } from './remote-config.ts';
import type { InboxCountsPollMs } from './remote-config.ts';
import { MessagesError, mergeMessages, mutationPath, parseInvitation, seq } from './messages.ts';
import type { Conversation, DirectMessage, GameChat, GameChatMember, GameInvitation, InboxCounts, InboxFilter, InboxItem, InboxPage, MessageResource, MessageAction, MessageBody, MessagePage } from './messages.ts';
import type { Actor } from './participation.ts';
import { sameActor } from './participation.ts';
export type MessagePacket = Readonly<{ actor: Readonly<Actor>; resource: Readonly<MessageResource>; action: MessageAction;
  method: 'POST'; path: string; body: MessageBody; key: string; clientMessageId?: string }>;
export type MessagesPort = {
  inbox: (filter: InboxFilter, cursor?: string) => Promise<InboxPage>; counts: () => Promise<InboxCounts>; identity: () => Promise<string>;
  direct: (id: string) => Promise<Conversation>; game: (id: string) => Promise<GameChat>; members: (id: string) => Promise<GameChatMember[]>;
  invitation: (id: string) => Promise<GameInvitation>; history: (r: MessageResource, before?: string, after?: string) => Promise<MessagePage<DirectMessage>>;
  /** Current managed-game projection pages — manager revoke eligibility only; never inviter/createdByMe inference. */
  managed: (cursor?: string) => Promise<{ items: ReadonlyArray<{ id: string }>; nextCursor: string | null }>;
  send: (packet: MessagePacket) => Promise<unknown>;
};
export type MessagesClock = { now: () => number; schedule: (callback: () => void, delay: number) => () => void };
const clock: MessagesClock = { now: () => Date.now(), schedule: (callback, delay) => {
  const timer = setTimeout(callback,delay); return () => clearTimeout(timer);
} };
type ReadLane = 'counts' | 'inbox' | 'detail';
// A safety event or explicit safety replay grants one GET per affected lane, never a mutation permit.
type SafetyRead = { generation: number; revision: number; focus: number; view: number; peer: string; blocked: boolean; filter: InboxFilter; resource?: MessageResource };
type Pending = { packet: MessagePacket; state: 'sending' | 'unknown' };
type Detail = { resource: MessageResource; status: 'loading' | 'ready' | 'error'; header: Conversation | GameChat | GameInvitation | null;
  messages: DirectMessage[]; cursor: string | null; members: GameChatMember[]; ownId: string | null; error: string | null; loadingMore: boolean;
  /** True only after current managed-game projection includes invitation.gameId; fail-closed otherwise. */
  managerEligible: boolean };
export type MessagesSnapshot = { viewGeneration: number; actor: Actor | null; counts: InboxCounts | null; countsLoading: boolean;
  filter: InboxFilter; inbox: InboxPage | null; inboxStatus: 'idle' | 'loading' | 'ready' | 'error'; inboxError: boolean; loadingMore: boolean;
  detail: Detail | null; drafts: Readonly<Record<string,string>>; pending: Readonly<Record<string,Pending>>; notice: string | null };
export const resourceKey = (r: MessageResource) => `${r.kind}:${r.id}`;
// A direct request becomes a DM without changing its underlying inbox identity.
const inboxKey = (item: InboxItem) => `${item.kind === 'dm_request' ? 'dm' : item.kind}:${item.id}`;
const matchesFilter = (item: InboxItem, filter: InboxFilter) => filter === 'all' || (filter === 'unread' ? item.unreadCount > 0 : item.attention);
const accessLossNotice = 'Доступ к сообщениям утрачен. Проверьте сеанс.';
const initial = (actor: Actor | null): MessagesSnapshot => ({ viewGeneration: 0, actor, counts: null, countsLoading: false, filter: 'all', inbox: null,
  inboxStatus: 'idle', inboxError: false, loadingMore: false, detail: null, drafts: {}, pending: {}, notice: null });
/** Root-owned, actor/session/generation fenced. Tab lifetimes never own mutation packets. */
export class MessagesCoordinator {
  private snapshot = initial(null);
  private listeners = new Set<() => void>();
  private revision = 0;
  private listRevision = 0;
  private detailRevision = 0;
  private countsRevision = 0;
  private safetyPeers = new Set<string>();
  private safetyAttempts = new WeakMap<MessagePacket, number>();
  private directPeers = new Map<string, string>();
  private accessLoss: { revision: number; key: string } | null = null;
  private foreground = true;
  /** Monotonic lifecycle epoch; any background/foreground transition bumps it. Revoke wire captures before token await. */
  private foregroundGeneration = 0;
  /**
   * Foreground lifecycle last proven by a successful full game detail source (header+history+members).
   * Background→return bumps lifecycle; catchUp alone never marks this — stale cached members cannot enable new safety.
   */
  private gameSafetySourceLifecycle = -1;
  /** One-shot: foreground asked for full game source while detail lane may still be occupied. */
  private gameSafetySourceKick = false;
  private focused: string | null = null;
  private focusResource: MessageResource | null = null;
  private roots = new Set<symbol>();
  private focusLease = 0;
  private reads = new Set<ReadLane>();
  private safetyReadGeneration = 0;
  private safetyReads = new Map<ReadLane, SafetyRead>();
  /** Focus-fenced detail GET coalesced behind an occupied detail lane (invitations have no poll retry). */
  private pendingDetail: { focus: number; resource: MessageResource } | null = null;
  private cancelTimer: (() => void) | null = null;
  private polling = false;
  private detailDue = 0;
  private listDue = 0;
  private countsDue = 0;
  private inboxCountsPollMs: InboxCountsPollMs = DEFAULT_INBOX_COUNTS_POLL_MS;
  private readonly clock: MessagesClock;
  private readonly port: MessagesPort;
  private readonly random: () => string;
  /** Auth wires one MyGames/participation reload after a validated invitation receipt. */
  invitationSettled: (() => void) | null = null;
  constructor(port: MessagesPort, random: () => string, scheduler: MessagesClock = clock) { this.port = port; this.random = random; this.clock = scheduler; }
  /** Root lease: rerenders and overlapping mount cleanup cannot own extra timers. */
  mount = () => {
    const lease = Symbol(), first = this.roots.size === 0;
    this.roots.add(lease); if (first) this.resetDue(); this.schedule();
    return () => {
      if (!this.roots.delete(lease)) return;
      if (!this.roots.size) { this.clearSafetyReads(); ++this.listRevision; ++this.detailRevision; ++this.countsRevision; }
      this.schedule();
    };
  };
  leaseFocus = (resource: MessageResource | 'inbox') => {
    if (resource === 'inbox') { this.focus(null); this.focused = 'inbox'; this.resetDue(); void this.loadInbox(); this.schedule(); }
    else this.focus(resource);
    const lease = this.focusLease;
    return () => { if (lease === this.focusLease) this.focus(null); };
  };
  /** Finite public timing only; no read, mutation or authority transition is granted. */
  setInboxCountsPollMs = (interval: InboxCountsPollMs) => {
    if ((interval !== 15000 && interval !== 30000) || interval === this.inboxCountsPollMs) return;
    this.inboxCountsPollMs = interval;
    this.listDue = this.countsDue = this.clock.now() + interval;
    this.schedule();
  };
  private blocked() { return Object.keys(this.snapshot.pending).length > 0; }
  private resetDue() {
    const now = this.clock.now();
    this.detailDue = now + (this.focusResource?.kind === 'direct' ? 3000 : 15000);
    this.listDue = this.countsDue = now + this.inboxCountsPollMs;
  }
  private canPoll() { return this.roots.size > 0 && !!this.snapshot.actor && this.foreground && !!this.focused && !this.blocked(); }
  private schedule() {
    this.cancelTimer?.(); this.cancelTimer = null;
    if (!this.canPoll()) { this.resetDue(); return; }
    if (this.polling || this.reads.size) return;
    const due = [this.countsDue];
    if (this.focused === 'inbox') due.push(this.listDue);
    else if (this.focusResource?.kind !== 'invitation') due.push(this.detailDue);
    this.cancelTimer = this.clock.schedule(() => { this.cancelTimer = null; void this.poll(); },Math.max(0,Math.min(...due)-this.clock.now()));
  }
  private async poll() {
    if (!this.canPoll() || this.reads.size || this.polling) { this.schedule(); return; }
    this.polling = true;
    const revision = this.revision, focus = this.focusLease, now = this.clock.now();
    const current = () => this.canPoll() && revision === this.revision && focus === this.focusLease;
    try {
      const detail = this.snapshot.detail, resource = this.focusResource;
      if (resource && resource.kind !== 'invitation' && now >= this.detailDue) {
        this.detailDue = now + (resource.kind === 'direct' ? 3000 : 15000);
        if (detail?.status === 'ready') await this.catchUp(resource); else await this.loadDetail(resource);
      }
      if (current() && this.focused === 'inbox' && now >= this.listDue) {
        this.listDue = now + this.inboxCountsPollMs; await this.loadInbox(this.snapshot.filter,undefined,true);
      }
      if (current() && now >= this.countsDue) { this.countsDue = now + this.inboxCountsPollMs; await this.loadCounts(); }
    } finally {
      // Missed ticks coalesce: never replay a backlog after a slow read.
      const end = this.clock.now();
      if (this.detailDue <= end) this.detailDue = end + (this.focusResource?.kind === 'direct' ? 3000 : 15000);
      if (this.listDue <= end) this.listDue = end + this.inboxCountsPollMs;
      if (this.countsDue <= end) this.countsDue = end + this.inboxCountsPollMs;
      this.polling = false; this.schedule();
    }
  }
  private beginRead(lane: ReadLane, safety?: SafetyRead) {
    if (!this.snapshot.actor || !this.foreground || (safety ? !this.validSafetyRead(safety) : this.blocked()) || this.reads.has(lane)) return false;
    this.reads.add(lane); this.schedule(); return true;
  }
  private endRead(lane: ReadLane) {
    this.reads.delete(lane); this.runSafetyRead(lane);
    if (lane === 'detail') {
      this.runPendingDetail();
      // Foreground bump can invalidate an in-flight detail while the lane is still occupied;
      // retry full game source once the lane frees so safety is not stuck on cached members.
      this.ensureGameSafetySource();
    }
    this.schedule();
  }
  /** At most one deferred full game source after an occupied-lane foreground kick; failures do not loop. */
  private ensureGameSafetySource() {
    if (this.gameSafetySourceLifecycle === this.foregroundGeneration) {
      this.gameSafetySourceKick = false;
      return;
    }
    if (!this.gameSafetySourceKick) return;
    if (!this.snapshot.actor || !this.foreground || this.blocked() || this.reads.has('detail')) return;
    const detail = this.snapshot.detail;
    if (!detail || detail.resource.kind !== 'game' || this.focused !== resourceKey(detail.resource)) {
      this.gameSafetySourceKick = false;
      return;
    }
    this.gameSafetySourceKick = false;
    void this.loadDetail(detail.resource);
  }
  private runPendingDetail() {
    const pending = this.pendingDetail;
    if (!pending || this.reads.has('detail')) return;
    if (pending.focus !== this.focusLease || !this.focusResource || resourceKey(this.focusResource) !== resourceKey(pending.resource)
      || this.focused !== resourceKey(pending.resource) || !this.snapshot.actor || !this.foreground) {
      if (pending.focus !== this.focusLease) this.pendingDetail = null;
      return;
    }
    this.pendingDetail = null;
    void this.readDetail(pending.resource);
  }
  private clearSafetyReads() { ++this.safetyReadGeneration; this.safetyReads.clear(); }
  private validSafetyRead(read: SafetyRead) {
    return read.generation === this.safetyReadGeneration && read.revision === this.revision && !!this.snapshot.actor && this.foreground &&
      read.focus === this.focusLease && read.view === this.snapshot.viewGeneration && read.filter === this.snapshot.filter &&
      this.safetyPeers.has(read.peer) === read.blocked;
  }
  private runSafetyRead(lane: ReadLane) {
    const read = this.safetyReads.get(lane);
    if (!read || this.reads.has(lane)) return;
    this.safetyReads.delete(lane);
    if (!this.validSafetyRead(read)) return;
    if (lane === 'counts') void this.readCounts(read);
    else if (lane === 'inbox') void this.readInbox(read.filter, undefined, false, read);
    else if (read.resource && this.directPeers.get(read.resource.id) === read.peer) void this.readDetail(read.resource, false, read);
  }
  getSnapshot = () => this.snapshot;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private show(patch: Partial<MessagesSnapshot>) { this.snapshot = { ...this.snapshot, ...patch }; this.listeners.forEach(fn => fn()); this.schedule(); }
  setActor(actor: Actor | null) {
    if ((!actor && !this.snapshot.actor) || sameActor(actor, this.snapshot.actor)) return;
    this.clearSafetyReads();
    ++this.revision; ++this.listRevision; ++this.detailRevision; ++this.countsRevision; this.focused = null; this.focusResource = null; ++this.focusLease; this.pendingDetail = null; this.resetDue();
    this.safetyPeers.clear(); this.directPeers.clear();
    this.accessLoss = null; this.snapshot = initial(actor); this.show({ viewGeneration: this.focusLease });
  }
  setForeground(active: boolean) {
    if (active === this.foreground) return;
    this.clearSafetyReads();
    this.foreground = active; ++this.foregroundGeneration;
    ++this.listRevision; ++this.detailRevision; ++this.countsRevision;
    this.resetDue();
    this.show({ loadingMore: false, countsLoading: false, detail: this.snapshot.detail ? { ...this.snapshot.detail, loadingMore: false } : null });
    if (active && !this.blocked()) {
      const detail = this.snapshot.detail;
      if (this.focused === 'inbox') void this.loadInbox(this.snapshot.filter,undefined,true);
      else if (detail && this.focused === resourceKey(detail.resource)) {
        // Game: full source incl. members before new safety. Direct keeps catchUp (header+history only).
        if (detail.status === 'ready' && detail.resource.kind === 'game') {
          this.gameSafetySourceKick = true;
          void this.loadDetail(detail.resource);
        } else if (detail.status === 'ready' && detail.resource.kind !== 'invitation') void this.catchUp(detail.resource);
        else void this.loadDetail(detail.resource);
      } else this.runPendingDetail();
    }
  }
  /** Captured per selected-revoke dispatch attempt; background→return invalidates the old attempt. */
  foregroundLifecycle = () => this.foregroundGeneration;
  /** True only after a successful full game detail source for the live foreground lifecycle. */
  gameSafetySourceFresh = () => this.gameSafetySourceLifecycle === this.foregroundGeneration;
  focus(resource: MessageResource | null) {
    this.clearSafetyReads();
    ++this.detailRevision; ++this.listRevision; ++this.focusLease; this.pendingDetail = null;
    this.focused = resource ? resourceKey(resource) : null; this.focusResource = resource;
    // Pending packets/drafts stay in the root owner on tab unmount.
    this.show({ detail: null, viewGeneration: this.snapshot.viewGeneration + 1 }); this.resetDue();
    if (resource && this.foreground) void this.loadDetail(resource);
    this.schedule();
  }
  private valid(revision: number, safety?: SafetyRead) { return revision === this.revision && !!this.snapshot.actor && this.foreground && (safety ? this.validSafetyRead(safety) : !this.blocked()); }
  private failed(error: unknown, safety?: SafetyRead): boolean {
    if (error instanceof MessagesError && error.kind === 'private') {
      if (safety && ![401, 403, 404].includes(error.status)) return false;
      this.clearSafetyReads();
      ++this.revision; ++this.listRevision; ++this.detailRevision; ++this.countsRevision;
      // Keep only the mounted route intent/lease so its existing refresh and blur
      // handlers still work. A safety-only denial hides private DTOs but must not
      // discard an unresolved write or its actor-owned draft to hide the view.
      const resource = this.focusResource, notice = accessLossNotice;
      this.accessLoss = resource ? { revision: this.revision, key: resourceKey(resource) } : null;
      const retained: Partial<MessagesSnapshot> = safety ? { drafts: this.snapshot.drafts,
        pending: Object.fromEntries(Object.entries(this.snapshot.pending).map(([key, value]) => {
          this.safetyAttempts.set(value.packet, this.safetyPermit(value.packet) + 1);
          return [key, { packet: value.packet, state: 'unknown' as const }];
        })) } : {};
      const viewGeneration = this.snapshot.viewGeneration + 1;
      this.snapshot = initial(this.snapshot.actor);
      this.show({ ...retained, viewGeneration, notice, inboxStatus: this.focused === 'inbox' ? 'error' : 'idle',
        detail: resource ? { resource, status: 'error', header: null, messages: [], cursor: null, members: [], ownId: null, error: notice, loadingMore: false, managerEligible: false } : null });
      return true;
    }
    return false;
  }
  loadCounts = () => this.readCounts();
  private readCounts = async (safety?: SafetyRead) => {
    if (!this.beginRead('counts', safety)) return;
    const revision = this.revision, request = ++this.countsRevision;
    this.show({ countsLoading: true });
    try { const counts = await this.port.counts(); if (this.valid(revision, safety) && request === this.countsRevision) this.show({ counts, countsLoading: false }); }
    catch (error) { if (this.valid(revision, safety) && request === this.countsRevision && !this.failed(error, safety)) this.show({ counts: safety ? this.snapshot.counts : null, countsLoading: false }); }
    finally { this.endRead('counts'); }
  };
  loadInbox = (filter = this.snapshot.filter, cursor?: string, quiet = false) => this.readInbox(filter, cursor, quiet);
  private readInbox = async (filter: InboxFilter, cursor?: string, quiet = false, safety?: SafetyRead) => {
    const old = this.snapshot.filter === filter ? this.snapshot.inbox : null;
    if (!this.snapshot.actor || !this.foreground || cursor && (this.snapshot.loadingMore || this.snapshot.filter !== filter || old?.nextCursor !== cursor)) return;
    if (!this.beginRead('inbox', safety)) return;
    const revision = this.revision, request = ++this.listRevision;
    this.show({ filter, loadingMore: !!cursor, inboxStatus: cursor || quiet && old ? 'ready' : 'loading', inbox: old, inboxError: false });
    try {
      const page = await this.port.inbox(filter,cursor);
      if (!this.valid(revision, safety) || request !== this.listRevision) return;
      if (cursor && page.nextCursor === cursor) throw new MessagesError('invalid');
      let inbox = page;
      if (old && (cursor || quiet)) {
        const updates = new Map(page.items.map(item => [inboxKey(item),item]));
        const missing = new Set<string>();
        if (quiet && !cursor && filter !== 'all') {
          // Filtered endpoints omit changed rows. Resolve loaded identities via
          // authorized all-filter pages, stopping when found or coverage ends.
          // Only a complete scan proves absence; never infer it from page one.
          old.items.forEach(item => { if (!updates.has(inboxKey(item))) missing.add(inboxKey(item)); });
          let scanCursor: string | undefined;
          const visited = new Set<string>();
          while (missing.size) {
            const authoritative = await this.port.inbox('all',scanCursor);
            if (!this.valid(revision, safety) || request !== this.listRevision) return;
            for (const item of authoritative.items) {
              const key = inboxKey(item);
              if (missing.delete(key)) updates.set(key,item);
            }
            if (!authoritative.nextCursor) break;
            if (visited.has(authoritative.nextCursor)) throw new MessagesError('invalid');
            visited.add(authoritative.nextCursor); scanCursor = authoritative.nextCursor;
          }
        }
        const items = cursor ? [...old.items,...page.items] : [...page.items,...old.items];
        // Keep the loaded pagination boundary. Absence removes a row only after
        // all-filter exhaustion; replacements can update its kind/filter.
        const merged = new Map(items.map(item => [inboxKey(item),updates.get(inboxKey(item)) ?? item]));
        inbox = { ...page, items: [...merged.values()].filter(item => !missing.has(inboxKey(item)) && matchesFilter(item,filter)), nextCursor: cursor ? page.nextCursor : old.nextCursor };
      }
      this.show({ inbox, counts: page.counts, inboxStatus: 'ready', loadingMore: false });
    } catch (error) { if (this.valid(revision, safety) && request === this.listRevision && !this.failed(error, safety)) this.show({ inboxStatus: cursor || quiet && old ? 'ready' : 'error', inboxError: true, loadingMore: false }); }
    finally { this.endRead('inbox'); }
  };
  loadDetail = (resource: MessageResource, older = false) => this.readDetail(resource, older);
  private readDetail = async (resource: MessageResource, older = false, safety?: SafetyRead) => {
    const key = resourceKey(resource), previous = this.snapshot.detail;
    if (!this.snapshot.actor || !this.foreground || this.focused !== key || older && (!previous?.cursor || previous.loadingMore || previous.status !== 'ready')) return;
    if (!this.beginRead('detail', safety)) {
      // Occupied detail lane only — invitations have no poll; queue so A→B still GETs B when A ends.
      if (!safety && !older && resource.kind === 'invitation' && this.focused === key && this.reads.has('detail'))
        this.pendingDetail = { focus: this.focusLease, resource };
      return;
    }
    this.pendingDetail = null;
    const revision = this.revision, request = ++this.detailRevision;
    const lifecycle = this.foregroundGeneration;
    // Soft keep ready game/direct UI across foreground full reread — safety stays gated until mark below.
    const soft = !older && !safety && previous?.status === 'ready' && resourceKey(previous.resource) === key;
    const fresh: Detail = { resource, status: 'loading', header: null, messages: [], cursor: null, members: [], ownId: null, error: null, loadingMore: false, managerEligible: false };
    this.show({ detail: previous && (older || safety || soft) ? { ...previous, loadingMore: older, error: null } : fresh });
    try {
      let detail: Detail;
      if (older && previous) {
        const page = await this.port.history(resource,previous.cursor!);
        if (page.nextCursor === previous.cursor) throw new MessagesError('invalid');
        detail = { ...previous, messages: mergeMessages(previous.messages,page.items), cursor: page.nextCursor, loadingMore: false };
      } else {
        const ownId = await this.port.identity();
        if (!this.valid(revision, safety) || request !== this.detailRevision) return;
        if (resource.kind === 'invitation') {
          const header = await this.port.invitation(resource.id);
          if (!this.valid(revision, safety) || request !== this.detailRevision) return;
          const managerEligible = await this.resolveManagerEligible(ownId, header, revision, request, safety);
          if (!this.valid(revision, safety) || request !== this.detailRevision) return;
          detail = { ...fresh, ownId, status: 'ready', header, managerEligible };
        } else {
          const [header,page,members] = await Promise.all([resource.kind === 'direct' ? this.port.direct(resource.id) : this.port.game(resource.id),
            this.port.history(resource), resource.kind === 'game' ? this.port.members(resource.id) : Promise.resolve([])]);
          detail = { ...fresh, ownId, status: 'ready', header, messages: mergeMessages(safety && previous ? previous.messages : [],page.items), cursor: safety && previous ? previous.cursor : page.nextCursor, members };
        }
      }
      if (safety && resource.kind === 'direct' && detail.header && 'peer' in detail.header && detail.header.peer.publicPlayerId !== safety.peer) return;
      if (this.valid(revision, safety) && request === this.detailRevision && this.focused === key) {
        const resolved = this.accessLoss?.revision === revision && this.accessLoss.key === key;
        if (resolved) this.accessLoss = null;
        if (resource.kind === 'direct' && detail.header && 'peer' in detail.header) this.directPeers.set(resource.id, detail.header.peer.publicPlayerId);
        // Only a matching current full game source marks fresh; publish before notify so subscribers see ready+fresh atomically. Failure/old in-flight never reaches here.
        if (resource.kind === 'game' && !older && lifecycle === this.foregroundGeneration)
          this.gameSafetySourceLifecycle = lifecycle;
        this.show({ detail, ...(resolved && this.snapshot.notice === accessLossNotice ? { notice: null } : {}) });
      }
    } catch (error) {
      if (this.valid(revision, safety) && request === this.detailRevision && !this.failed(error, safety)) this.show({ detail: (older || safety || soft) && previous ? { ...previous, loadingMore: false, error: 'Не удалось загрузить историю' } : { ...fresh, status: 'error', error: 'Переписка недоступна. Попробуйте обновить.' } });
    } finally { this.endRead('detail'); }
  };
  /** Catch up with decimal strings. Every page is authorized; generation prevents cursor/A→B→A publication. */
  catchUp = async (resource: MessageResource) => {
    const previous = this.snapshot.detail, key = resourceKey(resource);
    if (!previous || previous.status !== 'ready' || !previous.header || resource.kind === 'invitation' || this.focused !== key || !this.foreground) return;
    if (!this.beginRead('detail')) return;
    const revision = this.revision, request = ++this.detailRevision;
    try {
      const header = resource.kind === 'direct' ? await this.port.direct(resource.id) : await this.port.game(resource.id);
      if (!this.valid(revision) || request !== this.detailRevision) return;
      let messages = previous.messages, watermark = messages.at(-1)?.seq ?? '0';
      // Four pages per visible update; next foreground/update continues from the committed watermark.
      for (let i=0;i<4;i++) {
        const page = await this.port.history(resource,undefined,watermark);
        if (!this.valid(revision) || request !== this.detailRevision) return;
        if (!page.items.length) break;
        const next = mergeMessages([],page.items).at(-1)!.seq;
        if (BigInt(next) <= BigInt(watermark)) throw new MessagesError('invalid');
        messages = mergeMessages(messages,page.items); watermark = next;
        if (!page.nextCursor) break;
      }
      if (this.valid(revision) && request === this.detailRevision && this.focused === key) this.show({ detail: { ...previous, header, messages } });
    } catch (error) { if (this.valid(revision) && request === this.detailRevision && !this.failed(error)) this.show({ notice: 'Не удалось обновить сообщения' }); }
    finally { this.endRead('detail'); }
  };
  isPeerSafetyHeld = (peer: string) => this.safetyPeers.has(peer);
  safetyPermit = (packet: MessagePacket) => this.safetyAttempts.get(packet) ?? 0;
  mayDispatchSafety = (packet: MessagePacket, permit = this.safetyPermit(packet)) => permit === this.safetyPermit(packet) && !this.safetyHeld(packet.resource, packet.action);
  /**
   * Revoke-only final wire permit (post token await): same dispatch attempt + current
   * actor/session + captured view + focused invitation route + captured foreground lifecycle.
   * Background→return bumps lifecycle even when viewGeneration is unchanged; live boolean alone is not enough.
   * Accept/send/read keep mayDispatchSafety only.
   */
  mayDispatchRevoke = (packet: MessagePacket, permit: number, viewGeneration: number, foregroundGeneration: number) =>
    packet.action === 'revoke'
    && packet.resource.kind === 'invitation'
    && this.mayDispatchSafety(packet, permit)
    && sameActor(packet.actor, this.snapshot.actor)
    && this.foreground
    && this.foregroundGeneration === foregroundGeneration
    && this.focused === resourceKey(packet.resource)
    && this.snapshot.viewGeneration === viewGeneration;
  /**
   * DM peer → public profile navigation permit: current actor/session + focused ready direct
   * conversation whose peer+id match captured context + captured messages view + captured
   * foreground lifecycle. Blur/refocus/background retire the captured callback; do not mint a
   * fresh permit at press. Pending and accepted request states both qualify; game/invitation skip.
   */
  mayOpenDmPeerProfile = (
    context: Readonly<{ peerId: string; conversationId: string }>,
    actor: Actor,
    viewGeneration: number,
    foregroundGeneration: number,
  ) => {
    if (!sameActor(actor, this.snapshot.actor) || !this.foreground) return false;
    if (this.foregroundGeneration !== foregroundGeneration || this.snapshot.viewGeneration !== viewGeneration) return false;
    const resource = { kind: 'direct' as const, id: context.conversationId };
    if (this.focused !== resourceKey(resource)) return false;
    const detail = this.snapshot.detail;
    if (!detail || detail.status !== 'ready' || !detail.header || detail.resource.kind !== 'direct') return false;
    if (detail.resource.id !== context.conversationId) return false;
    if (!('peer' in detail.header) || !('requestState' in detail.header)) return false;
    if (detail.header.id !== context.conversationId) return false;
    return detail.header.peer.publicPlayerId === context.peerId;
  };
  /**
   * DM invitation chooser open permit (ready readable DM): current actor/session + focused ready
   * direct whose peer+id match captured context + captured messages view + captured foreground
   * lifecycle. Any loaded requestState qualifies (pending|accepted|declined|expired|closed) —
   * same as accepted-web InviteGameButton; requestState is not an invitation allowlist. Blur/
   * refocus/background/actor/thread change retire the captured callback; do not mint a fresh
   * permit at press. Ordinary send stays accepted-only elsewhere; opening the chooser never
   * accepts the DM. Live safety / message pending / invitationAuthoring busy are checked at
   * press by the surface, not here.
   */
  mayOpenDmInvitationChooser = (
    context: Readonly<{ peerId: string; conversationId: string }>,
    actor: Actor,
    viewGeneration: number,
    foregroundGeneration: number,
  ) => {
    if (!sameActor(actor, this.snapshot.actor) || !this.foreground) return false;
    if (this.foregroundGeneration !== foregroundGeneration || this.snapshot.viewGeneration !== viewGeneration) return false;
    const resource = { kind: 'direct' as const, id: context.conversationId };
    if (this.focused !== resourceKey(resource)) return false;
    const detail = this.snapshot.detail;
    if (!detail || detail.status !== 'ready' || !detail.header || detail.resource.kind !== 'direct') return false;
    if (detail.resource.id !== context.conversationId) return false;
    if (!('peer' in detail.header) || !('requestState' in detail.header)) return false;
    if (detail.header.id !== context.conversationId) return false;
    return detail.header.peer.publicPlayerId === context.peerId;
  };
  /**
   * Game/member safety final wire permit (post token await): current actor/session + focused
   * game+server conversation + selected other member + ready active source whose full read
   * (incl. members) matches the captured foreground epoch + captured messages view.
   * Cached ready detail after background→return is not enough. Direct/profile safety skip this port.
   */
  mayDispatchGameSafety = (
    context: Readonly<{ peerId: string; conversationId: string; gameId: string }>,
    actor: Actor,
    viewGeneration: number,
    foregroundGeneration: number,
  ) => {
    if (!sameActor(actor, this.snapshot.actor) || !this.foreground) return false;
    if (this.foregroundGeneration !== foregroundGeneration || this.snapshot.viewGeneration !== viewGeneration) return false;
    if (this.gameSafetySourceLifecycle !== foregroundGeneration) return false;
    const resource = { kind: 'game' as const, id: context.gameId };
    if (this.focused !== resourceKey(resource)) return false;
    const detail = this.snapshot.detail;
    if (!detail || detail.status !== 'ready' || !detail.header || detail.resource.kind !== 'game') return false;
    if (!('lifecycleState' in detail.header) || detail.header.lifecycleState !== 'active') return false;
    if (detail.header.gameId !== context.gameId || detail.header.id !== context.conversationId) return false;
    if (!detail.ownId || detail.ownId === context.peerId) return false;
    return detail.members.some(m => m.publicPlayerId === context.peerId);
  };
  private safetyHeld(resource: MessageResource, action: MessageAction) {
    return resource.kind === 'direct' && action !== 'read' && this.safetyPeers.has(this.directPeers.get(resource.id) ?? '');
  }
  /** A peer fence affects writes only. Accepted direct history and unrelated command owners remain intact. */
  setPeerSafety = (peer: string, blocked: boolean, conversationId?: string) => {
    if (conversationId) this.directPeers.set(conversationId, peer);
    if (blocked) this.safetyPeers.add(peer); else this.safetyPeers.delete(peer);
    const pending = { ...this.snapshot.pending };
    for (const [key, value] of Object.entries(pending)) if (this.safetyHeld(value.packet.resource, value.packet.action)) {
      this.safetyAttempts.set(value.packet, this.safetyPermit(value.packet) + 1);
      pending[key] = { ...value, state: 'unknown' };
    }
    const affected = this.snapshot.detail?.resource.kind === 'direct' && this.directPeers.get(this.snapshot.detail.resource.id) === peer;
    const held = Object.values(pending).some(p => this.safetyHeld(p.packet.resource, p.packet.action));
    this.show({ pending, ...(affected ? { viewGeneration: this.snapshot.viewGeneration + 1 } : {}),
      ...(held ? { notice: 'Блокировка приостановила исходный запрос к этому игроку. Результат остаётся неизвестным; пакет сохранён.' } : {}) });
    this.rereadPeerSafety(peer, conversationId);
  };
  /** Read-only authority refresh after a historical receipt; never changes peer fences. */
  rereadPeerSafety = (peer: string, conversationId?: string) => {
    if (!this.snapshot.actor) return;
    if (conversationId) this.directPeers.set(conversationId, peer);
    const resource = this.focusResource;
    const affected = resource?.kind === 'direct' && this.directPeers.get(resource.id) === peer;
    if (affected) ++this.detailRevision;
    ++this.listRevision; ++this.countsRevision;
    // Coalesce behind existing reads; their pre-event responses are fenced by the
    // revisions above. Each lane then gets exactly one fresh GET-only followup,
    // including when an unrelated original mutation remains UNKNOWN.
    this.clearSafetyReads();
    const read: SafetyRead = { generation: this.safetyReadGeneration, revision: this.revision, focus: this.focusLease,
      view: this.snapshot.viewGeneration, peer, blocked: this.safetyPeers.has(peer), filter: this.snapshot.filter,
      ...(affected && resource ? { resource } : {}) };
    for (const lane of ['inbox', 'counts', ...(read.resource ? ['detail'] as const : [])] as const) this.safetyReads.set(lane, read);
    for (const lane of ['inbox', 'counts', 'detail'] as const) this.runSafetyRead(lane);
  };
  draft(resource: MessageResource, text: string, expectedView = this.snapshot.viewGeneration, expectedActor = this.snapshot.actor) {
    const key = resourceKey(resource); if (expectedView !== this.snapshot.viewGeneration || !sameActor(expectedActor, this.snapshot.actor) || this.safetyHeld(resource, 'send') || this.snapshot.pending[key]) return;
    this.show({ drafts: { ...this.snapshot.drafts, [key]: text } });
  }
  act = async (resource: MessageResource, action: MessageAction, throughSeq?: string, expectedView = this.snapshot.viewGeneration, expectedActor = this.snapshot.actor) => {
    const actor = this.snapshot.actor, detail = this.snapshot.detail, key = resourceKey(resource);
    if (expectedView !== this.snapshot.viewGeneration || !sameActor(expectedActor, actor) || this.safetyHeld(resource, action) || !actor || !this.foreground || this.focused !== key || !detail || detail.status !== 'ready' || !detail.header || this.snapshot.pending[key]) return;
    const h = detail.header; let body: MessageBody, clientMessageId: string | undefined;
    if (action === 'send') {
      const text = (this.snapshot.drafts[key] ?? '').trim();
      if (!text || resource.kind === 'invitation' || ('requestState' in h ? h.requestState !== 'accepted' : !('lifecycleState' in h) || h.lifecycleState !== 'active')) return;
      clientMessageId = this.random(); body = { kind: 'text', text, clientMessageId };
    } else if (action === 'read') { if (!throughSeq || resource.kind === 'invitation') return; body = { throughSeq: seq(throughSeq) }; }
    else if (action === 'revoke') {
      // Explicit selected revoke only — current managed projection, never invitee accept/decline path.
      if (resource.kind !== 'invitation' || !('status' in h) || h.status !== 'pending' || h.inviteePublicPlayerId === detail.ownId || !detail.managerEligible) return;
      const revision = this.revision, request = this.detailRevision;
      const still = await this.resolveManagerEligible(detail.ownId ?? '', h, revision, request);
      // Post-managed-GET selected-route fence: blur/focus/account cancel cleanly — not a rights-loss notice.
      if (revision !== this.revision || expectedView !== this.snapshot.viewGeneration || !sameActor(expectedActor, this.snapshot.actor)
        || this.focused !== key || !this.foreground || this.snapshot.pending[key]) return;
      const current = this.snapshot.detail;
      if (!current || current.status !== 'ready' || current.header !== h) return;
      if (!still) {
        this.show({ detail: { ...current, managerEligible: false }, notice: 'Права изменились. Обновите приглашение.' });
        return;
      }
      body = { expectedVersion: h.version };
    } else {
      if (resource.kind === 'game') return;
      if ('requestState' in h && (h.requestState !== 'pending' || h.role !== 'recipient')) return;
      if ('status' in h && (h.status !== 'pending' || h.inviteePublicPlayerId !== detail.ownId)) return;
      if (resource.kind === 'invitation' && action === 'accept') {
        if (!('acceptanceContext' in h) || !h.acceptanceContext) return;
        body = { expectedVersion: h.version, expectedGameVersion: h.acceptanceContext.gameVersion };
      } else body = { expectedVersion: h.version };
    }
    const live = this.snapshot.detail;
    if (!live || live.status !== 'ready' || !live.header || this.snapshot.pending[key]) return;
    const packet: MessagePacket = Object.freeze({ actor: Object.freeze({ ...actor }), resource: Object.freeze({ ...resource }), action, method: 'POST', path: mutationPath(resource,action),
      body: Object.freeze(body), key: this.random(), ...(clientMessageId ? { clientMessageId } : {}) });
    ++this.listRevision; ++this.detailRevision; ++this.countsRevision;
    this.show({ pending: { ...this.snapshot.pending, [key]: { packet, state: 'sending' } }, notice: null, countsLoading: false, loadingMore: false,
      detail: { ...live, loadingMore: false } });
    await this.dispatch(packet, 'initial');
  };
  /** Current GameManager projection only — fail-closed on missing/error/exhausted pages without a match. */
  private async resolveManagerEligible(ownId: string, invitation: GameInvitation, revision: number, request: number, safety?: SafetyRead): Promise<boolean> {
    if (!ownId || invitation.status !== 'pending' || invitation.inviteePublicPlayerId === ownId) return false;
    let cursor: string | undefined;
    const seen = new Set<string>();
    try {
      do {
        const page = await this.port.managed(cursor);
        if (!this.valid(revision, safety) || request !== this.detailRevision) return false;
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          if (item.id === invitation.gameId) return true;
        }
        const next = page.nextCursor;
        if (!next || seen.has(`cursor:${next}`)) return false;
        seen.add(`cursor:${next}`);
        cursor = next;
      } while (cursor);
      return false;
    } catch {
      return false;
    }
  }
  /** Called only from RN viewability; opening a thread/header lastSeq never marks history read. */
  visible = (resource: MessageResource, ids: string[], nearBottom: boolean) => {
    const detail = this.snapshot.detail;
    if (this.blocked() || !detail || detail.status !== 'ready' || !detail.ownId || !this.foreground || !nearBottom || this.focused !== resourceKey(resource) || !detail.header || !('readThroughSeq' in detail.header)) return;
    const incoming = detail.messages.filter(m => ids.includes(m.id) && m.authorPublicPlayerId !== null && m.authorPublicPlayerId !== detail.ownId);
    const last = mergeMessages([],incoming).at(-1);
    if (last && BigInt(last.seq) > BigInt(detail.header.readThroughSeq)) void this.act(resource,'read',last.seq);
  };
  retry = async (resource: MessageResource, expectedView = this.snapshot.viewGeneration, expectedActor = this.snapshot.actor) => {
    const pending = this.snapshot.pending[resourceKey(resource)];
    if (expectedView !== this.snapshot.viewGeneration || !sameActor(expectedActor,this.snapshot.actor) || !pending || this.safetyHeld(resource, pending.packet.action) || pending.state !== 'unknown' || !this.foreground || !sameActor(pending.packet.actor,this.snapshot.actor)) return;
    this.show({ pending: { ...this.snapshot.pending, [resourceKey(resource)]: { ...pending, state: 'sending' } } });
    await this.dispatch(pending.packet, 'reconcile');
  };
  /**
   * @param intent `initial` — proven zero-dispatch (token/blur/focus fence) clears sending, never UNKNOWN.
   *   `reconcile` — keep exact UNKNOWN packet/key for explicit retry; never auto after reauth/refresh.
   */
  private async dispatch(packet: MessagePacket, intent: 'initial' | 'reconcile' = 'initial') {
    const revision = this.revision, key = resourceKey(packet.resource), permit = this.safetyPermit(packet) + 1;
    this.safetyAttempts.set(packet, permit);
    try {
      const result = await this.port.send(packet);
      if (revision !== this.revision || !sameActor(packet.actor,this.snapshot.actor) || !this.mayDispatchSafety(packet, permit)) return;
      const pending = { ...this.snapshot.pending }; delete pending[key];
      const drafts = { ...this.snapshot.drafts }; if (packet.action === 'send') delete drafts[key];
      let detail = this.snapshot.detail;
      if (packet.action === 'read' && detail && resourceKey(detail.resource) === key && detail.header && 'readThroughSeq' in detail.header && 'throughSeq' in packet.body) {
        detail = { ...detail, header: { ...detail.header, readThroughSeq: packet.body.throughSeq } };
      }
      if (packet.resource.kind === 'invitation' && detail && resourceKey(detail.resource) === key) {
        // Server mutation result only; accepted game link appears only after authoritative accept.
        try { detail = { ...detail, header: parseInvitation(packet.action === 'accept' ? (result as { invitation: unknown }).invitation : result) }; } catch { detail = null; }
      }
      this.show({ pending, drafts, detail, notice: null });
      if (packet.action !== 'read' && this.focused === key && packet.resource.kind !== 'invitation') void this.catchUp(packet.resource);
      void this.loadCounts();
      if (packet.resource.kind === 'invitation' && (packet.action === 'accept' || packet.action === 'decline' || packet.action === 'revoke')) this.invitationSettled?.();
    } catch (error) {
      if (revision !== this.revision || !sameActor(packet.actor,this.snapshot.actor) || !this.mayDispatchSafety(packet, permit) || this.failed(error)) return;
      // Proven zero-dispatch for selected revoke — never invent UNKNOWN from a canceled wire.
      if (error instanceof MessagesError && error.kind === 'stale' && packet.action === 'revoke') {
        if (intent === 'initial') {
          const pending = { ...this.snapshot.pending }; delete pending[key];
          this.show({ pending, notice: null });
        } else {
          this.show({ pending: { ...this.snapshot.pending, [key]: { packet, state: 'unknown' } },
            notice: 'Результат неизвестен. Проверьте тем же запросом.' });
        }
        return;
      }
      if (error instanceof MessagesError && error.kind === 'business' && !['IDEMPOTENCY_KEY_REUSED','KEY_REUSED','CLIENT_MESSAGE_ID_REUSED','CLIENT_MESSAGE_ID_UNAVAILABLE'].includes(error.code)) {
        const pending = { ...this.snapshot.pending }; delete pending[key];
        this.show({ pending, notice: error.status === 429 ? 'Слишком часто. Черновик сохранён.' : 'Действие отклонено. Черновик сохранён; обновите условия.' });
      } else this.show({ pending: { ...this.snapshot.pending, [key]: { packet, state: 'unknown' } }, notice: 'Результат неизвестен. Проверьте тем же запросом.' });
    }
  }
}
