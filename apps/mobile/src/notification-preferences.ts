import { sameActor, type Actor } from './participation.ts';
import { ProfileError } from './profile.ts';

export const NOTIFICATION_STORE_KEY = 'gobadminton.native.notification-preferences.v1';
export const NOTIFICATION_GROUPS = [
  ['invites', 'Приглашения на игру'], ['applicationDecisions', 'Решения по заявкам'],
  ['newApplications', 'Новые заявки'], ['gameChanges', 'Отмена игры'], ['outcomeReminders', 'Напоминания об итоге'],
] as const;
export type NotificationGroup = typeof NOTIFICATION_GROUPS[number][0];
export type NotificationEvents = Record<NotificationGroup, boolean>;
export type NotificationReceipt = { preferenceEnabled: boolean; preferenceVersion: number; eventPreferences: NotificationEvents };
export type NotificationPreferences = NotificationReceipt & { featureAvailable: boolean };
export type NotificationBody = { enabled: boolean; expectedVersion: number; eventPreferences: NotificationEvents };
export type NotificationPacket = Readonly<{ actorId: string; sessionId: string; key: string; body: Readonly<NotificationBody> }>;
type Store = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
type Port = {
  read(actor: Actor): Promise<NotificationPreferences>;
  send(packet: NotificationPacket, actor: Actor, permit: () => boolean): Promise<NotificationReceipt>;
};
type Snapshot = { actor: Actor | null; status: 'idle'|'loading'|'ready'|'error'|'sending'|'unknown'|'stale';
  value: NotificationPreferences | null; draft: { enabled: boolean; events: NotificationEvents } | null;
  command: NotificationPacket | null; notice: string | null };
