import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { gameCoverSources } from '../media.ts';
import {
  formatOwnUpcomingWhen,
  isOwnUpcomingSafeGameMiss,
  ownUpcomingParticipationGameIds,
  resolveOwnUpcomingGames,
  type OwnUpcomingRow,
} from '../my-games.ts';
import { colors } from '../theme.ts';
import { Label, Loading, OutlineButton, TextButton, styles } from './ui.tsx';

/**
 * Accepted-web OwnUpcomingGames (op-07) on authenticated non-editing own profile.
 * Reuses ParticipationCoordinator complete own/managed pages + loadGame; no commands.
 */
export function OwnUpcomingGames() {
  const auth = useAuth();
  const router = useRouter();
  const participation = auth.participation;
  const snap = useSyncExternalStore(participation.subscribe, participation.getSnapshot, participation.getSnapshot);
  const focusedRef = useRef(false);
  const [focused, setFocused] = useState(false);
  /** Bumped on blur / actor·session change so deferred presses cannot navigate. */
  const actionLease = useRef(0);

  const actorId = auth.me?.id;
  const sessionId = auth.me?.session.id;
  const authenticated = auth.status === 'authenticated' && !!auth.me;
  const actorMatch = authenticated
    && !!snap.actor
    && snap.actor.actorId === actorId
    && snap.actor.sessionId === sessionId;

  useFocusEffect(useCallback(() => {
    focusedRef.current = true;
    actionLease.current += 1;
    setFocused(true);
    return () => {
      focusedRef.current = false;
      actionLease.current += 1;
      setFocused(false);
    };
  }, []));

  useEffect(() => {
    actionLease.current += 1;
  }, [actorId, sessionId, auth.status, snap.actor?.actorId, snap.actor?.sessionId, snap.actor?.generation]);

  useEffect(() => {
    if (!focused || !actorMatch) return;
    if (snap.own.status === 'idle') void participation.loadOwn();
    if (snap.managed.status === 'idle') void participation.loadManaged();
  }, [
    focused, actorMatch, participation,
    snap.own.status, snap.managed.status,
    actorId, sessionId,
  ]);

  useEffect(() => {
    if (!focused || !actorMatch) return;
    if (snap.own.status !== 'ready' || snap.managed.status !== 'ready') return;
    for (const id of ownUpcomingParticipationGameIds(snap.managed.items, snap.own.items)) {
      if (!snap.games[id]) void participation.loadGame(id);
    }
  }, [
    focused, actorMatch, participation,
    snap.own.status, snap.managed.status, snap.own.items, snap.managed.items, snap.games,
  ]);

  if (!authenticated) return null;

  function actionAllowed(lease: number): boolean {
    if (!focusedRef.current || actionLease.current !== lease) return false;
    if (auth.status !== 'authenticated' || !auth.me) return false;
    const live = participation.getSnapshot();
    return !!live.actor
      && live.actor.actorId === auth.me.id
      && live.actor.sessionId === auth.me.session.id;
  }

  const header = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 160, gap: 4 }}>
        <Label style={{ color: colors.secondary, fontSize: 12, lineHeight: 17, fontWeight: '600' }}>
          Подтверждённое участие и организация
        </Label>
        <Label accessibilityRole="header" style={styles.subtitle}>Мои ближайшие игры</Label>
      </View>
      <TextButton title="Все мои игры →" onPress={() => {
        const lease = actionLease.current;
        if (!actionAllowed(lease)) return;
        router.push('/my-games');
      }} />
    </View>
  );

  // Blur / actor mismatch: keep chrome, never paint prior private summary rows.
  if (!actorMatch || !focused) {
    return <View style={[styles.card, { gap: 12 }]} accessibilityLabel="Мои ближайшие игры">{header}</View>;
  }

  const listError = snap.own.status === 'error' || snap.managed.status === 'error';
  const listsReady = snap.own.status === 'ready' && snap.managed.status === 'ready';
  const resolved = listsReady
    ? resolveOwnUpcomingGames(snap.managed.items, snap.own.items, snap.games)
    : null;
  const showLoading = !listError && (!listsReady || resolved?.kind === 'loading');
  const showError = listError || resolved?.kind === 'error';
  const rows = resolved?.kind === 'ready' ? resolved.rows : [];

  function retry() {
    const lease = actionLease.current;
    if (!actionAllowed(lease)) return;
    void participation.loadOwn();
    void participation.loadManaged();
    const live = participation.getSnapshot();
    if (live.own.status === 'ready' && live.managed.status === 'ready') {
      for (const id of ownUpcomingParticipationGameIds(live.managed.items, live.own.items)) {
        const read = live.games[id];
        if (!read || (read.status === 'error' && !isOwnUpcomingSafeGameMiss(read.error))) {
          void participation.loadGame(id);
        }
      }
    }
  }

  function openGame(row: OwnUpcomingRow) {
    const lease = actionLease.current;
    if (!actionAllowed(lease)) return;
    router.push({ pathname: '/games/[id]', params: { id: row.game.id } });
  }

  return <View style={[styles.card, { gap: 12 }]} accessibilityLabel="Мои ближайшие игры">
    {header}
    {showLoading && <Loading title="Загружаем игры…" />}
    {showError && <>
      <Label accessibilityRole="alert" accessibilityLiveRegion="polite">Не удалось загрузить игры</Label>
      <TextButton title="Повторить" onPress={retry} />
    </>}
    {!showLoading && !showError && rows.length === 0 && (
      <Label>Ближайших подтверждённых игр пока нет.</Label>
    )}
    {!showLoading && !showError && rows.map(row => (
      <UpcomingRow key={row.game.id} row={row} onOpen={() => openGame(row)} />
    ))}
  </View>;
}

