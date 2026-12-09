import AsyncStorage from '@react-native-async-storage/async-storage';
import { publicApi } from '../public-api.ts';
import { readNativeConfig } from '../remote-config.ts';
import { NativeSafety } from './safety.tsx';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentRef, PropsWithChildren, ReactNode } from 'react';
import { AccessibilityInfo, AppState, findNodeHandle, FlatList, Image, Platform, Pressable, RefreshControl, TextInput, View } from 'react-native';
import type { FlatListProps } from 'react-native';
import { useFocusEffect, usePathname, useRouter } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { nativeAuth } from '../auth-runtime.ts';
import {
  InvitationGameNavController,
  invitationGamePath,
} from '../invitation-game-navigation.ts';
import type { MessagesCoordinator } from '../messages-coordinator.ts';
import { resourceKey } from '../messages-coordinator.ts';
import { inboxDestination } from '../messages.ts';
import type { DirectMessage, GameChatMember, GameInvitation, InboxFilter, MessagePeer, MessageResource } from '../messages.ts';
import { isInviteClockExpired } from '../my-games.ts';
import { playerMediaUrl } from '../media.ts';
import { gamePath } from '../native-auth-protocol.ts';
import type { Actor } from '../participation.ts';
import { formatLabel, levelLabel } from '../presentation.ts';
import { colors } from '../theme.ts';
import { useDelayedLoading } from '../hooks.ts';
import { TransitionSkeleton } from './transition-loading.tsx';
import { DiscoveryIcon } from './discovery-icon.tsx';
import { InvitationChooser } from './invitation-chooser.tsx';
import { profileFromConversationPath } from '../profile-return.ts';
import { DiscoveryChip, DiscoverySheet, Header, Label, Page, PrimaryButton, ScreenFrame, TextButton, styles } from './ui.tsx';

/** Messages + inline MyGames: focus/foreground-fenced Open game; hide while loading/error. */
export function useInvitationOpenGame(args: {
  invitationId: string;
  gameId: string;
  invitationVersion: number;
  actor: Actor | null;
}): { onOpenGame: (() => void) | undefined; renewGameRead: () => void } {
  const auth = useAuth();
  const router = useRouter();
  const controller = useRef(new InvitationGameNavController()).current;
  const phase = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const participation = auth.participation;
  const actorId = args.actor?.actorId;
  const sessionId = args.actor?.sessionId;
  const generation = args.actor?.generation;
  const renewGameRead = useCallback(() => { controller.renewFocusedRead(); }, [controller]);

  useFocusEffect(useCallback(() => {
    if (!args.actor || auth.status !== 'authenticated') return;
    return controller.focus(
      { invitationId: args.invitationId, gameId: args.gameId, actor: args.actor },
      participation,
    );
  }, [
    controller,
    participation,
    args.invitationId,
    args.gameId,
    args.invitationVersion,
    actorId,
    sessionId,
    generation,
    args.actor,
    auth.status,
  ]));

  useEffect(() => {
    controller.setForeground(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', state => {
      controller.setForeground(state === 'active');
    });
    return () => { sub.remove(); };
  }, [controller]);

  const live = {
    invitationId: args.invitationId,
    gameId: args.gameId,
    actor: args.actor,
  };
  const target = controller.openGameId(live);
  if (!target || phase.status !== 'ready') return { onOpenGame: undefined, renewGameRead };
  // Press permit binds the generation that rendered this callback — not a later focus/foreground gen.
  const renderedViewGeneration = phase.bind.viewGeneration;
  const renderedActor = args.actor;
  const renderedInvitationId = args.invitationId;
  const renderedGameId = args.gameId;
  return {
    renewGameRead,
    onOpenGame: () => {
      if (!controller.mayOpen(target, {
        invitationId: renderedInvitationId,
        gameId: renderedGameId,
        actor: renderedActor,
        viewGeneration: renderedViewGeneration,
      })) return;
      router.push(invitationGamePath(target) as '/games');
    },
  };
}

/** Web-parity inbox date: day + short month in ru-RU (#604). */
export function formatInboxActivityDate(iso: string): string {
  return new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}
/** Client-side filter over already-loaded inbox rows; no extra API calls (#604). */
export function filterLoadedInbox<T extends { unreadCount: number; attention: boolean }>(items: readonly T[], filter: InboxFilter): T[] {
  if (filter === 'all') return [...items];
  if (filter === 'unread') return items.filter(item => item.unreadCount > 0);
  return items.filter(item => item.attention);
}
const inboxFilterLabels = { all: 'Все', unread: 'Непрочитанные', attention: 'Требуют ответа' } as const;