function row(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProfileError('invalid');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: readonly string[]) {
  if (Object.keys(value).length !== expected.length || Object.keys(value).some(k => !expected.includes(k))) throw new ProfileError('invalid');
}
export function parseNotificationEvents(value: unknown): NotificationEvents {
  const r = row(value); keys(r, NOTIFICATION_GROUPS.map(([key]) => key));
  if (NOTIFICATION_GROUPS.some(([key]) => typeof r[key] !== 'boolean')) throw new ProfileError('invalid');
  return Object.fromEntries(NOTIFICATION_GROUPS.map(([key]) => [key, r[key]])) as NotificationEvents;
}
export function parseNotificationReceipt(value: unknown): NotificationReceipt {
  const r = row(value); keys(r, ['preferenceEnabled', 'preferenceVersion', 'eventPreferences']);
  if (typeof r.preferenceEnabled !== 'boolean' || !Number.isSafeInteger(r.preferenceVersion) || Number(r.preferenceVersion) < 0) throw new ProfileError('invalid');
  return { preferenceEnabled: r.preferenceEnabled, preferenceVersion: Number(r.preferenceVersion), eventPreferences: parseNotificationEvents(r.eventPreferences) };
}
export function parseNotificationPreferences(value: unknown): NotificationPreferences {
  const r = row(value); keys(r, ['featureAvailable', 'preferenceEnabled', 'preferenceVersion', 'eventPreferences']);
  if (typeof r.featureAvailable !== 'boolean') throw new ProfileError('invalid');
  const { featureAvailable, ...receipt } = r;
  return { featureAvailable, ...parseNotificationReceipt(receipt) };
}
export function notificationWire(value: NotificationBody): NotificationBody {
  const r = row(value); keys(r, ['enabled', 'expectedVersion', 'eventPreferences']);
  if (typeof r.enabled !== 'boolean' || !Number.isSafeInteger(r.expectedVersion) || Number(r.expectedVersion) < 0) throw new ProfileError('invalid');
  return { enabled: r.enabled, expectedVersion: Number(r.expectedVersion), eventPreferences: parseNotificationEvents(r.eventPreferences) };
}
function parsePacket(value: unknown): NotificationPacket {
  const r = row(value); keys(r, ['actorId', 'sessionId', 'key', 'body']);
  if (['actorId','sessionId','key'].some(k => typeof r[k] !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(String(r[k])))) throw new ProfileError('invalid');
  const body = notificationWire(r.body as NotificationBody);
  return Object.freeze({ actorId: String(r.actorId), sessionId: String(r.sessionId), key: String(r.key),
    body: Object.freeze({ ...body, eventPreferences: Object.freeze(body.eventPreferences) }) });
}
const initial = (): Snapshot => ({ actor: null, status: 'idle', value: null, draft: null, command: null, notice: null });
const UNKNOWN = 'Результат сохранения не подтверждён. Автоматического повтора нет.';
/** Root-lifetime private owner. SecureStore contains only exact preference packet and original owner, no tokens/PII. */
export class NotificationPreferencesCoordinator {
  private state = initial();
  private listeners = new Set<() => void>();
  private epoch = 0;
  private view = 0;
  private mounted = false;
  private storageReady = false;
  private io: Promise<void> = Promise.resolve();
  private boot: Promise<void> = Promise.resolve();
  private readSerial = 0;
  private loadedView = -1;
  private readonly port: Port;
  private readonly store: Store;
  private readonly random: () => string;
  constructor(port: Port, store: Store, random: () => string) { this.port = port; this.store = store; this.random = random; }
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private show(patch: Partial<Snapshot>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); }
  private current(actor: Actor, epoch: number) { return epoch === this.epoch && sameActor(actor, this.state.actor); }
  private owns(packet: NotificationPacket, actor: Actor) { return packet.actorId === actor.actorId && packet.sessionId === actor.sessionId; }
  private write(value: string) {
    const work = this.io.catch(() => undefined).then(() => this.store.setItem(NOTIFICATION_STORE_KEY, value));
    this.io = work.catch(() => undefined); return work;
  }
  setActor(actor: Actor | null) {
    if (sameActor(actor, this.state.actor) || (!actor && !this.state.actor)) return;
    const epoch = ++this.epoch; this.readSerial++; this.loadedView = -1; this.storageReady = false;
    this.show({ ...initial(), actor: actor ? Object.freeze({ ...actor }) : null });
    this.boot = this.restore(actor, epoch);
  }
  forget = () => { this.setActor(null); };
  private async restore(actor: Actor | null, epoch: number) {
    try {
      await this.io;
      if (epoch !== this.epoch) return;
      const raw = await this.store.getItem(NOTIFICATION_STORE_KEY);
      if (epoch !== this.epoch) return;
      let packet: NotificationPacket | null = null;
      if (raw) { try { if (raw.length > 2048) throw new ProfileError('invalid'); packet = parsePacket(JSON.parse(raw)); } catch { /* Invalid/foreign packet must be durably removed before a new command. */ } }
      if (raw && (!packet || !actor || !this.owns(packet, actor))) { await this.write(''); if (epoch !== this.epoch) return; packet = null; }
      this.storageReady = true;
      if (packet && actor) this.show({ command: packet, status: 'unknown', notice: UNKNOWN });
    } catch { if (epoch === this.epoch) this.show({ status: 'error', notice: 'Не удалось проверить сохранённую операцию. Повторите загрузку после восстановления хранилища.' }); }
  }
  mount = () => {
    this.mounted = true; const view = ++this.view;
    return () => { if (view === this.view) { this.mounted = false; this.view++; this.readSerial++;
      if (this.state.command) this.show({ status: 'unknown', notice: UNKNOWN }); } };
  };
  hasPending = () => !!this.state.command;
  load = async () => {
    const actor = this.state.actor, epoch = this.epoch, view = this.view, read = ++this.readSerial;
    if (!actor || !this.mounted) return;
    if (!this.storageReady) { this.boot = this.boot.then(() => this.storageReady ? undefined : this.restore(actor, epoch)); }
    await this.boot;
    const live = () => this.current(actor, epoch) && this.mounted && this.view === view && read === this.readSerial;
    if (!live() || !this.storageReady || this.state.status === 'sending') return;
    if (!this.state.command) this.show({ status: 'loading', notice: null });
    try {
      const value = parseNotificationPreferences(await this.port.read(actor));
      if (!live()) return;
      this.loadedView = view;
      this.show({ value, ...(this.state.command ? {} : { status: 'ready' as const, draft: { enabled: value.preferenceEnabled, events: { ...value.eventPreferences } }, notice: null }) });
    } catch { if (live() && !this.state.command) this.show({ status: 'error', notice: 'Не удалось загрузить настройки уведомлений.' }); }
  };
  update = (enabled: boolean, events?: NotificationEvents) => {
    if (!this.mounted || this.state.status !== 'ready' || this.state.command || !this.state.value?.featureAvailable || !this.state.draft) return;
    this.show({ draft: { enabled, events: events ? parseNotificationEvents(events) : this.state.draft.events }, notice: null });
  };
  save = async () => {
    const { actor, value, draft, command, status } = this.state;
    if (!actor || !value?.featureAvailable || !draft || command || status !== 'ready' || !this.mounted || !this.storageReady) return;
    const packet = parsePacket({ actorId: actor.actorId, sessionId: actor.sessionId, key: this.random(),
      body: { enabled: draft.enabled, expectedVersion: value.preferenceVersion, eventPreferences: draft.events } });
    this.show({ command: packet, status: 'sending', notice: null });
    await this.dispatch(packet, actor, this.epoch, this.view, true);
  };
  retry = async () => {
    const { actor, command, status } = this.state;
    if (!actor || !command || status !== 'unknown' || !this.mounted || !this.owns(command, actor)) return;
    this.readSerial++; // Retire a GET begun while UNKNOWN before explicit receipt replay.
    this.show({ status: 'sending', notice: null });
    await this.dispatch(command, actor, this.epoch, this.view, true);
  };
  /** Explicitly retire an uncertain intent, without claiming success, then read current version before a new choice. */
  discardAndReload = async () => {
    const actor = this.state.actor, packet = this.state.command, epoch = this.epoch, view = this.view;
    if (!actor || !packet || this.state.status !== 'unknown' || !this.mounted) return;
    this.show({ status: 'sending' });
    try {
      await this.write('');
      if (!this.current(actor, epoch) || this.state.command !== packet) return;
      this.show({ command: null, value: null, draft: null, status: 'idle', notice: 'Прежний результат не подтверждён. Загружаем текущее состояние без повтора.' });
      if (this.mounted && this.view === view) await this.load();
    } catch { if (this.current(actor, epoch) && this.state.command === packet) this.show({ status: 'unknown', notice: UNKNOWN }); }
  };
  private async dispatch(packet: NotificationPacket, actor: Actor, epoch: number, view: number, persist: boolean) {
    const owner = () => this.current(actor, epoch) && this.state.command === packet;
    const permit = () => owner() && this.mounted && this.view === view && this.state.status === 'sending';
    let sent = false;
    try {
      if (persist) await this.write(JSON.stringify(packet));
      if (!permit()) { if (owner()) this.show({ status: 'unknown', notice: UNKNOWN }); return; }
      sent = true;
      const receipt = parseNotificationReceipt(await this.port.send(packet, actor, permit));
      if (!permit()) { if (owner()) this.show({ status: 'unknown', notice: UNKNOWN }); return; }
      if (receipt.preferenceVersion < packet.body.expectedVersion || receipt.preferenceEnabled !== packet.body.enabled || NOTIFICATION_GROUPS.some(([key]) => receipt.eventPreferences[key] !== packet.body.eventPreferences[key])) throw new ProfileError('invalid');
      await this.write('');
      if (!permit()) {
        if (owner()) {
          // Cleanup is durable, but only the current view may supply its visible read state.
          const currentValue = this.mounted && this.loadedView === this.view ? this.state.value : null;
          this.show({ command: null, status: currentValue ? 'ready' : 'idle', value: currentValue,
            draft: currentValue ? { enabled: currentValue.preferenceEnabled, events: { ...currentValue.eventPreferences } } : null, notice: null });
          if (this.mounted && !currentValue) await this.load();
        }
        return;
      }
      this.show({ command: null, status: 'ready', value: { featureAvailable: true, ...receipt },
        draft: { enabled: receipt.preferenceEnabled, events: { ...receipt.eventPreferences } }, notice: 'Настройки уведомлений аккаунта сохранены.' });
    } catch (error) {
      if (!owner()) return;
      // Uncertain packet is never settled by a generic business refusal/refetch. Explicit same-key retry or durable retirement only.
      this.show({ status: 'unknown', notice: sent && error instanceof ProfileError && error.status === 409
        ? 'Настройки изменились или прежний запрос не подтверждён. Загрузите актуальные данные без повтора либо повторите исходный запрос.' : UNKNOWN });
    }
  }
}