function UpcomingRow({ row, onOpen }: { row: OwnUpcomingRow; onOpen: () => void }) {
  const sources = gameCoverSources(row.game);
  const [failed, setFailed] = useState<string[]>([]);
  const cover = sources.find(uri => !failed.includes(uri));
  const kind = row.game.activityKind === 'trainer_led' ? 'С тренером' : 'Обычная игра';
  return <View style={{
    gap: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    padding: 12,
    backgroundColor: colors.card,
  }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
      {cover ? <Image
        source={{ uri: cover }}
        accessibilityLabel={`Обложка: ${row.game.venue.name}`}
        resizeMode="cover"
        onError={() => setFailed(prev => [...prev, cover])}
        style={{ width: 88, height: 88, borderRadius: 8, backgroundColor: colors.paper }}
      /> : null}
      <View style={{ flex: 1, minWidth: 140, gap: 6 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Badge
            label={kind}
            background={row.game.activityKind === 'trainer_led' ? colors.lavender : colors.paper}
            color={row.game.activityKind === 'trainer_led' ? colors.purpleInk : colors.secondary}
          />
          <Badge label={row.relation} background={colors.limeSoft} color={colors.ink} />
        </View>
        <Label accessibilityRole="header" style={{ fontSize: 17, lineHeight: 24, fontWeight: '700', textAlign: 'left' }}>
          {row.game.title}
        </Label>
        <Label style={{ fontSize: 13, lineHeight: 18, fontWeight: '700' }}>
          {formatOwnUpcomingWhen(row.game)}
        </Label>
        <Label style={{ color: colors.secondary, fontSize: 13, lineHeight: 18 }}>{row.game.venue.name}</Label>
        <Label style={{ color: colors.secondary, fontSize: 12, lineHeight: 17 }}>{row.game.timezone}</Label>
      </View>
    </View>
    <OutlineButton title="Открыть игру" onPress={onOpen} />
  </View>;
}

function Badge({ label, background, color }: { label: string; background: string; color: string }) {
  return <View style={{
    alignSelf: 'flex-start',
    backgroundColor: background,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  }}>
    <Label style={{ color, fontSize: 11, lineHeight: 15, fontWeight: '700' }}>{label}</Label>
  </View>;
}