const Owner = createContext<{ owner: MessagesCoordinator; readConfig: () => () => void } | null>(null);
/** Stable sibling of participation, owned above the Stack; no route owns credentials or packets. */
export function MessagesOwner({ children }: PropsWithChildren) {
  const auth = useAuth(), owner = auth.messages;
  const configRequested = useRef(false);
  const cancelConfig = useRef<(() => void) | null>(null);
  const readConfig = useCallback(() => {
    if (configRequested.current) return () => {};
    configRequested.current = true;
    let active = true;
    const controller = new AbortController();
    const retire = () => { active = false; controller.abort(); };
    cancelConfig.current = retire;
    void readNativeConfig({ store: AsyncStorage, meta: () => publicApi.meta(controller.signal), now: Date.now,
      current: () => active, apply: owner.setInboxCountsPollMs });
    return retire;
  }, [owner]);
  useEffect(() => {
    const release = owner.mount();
    owner.setForeground(AppState.currentState === 'active');
    const listener = AppState.addEventListener('change', state => { owner.setForeground(state === 'active'); if (state === 'active') void owner.loadCounts(); });
    return () => { cancelConfig.current?.(); listener.remove(); release(); owner.setForeground(false); };
  }, [owner]);
  useEffect(() => { if (auth.status === 'authenticated') void owner.loadCounts(); }, [auth.status, owner]);
  return <Owner.Provider value={{ owner, readConfig }}>{children}</Owner.Provider>;
}
export function useMessages() {
  const context = useContext(Owner); if (!context) throw new Error('MessagesOwner missing');
  const { owner, readConfig } = context;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  return { owner, state, readConfig };
}
function MessageAvatar({ peer }: { peer: MessagePeer }) {
  const [failed, setFailed] = useState<string[]>([]);
  const uri = [peer.avatar?.uploadedUrl, peer.avatar?.providerUrl].map(v => playerMediaUrl(v, 'avatar')).find(v => v && !failed.includes(v));
  return <View accessible={false} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#FFF0B8', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
    {uri ? <Image source={{ uri }} style={{ width: 44, height: 44 }} onError={() => setFailed(v => [...v, uri])} /> : <Label>{peer.displayName.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('')}</Label>}
  </View>;
}
function MessageHeader({ name, subtitle, peer, openGamePath, onOpenProfile }: {
  name: string;
  subtitle?: string;
  peer?: MessagePeer;
  /** Canonical `/games/<id>` only — set by caller after matching loaded game-chat header to route resource. */
  openGamePath?: string;
  /** Render-captured DM peer → public profile press; omitted for game/invitation headers. */
  onOpenProfile?: () => void;
}) {
  const router = useRouter();
  const renderedOpenGamePath = openGamePath;
  const identity = <>
    {peer && <MessageAvatar key={`${peer.publicPlayerId}:${peer.avatar?.uploadedUrl}`} peer={peer} />}
    <View style={{ flex: 1, minWidth: 100 }}>
      <Label accessibilityRole={onOpenProfile ? undefined : 'header'} style={{ fontWeight: '700' }}>{name}</Label>
      {subtitle && <Label style={{ color: colors.secondary }}>{subtitle}</Label>}
    </View>
  </>;
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Назад" onPress={() => router.navigate('/messages')}
      style={({ pressed }) => [{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, pressed && { backgroundColor: colors.paper }]}>
      <Label accessible={false} style={{ fontSize: 22, lineHeight: 28 }}>←</Label>
    </Pressable>
    {onOpenProfile && peer
      ? <Pressable accessibilityRole="button" accessibilityLabel={`Профиль игрока: ${name}`} onPress={onOpenProfile}
        style={({ pressed }) => [{ flex: 1, minWidth: 100, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }, pressed && { backgroundColor: colors.paper }]}>
        {identity}
      </Pressable>
      : identity}
    {renderedOpenGamePath ? <TextButton title="Открыть игру" onPress={() => { router.push(renderedOpenGamePath as '/games'); }} /> : null}
  </View>;
}
function PrivateEntry() {
  const auth = useAuth(), path = usePathname();
  return <View style={styles.card}><Label>{auth.status === 'hydrating' ? 'Проверяем сеанс…' : 'Войдите, чтобы открыть сообщения'}</Label>
    {auth.status !== 'hydrating' && <PrimaryButton title="Войти" onPress={() => { void auth.signIn(path); }} />}</View>;
}
export function NativeMessagesInbox() {
  const { state, owner, readConfig } = useMessages(), auth = useAuth(), router = useRouter();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const filterTrigger = useRef<ComponentRef<typeof Pressable>>(null);
  const currentActor = auth.status === 'authenticated' && !!auth.me && state.actor?.actorId === auth.me.id && state.actor?.sessionId === auth.me.session.id;
  useFocusEffect(useCallback(() => {
    if (!currentActor) return;
    const release = owner.leaseFocus('inbox'), retireConfig = readConfig();
    return () => { retireConfig(); release(); };
  }, [owner, currentActor, auth.me?.id, auth.me?.session.id, readConfig]));
  const items = filterLoadedInbox(currentActor ? state.inbox?.items ?? [] : [], filter);
  const busyNotice = useDelayedLoading(currentActor && state.inboxStatus === 'loading');
  return <ScreenFrame header={<Header />}>
    <View style={{ paddingHorizontal: 16, paddingTop: 16, gap: 8 }}>
      <Label style={{ fontSize: 12, lineHeight: 16, color: colors.secondary, letterSpacing: 0.6, textTransform: 'uppercase' }}>Личные и игровые</Label>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Label accessibilityRole="header" style={[styles.title, { flex: 1 }]}>Сообщения</Label>
        <Pressable ref={filterTrigger} accessibilityRole="button" accessibilityLabel="Фильтр сообщений"
          accessibilityState={{ expanded: filterOpen }} onPress={() => setFilterOpen(true)}
          style={({ pressed }) => [{ minHeight: 44, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 4,
            borderWidth: 1, borderColor: colors.line, borderRadius: 12 }, pressed && { backgroundColor: colors.paper }]}>
          <Label>{inboxFilterLabels[filter]}</Label>
          <DiscoveryIcon name="chevron" />
        </Pressable>
      </View>
    </View>
    <DiscoverySheet visible={filterOpen} title="Фильтр сообщений" onClose={() => setFilterOpen(false)} returnFocusRef={filterTrigger}>
      {(['all', 'unread', 'attention'] as const).map(value =>
        <DiscoveryChip key={value} title={inboxFilterLabels[value]} selected={filter === value}
          onPress={() => { setFilter(value); setFilterOpen(false); }} />)}
    </DiscoverySheet>
    {auth.status !== 'authenticated' ? <View style={{ padding: 16 }}><PrivateEntry /></View> : !currentActor ? <TransitionSkeleton /> : <>
      <View style={{minHeight: 18, paddingHorizontal: 16}}>{busyNotice && <Label accessibilityLiveRegion="polite">{state.inbox ? 'Обновляем сообщения…' : 'Загружаем сообщения…'}</Label>}</View>
      <FlatList data={items} keyExtractor={i => `${i.kind}:${i.id}`} contentContainerStyle={{ padding: 16, gap: 0, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => { void owner.loadInbox(); }}
          tintColor={Platform.OS === 'ios' ? colors.purple : undefined} />}
        ListEmptyComponent={!state.inbox && (state.inboxStatus === 'loading' || state.inboxStatus === 'idle') ? <TransitionSkeleton /> : <Label>{state.inboxStatus === 'error' && !state.inbox ? 'Не удалось загрузить сообщения' : 'Здесь пока пусто. Здесь появятся переписки, приглашения и чаты ваших игр.'}</Label>}
        renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => router.push(inboxDestination(item) as '/messages')}
          style={{ borderBottomColor: colors.line, borderBottomWidth: 1, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {item.peer && <MessageAvatar peer={item.peer} />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label numberOfLines={1} style={{ fontWeight: '700', textAlign: 'left' }}>{item.title}</Label>
            <Label numberOfLines={1} style={{ color: colors.secondary, textAlign: 'left' }}>{item.subtitle}</Label>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
            <Label style={{ fontSize: 12, lineHeight: 16, color: colors.secondary, textAlign: 'right' }}>{formatInboxActivityDate(item.lastActivityAt)}</Label>
            {(item.unreadCount > 0 || item.attention) && <Label accessibilityLabel={`${item.unreadCount} непрочитанных${item.attention ? ', требует ответа' : ''}`}
              style={{ backgroundColor: colors.limeSoft, padding: 4 }}>{item.unreadCount > 0 ? item.unreadCount : '•'}</Label>}
          </View>
        </Pressable>}
        ListFooterComponent={<>{state.inboxError && <Label accessibilityRole="alert">Не удалось загрузить. Повторите обновление.</Label>}
          {(state.inboxStatus === 'error' || state.inboxError || state.notice) && <TextButton title="Повторить" onPress={() => { void owner.loadInbox(); }} />}
          {state.inbox?.nextCursor && <PrimaryButton disabled={state.loadingMore} title="Ещё сообщения" onPress={() => { void owner.loadInbox(state.filter, state.inbox!.nextCursor!); }} />}</>} />
    </>}
  </ScreenFrame>;
}
const requestCopy = { pending: 'Запрос на общение', accepted: 'Переписка', declined: 'Запрос отклонён', expired: 'Срок запроса истёк', closed: 'Переписка закрыта' };
export const invitationCopy = { pending: 'Вас приглашают в игру', accepted: 'Приглашение принято', declined: 'Приглашение отклонено', expired: 'Срок приглашения истёк', revoked: 'Приглашение отозвано', cancelled_by_game: 'Игра отменена' } as const;
/** Manager pending strip — accepted-web role-neutral copy; not recipient «Вас приглашают». */
const managerPendingCopy = 'Ожидает ответа';
/** Ghost decline control — TextButton has no disabled; keep accepted textButton look with a11y. */
function DeclineTextButton({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.textButton, { opacity: disabled ? 0.5 : 1 }, !disabled && pressed && { backgroundColor: colors.paper }]}>
    <Label style={{ color: colors.ink, textAlign: 'center' }}>{title}</Label>
  </Pressable>;
}
/** Shared safe invitation terms + accept/decline/revoke; MyGames and Messages reuse one MessagesCoordinator owner. */
export function InvitationDecisionBody({ invitation, ownId, pending, managerEligible = false, onAccept, onDecline, onRevoke, onOpenGame, now = Date.now() }: {
  invitation: GameInvitation;
  ownId: string | null;
  pending: boolean;
  managerEligible?: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onRevoke?: () => void;
  onOpenGame?: () => void;
  now?: number;
}) {
  const context = invitation.acceptanceContext, recipient = ownId === invitation.inviteePublicPlayerId;
  const clockExpired = isInviteClockExpired(invitation, now);
  const noSeats = !!context && context.availablePlaces < 1;
  const showDecision = recipient && invitation.status === 'pending';
  const showRevoke = !recipient && managerEligible && invitation.status === 'pending' && !!onRevoke;
  const acceptDisabled = !!pending || !context || noSeats || clockExpired;
  const declineDisabled = !!pending || clockExpired;
  const revokeDisabled = !!pending || clockExpired;
  const statusLabel = clockExpired ? invitationCopy.expired
    : invitation.status === 'pending' && !recipient ? managerPendingCopy
      : invitationCopy[invitation.status];
  const pressAccept = () => {
    if (pending || !context || noSeats || isInviteClockExpired(invitation, Date.now())) return;
    onAccept();
  };
  const pressDecline = () => {
    if (pending || isInviteClockExpired(invitation, Date.now())) return;
    onDecline();
  };
  const pressRevoke = () => {
    if (pending || !managerEligible || isInviteClockExpired(invitation, Date.now()) || !onRevoke) return;
    onRevoke();
  };
  return <View style={{ gap: 8 }}>
    <Label style={styles.subtitle}>{statusLabel}</Label>
    {context ? <><Label style={{ fontWeight: '700' }}>{context.title}</Label><Label>{new Date(context.startsAt).toLocaleString('ru', { timeZone: context.timezone })} · {context.timezone}</Label>
      <Label>{context.venueName} · {context.venueAddress}</Label><Label>{formatLabel(context.formatKey)} · {levelLabel({ scaleId: context.levelScaleId, scaleVersion: context.levelScaleVersion, allowedLevelIds: context.allowedLevelIds })}</Label>
      {context.activityKind === 'trainer_led' && <Label>С тренером{context.trainerDisplayName ? ` · ${context.trainerDisplayName}` : ''}</Label>}
      {context.trainingDescription && <Label>{context.trainingDescription}</Label>}
      <Label>{context.settlementPurpose === 'no_trainer_fee' ? 'Без тренерского сбора' : context.priceStatus === 'fixed' ? `${context.priceMinor ? (BigInt(context.priceMinor) / 100n).toString() + '.' + (BigInt(context.priceMinor) % 100n).toString().padStart(2, '0') : ''} ${context.currency} / игрока за занятие` : 'Цена по договорённости'}</Label>
      <Label>{context.settlementTerms}</Label><Label>Свободных мест: {context.availablePlaces}. Окончательное место проверяется при принятии.</Label></> : invitation.status === 'pending' && !clockExpired && recipient && <Label>Условия сейчас недоступны. Обновите приглашение.</Label>}
    {showDecision && !clockExpired && noSeats ? <Label>Свободных мест сейчас нет</Label> : null}
    {showDecision && !clockExpired ? <><PrimaryButton title="Принять приглашение" disabled={acceptDisabled} onPress={pressAccept} />
      <DeclineTextButton title="Отклонить" disabled={declineDisabled} onPress={pressDecline} /></> : null}
    {showRevoke && !clockExpired ? <DeclineTextButton title="Отозвать приглашение" disabled={revokeDisabled} onPress={pressRevoke} /> : null}
    {showDecision && clockExpired ? <Label>Обновите приглашение, чтобы увидеть актуальный статус на сервере.</Label> : null}
    {onOpenGame ? <TextButton title="Открыть игру" onPress={onOpenGame} /> : null}
  </View>;
}
/** Invitation detail with APK47 Open-game fence; decisions stay usable while game read loads/fails. */
function InvitationMessageDetail({
  resource,
  invitation,
  ownId,
  managerEligible,
  pending,
  notice,
}: {
  resource: MessageResource;
  invitation: GameInvitation;
  ownId: string | null;
  managerEligible: boolean;
  pending: boolean;
  notice: ReactNode;
}) {
  const { owner, state } = useMessages();
  const { onOpenGame, renewGameRead } = useInvitationOpenGame({
    invitationId: invitation.id,
    gameId: invitation.gameId,
    invitationVersion: invitation.version,
    actor: state.actor,
  });
  return <Page keyboard header={<MessageHeader name="Приглашение в игру" subtitle="Участие и условия игры" />}>
    <View style={styles.card}><InvitationDecisionBody
      invitation={invitation} ownId={ownId} pending={pending}
      managerEligible={managerEligible}
      onAccept={() => { void owner.act(resource, 'accept'); }}
      onDecline={() => { if (!pending) void owner.act(resource, 'decline'); }}
      onRevoke={() => { if (!pending) void owner.act(resource, 'revoke', undefined, state.viewGeneration, state.actor); }}
      onOpenGame={onOpenGame}
    /></View>{notice}<TextButton title="Обновить" onPress={() => { void owner.loadDetail(resource).then(() => renewGameRead()); }} />
  </Page>;
}
export function NativeMessageThread({ resource }: { resource: MessageResource }) {
  const { owner, state } = useMessages(), auth = useAuth(), router = useRouter(), key = resourceKey(resource);
  const resourceRef = useRef(resource); resourceRef.current = resource;
  const detail = state.detail && resourceKey(state.detail.resource) === key ? state.detail : null;
  const pending = state.pending[key], draft = state.drafts[key] ?? '';
  const [showMembers, setShowMembers] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [chooser, setChooser] = useState(false);
  const inviteTrigger = useRef<ComponentRef<typeof Pressable>>(null);
  const memberTrigger = useRef<ComponentRef<typeof Pressable>>(null);
  const memberFocusEpoch = useRef(0);
  const memberFocusFrame = useRef<number | null>(null);
  const list = useRef<FlatList<DirectMessage>>(null), nearBottom = useRef(false), visibleIds = useRef<string[]>([]), initialScroll = useRef(true);
  const readVisible = useCallback(() => owner.visible(resourceRef.current, visibleIds.current, nearBottom.current), [owner]);
  const onViewable = useRef<NonNullable<FlatListProps<DirectMessage>['onViewableItemsChanged']>>(({ viewableItems }) => {
    visibleIds.current = viewableItems.filter(v => v.isViewable).map(v => v.item.id); readVisible();
  }).current;
  const retireMemberSafety = useCallback(() => {
    memberFocusEpoch.current += 1;
    if (memberFocusFrame.current != null) {
      cancelAnimationFrame(memberFocusFrame.current);
      memberFocusFrame.current = null;
    }
    setSelectedMemberId(null);
  }, []);
  // Normal close restores focus to the selected trigger; ignored onPress cleanup cannot cancel a late frame.
  const closeMemberSafety = useCallback(() => {
    const target = memberTrigger.current;
    if (memberFocusFrame.current != null) {
      cancelAnimationFrame(memberFocusFrame.current);
      memberFocusFrame.current = null;
    }
    const epoch = ++memberFocusEpoch.current;
    setSelectedMemberId(null);
    memberFocusFrame.current = requestAnimationFrame(() => {
      memberFocusFrame.current = null;
      if (epoch !== memberFocusEpoch.current) return;
      target?.focus();
      const node = findNodeHandle(target);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') retireMemberSafety();
    });
    return () => { sub.remove(); retireMemberSafety(); };
  }, [retireMemberSafety]);
  useFocusEffect(useCallback(() => {
    if (auth.status !== 'authenticated') return;
    initialScroll.current = true; nearBottom.current = false; visibleIds.current = [];
    const release = owner.leaseFocus(resourceRef.current);
    return () => {
      nearBottom.current = false;
      visibleIds.current = [];
      release();
      // setChooser alone does not run chooser cleanup when this screen unmounts with
      // chooser still true — InvitationChooser lease release + explicit close fence the surface.
      setChooser(false);
      setShowMembers(false);
      retireMemberSafety();
      nativeAuth.invitationAuthoring.close();
    };
  }, [owner, key, auth.status, retireMemberSafety]));
  const h = detail?.header, direct = h && 'requestState' in h ? h : null, chat = h && 'lifecycleState' in h ? h : null, invitation = h && 'status' in h ? h : null;
  const title = direct?.peer.displayName ?? (chat ? 'Чат игры' : 'Приглашение в игру');
  const inviteAuthoring = useSyncExternalStore(
    nativeAuth.invitationAuthoring.subscribe,
    nativeAuth.invitationAuthoring.getSnapshot,
    nativeAuth.invitationAuthoring.getSnapshot,
  );
  // Outside closed chooser: UNKNOWN retry / tokenrefresh / POST must not hide behind a disabled trigger.
  const inviteOutsideProgress = !chooser
    ? inviteAuthoring.checking ? 'Проверяем игру…'
      : inviteAuthoring.command?.status === 'sending' ? 'Отправляем…'
        : null
    : null;
  const notice = <>{state.notice && <Label accessibilityRole="alert">{state.notice}</Label>}{pending?.state === 'unknown' && <PrimaryButton title="Проверить тем же запросом" onPress={() => { void owner.retry(resource, state.viewGeneration, state.actor); }} />}
    {pending?.state === 'sending' && <Label accessibilityLiveRegion="polite">Отправляем…</Label>}
    {inviteOutsideProgress && <Label accessibilityLiveRegion="polite">{inviteOutsideProgress}</Label>}
    {inviteAuthoring.command?.status === 'unknown' && !chooser && <Label accessibilityRole="alert">{inviteAuthoring.notice}</Label>}
    {inviteAuthoring.command?.status === 'unknown' && !chooser && <PrimaryButton title="Проверить тем же запросом" onPress={() => { void nativeAuth.invitationAuthoring.retry(); }} />}</>;
  const chatActive = !!chat && chat.lifecycleState === 'active';
  const ownId = detail?.status === 'ready' ? detail.ownId : null;
  // Missing own identity or unproven foreground full source fails closed: no member safety from cached members.
  const memberSafetyReady = chatActive && !!ownId && detail?.status === 'ready' && owner.gameSafetySourceFresh();
  const selectedMember: GameChatMember | undefined = memberSafetyReady && detail
    ? detail.members.find(m => m.publicPlayerId === selectedMemberId && m.publicPlayerId !== ownId)
    : undefined;
  useEffect(() => {
    if (selectedMemberId && !selectedMember) retireMemberSafety();
  }, [selectedMemberId, selectedMember, retireMemberSafety]);
  if (auth.status !== 'authenticated') return <Page header={<MessageHeader name="Сообщения" />}><PrivateEntry /></Page>;
  if (!detail || detail.status !== 'ready' || !h) return <Page header={<MessageHeader name={title} />}><Label>{detail?.status === 'error' ? detail.error : 'Загружаем…'}</Label><TextButton title="Обновить" onPress={() => { void owner.loadDetail(resource); }} />{notice}</Page>;
  if (invitation) {
    return <InvitationMessageDetail
      resource={resource}
      invitation={invitation}
      ownId={detail.ownId}
      managerEligible={detail.managerEligible}
      pending={!!pending}
      notice={notice}
    />;
  }
  const safetyHeld = !!direct && owner.isPeerSafetyHeld(direct.peer.publicPlayerId);
  // Ordinary send stays accepted-only; invitation chooser mirrors accepted-web any ready readable DM.
  const inviteEligible = !!direct;
  const canSend = direct ? direct.requestState === 'accepted' && !safetyHeld : chat?.lifecycleState === 'active';
  const inviteBusy = inviteAuthoring.checking || inviteAuthoring.command?.status === 'sending';
  const canInvite = inviteEligible && !safetyHeld && !pending && !inviteBusy;
  // Accepted-web game-chat «Открыть игру»: only matching loaded header gameId vs route resource; never conversation id.
  const openGamePath = chat && resource.kind === 'game' && chat.gameId === resource.id
    ? gamePath(chat.gameId) ?? undefined
    : undefined;
  // Accepted-web DM peer avatar/name → public profile; permit captured at this ready render (not at press).
  const onOpenProfile = (() => {
    if (!direct || !state.actor || resource.kind !== 'direct') return undefined;
    const peerId = direct.peer.publicPlayerId;
    const conversationId = direct.id;
    if (conversationId !== resource.id) return undefined;
    const renderedActor = state.actor;
    const renderedView = state.viewGeneration;
    const renderedLife = owner.foregroundLifecycle();
    if (!owner.mayOpenDmPeerProfile({ peerId, conversationId }, renderedActor, renderedView, renderedLife)) return undefined;
    return () => {
      if (!owner.mayOpenDmPeerProfile({ peerId, conversationId }, renderedActor, renderedView, renderedLife)) return;
      const dest = profileFromConversationPath(peerId, conversationId);
      if (!dest) return;
      router.push(dest);
    };
  })();
  // Accepted-web InviteGameButton on loaded ready DM (any requestState): capture ready-DM permit at render;
  // revalidate at press with live safety / message-pending / invite-busy — never accept DM or mint fresh permit.
  const onOpenInviteChooser = (() => {
    if (!direct || !state.actor || resource.kind !== 'direct' || !inviteEligible) return undefined;
    const peerId = direct.peer.publicPlayerId;
    const conversationId = direct.id;
    if (conversationId !== resource.id) return undefined;
    const renderedActor = state.actor;
    const renderedView = state.viewGeneration;
    const renderedLife = owner.foregroundLifecycle();
    if (!owner.mayOpenDmInvitationChooser({ peerId, conversationId }, renderedActor, renderedView, renderedLife)) return undefined;
    return () => {
      if (!owner.mayOpenDmInvitationChooser({ peerId, conversationId }, renderedActor, renderedView, renderedLife)) return;
      if (owner.isPeerSafetyHeld(peerId)) return;
      if (owner.getSnapshot().pending[resourceKey({ kind: 'direct', id: conversationId })]) return;
      const liveInvite = nativeAuth.invitationAuthoring.getSnapshot();
      if (liveInvite.checking || liveInvite.command?.status === 'sending') return;
      setChooser(true);
    };
  })();
  return <ScreenFrame keyboard header={<MessageHeader name={title} subtitle={direct ? requestCopy[direct.requestState] : chat?.lifecycleState === 'active' ? 'Участники игры' : 'Чат закрыт'} peer={direct?.peer} openGamePath={openGamePath} onOpenProfile={onOpenProfile} />}>
    {direct && <NativeSafety peerId={direct.peer.publicPlayerId} name={direct.peer.displayName} conversationId={direct.id} messages={detail.messages} />}
    {chat && <><TextButton title={showMembers ? 'Скрыть участников' : `Участники${memberSafetyReady ? ' и безопасность' : ''} (${detail.members.length})`} onPress={() => { setShowMembers(v => !v); if (showMembers) retireMemberSafety(); }} />
      {showMembers && <>
        {memberSafetyReady && <Label>Блокировка личного общения не меняет участие в игре и доступ к общему чату.</Label>}
        {detail.members.map((item: GameChatMember) => {
          const own = !!ownId && item.publicPlayerId === ownId;
          const actionable = memberSafetyReady && !own;
          const selected = selectedMember?.publicPlayerId === item.publicPlayerId;
          const row = <Label style={{ padding: 8 }}>{item.displayName} · {item.role === 'manager' ? 'Организатор' : 'Участник'}</Label>;
          if (!actionable) return <View key={item.publicPlayerId}>{row}</View>;
          return <Pressable key={item.publicPlayerId} ref={selected ? memberTrigger : undefined}
            accessibilityRole="button" accessibilityState={{ selected }}
            accessibilityLabel={`${item.displayName}, действия безопасности`}
            onPress={() => setSelectedMemberId(selected ? null : item.publicPlayerId)}
            style={({ pressed }) => [pressed && { backgroundColor: colors.paper }]}>
            {row}
          </Pressable>;
        })}
        {selectedMember && chat ? <>
          <TextButton title="К участникам" onPress={closeMemberSafety} />
          <NativeSafety
            peerId={selectedMember.publicPlayerId}
            name={selectedMember.displayName}
            gameId={chat.gameId}
            conversationId={chat.id}
            messages={detail.messages}
          />
        </> : null}
      </>}</>}
    <FlatList ref={list} data={detail.messages} keyExtractor={m => m.id} contentContainerStyle={{ padding: 12, gap: 8, flexGrow: 1 }}
      onViewableItemsChanged={onViewable} viewabilityConfig={{ itemVisiblePercentThreshold: 80, minimumViewTime: 250 }}
      onContentSizeChange={() => { if (initialScroll.current && detail.messages.length) { initialScroll.current = false; list.current?.scrollToEnd({ animated: false }); } }}
      onScroll={event => { const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent; nearBottom.current = contentSize.height - layoutMeasurement.height - contentOffset.y <= 64; readVisible(); }} scrollEventThrottle={100}
      ListHeaderComponent={<>{detail.cursor && <TextButton title={detail.loadingMore ? 'Загружаем…' : 'Предыдущие сообщения'} onPress={() => { void owner.loadDetail(resource, true); }} />}{detail.error && <Label accessibilityRole="alert">{detail.error}</Label>}</>}
      ListEmptyComponent={<Label>Сообщений пока нет</Label>}
      renderItem={({ item }) => <View style={{ alignSelf: item.authorPublicPlayerId === detail.ownId ? 'flex-end' : 'flex-start', maxWidth: '92%', padding: 12, borderRadius: 16, backgroundColor: item.authorPublicPlayerId === detail.ownId ? colors.limeSoft : colors.paper }}>
        {chat && item.authorPublicPlayerId !== detail.ownId && <Label style={{ fontWeight: '600' }}>{detail.members.find(m => m.publicPlayerId === item.authorPublicPlayerId)?.displayName ?? 'Участник'}</Label>}
        <Label>{item.contentState === 'live' ? item.text : 'Сообщение недоступно'}</Label><Label style={{ fontSize: 12, color: colors.secondary }}>{new Date(item.createdAt).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</Label>
      </View>} />
    <View style={{ padding: 12, borderTopWidth: 1, borderColor: colors.line, gap: 8 }}>
      {direct && direct.requestState !== 'accepted' && <><Label>{direct.requestState === 'pending' && direct.role === 'recipient' ? 'Принять запрос на общение?' : direct.requestState === 'pending' ? 'Запрос отправлен. Дождитесь ответа.' : requestCopy[direct.requestState]}</Label>
        {direct.requestState === 'pending' && direct.role === 'recipient' && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}><PrimaryButton title="Принять" disabled={!!pending} onPress={() => { void owner.act(resource, 'accept'); }} /><TextButton title="Отклонить" onPress={() => { if (!pending) void owner.act(resource, 'decline'); }} /></View>}</>}
      {direct && inviteEligible && !safetyHeld ? <Pressable
        ref={inviteTrigger}
        accessibilityRole="button"
        accessibilityLabel="Пригласить на игру"
        accessibilityState={{ disabled: !canInvite || !onOpenInviteChooser }}
        disabled={!canInvite || !onOpenInviteChooser}
        onPress={() => { onOpenInviteChooser?.(); }}
        style={({ pressed }) => [styles.textButton, { opacity: canInvite && onOpenInviteChooser ? 1 : 0.5 }, canInvite && onOpenInviteChooser && pressed && { backgroundColor: colors.paper }]}>
        <Label style={{ color: colors.ink, textAlign: 'center' }}>Пригласить на игру</Label>
      </Pressable> : null}
      {canSend && <><TextInput accessibilityLabel="Текст сообщения" multiline editable={!pending} value={draft} onChangeText={text => owner.draft(resource, text, state.viewGeneration, state.actor)} placeholder="Сообщение" style={[styles.input, { fontSize: 16, padding: 10 }]} />
        <PrimaryButton title="Отправить" disabled={!!pending || !draft.trim()} onPress={() => { void owner.act(resource, 'send', undefined, state.viewGeneration, state.actor); }} /></>}
      {notice}<View style={{ flexDirection: 'row', flexWrap: 'wrap' }}><TextButton title="Обновить" onPress={() => { initialScroll.current = true; void owner.loadDetail(resource); }} /><TextButton title="Новые сообщения" onPress={() => { void owner.catchUp(resource); }} /></View>
    </View>
    {/* Keep mounted while DM is invite-eligible so DiscoverySheet visible=false can restore inviteTrigger focus; lease still scoped to open(visible). */}
    {direct && !safetyHeld ? <InvitationChooser
      origin={{ kind: 'direct', conversationId: direct.id, peerId: direct.peer.publicPlayerId }}
      visible={chooser}
      onClose={() => setChooser(false)}
      returnFocusRef={inviteTrigger}
    /> : null}
  </ScreenFrame>;
}
