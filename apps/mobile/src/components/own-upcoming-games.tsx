import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { gameCoverSources } from '../media.ts';
import {
  formatOwnUpcomingWhen,
  OwnUpcomingActionFence,
  resolveOwnUpcomingGames,
  runOwnUpcomingRefresh,
  type OwnUpcomingRow,
} from '../my-games.ts';
import { colors } from '../theme.ts';
import { Label, Loading, OutlineButton, TextButton, styles } from './ui.tsx';

/**
 * Accepted-web OwnUpcomingGames (op-07) on authenticated non-editing own profile.
 * Reuses ParticipationCoordinator complete own/managed pages + loadGame; no commands.
 * Focus refresh + explicit retry go through runOwnUpcomingRefresh; action lease is captured at render.
 */
export function OwnUpcomingGames() {
  const auth = useAuth();
  const router = useRouter();
  const participation = auth.participation;
  const snap = useSyncExternalStore(participation.subscribe, participation.getSnapshot, participation.getSnapshot);
  const fenceRef = useRef(new OwnUpcomingActionFence());
  const focusedRef = useRef(false);
  const [focused, setFocused] = useState(false);
  /** Mirrored fence lease so callbacks re-render after blur/focus/identity retire. */
  const [actionEpoch, setActionEpoch] = useState(0);
  /** viewGen ≠ settledGen → retire prior rows until refresh settles (no false-nearest / false-empty). */
  const viewGenRef = useRef(0);
  const refreshSerialRef = useRef(0);
  const [viewGen, setViewGen] = useState(0);
  const [settledGen, setSettledGen] = useState(0);

  const actorId = auth.me?.id;
  const sessionId = auth.me?.session.id;
  const authenticated = auth.status === 'authenticated' && !!auth.me;
  const actorMatch = authenticated
    && !!snap.actor
    && snap.actor.actorId === actorId
    && snap.actor.sessionId === sessionId;

  const bumpEpoch = (lease: number) => {
    setActionEpoch(lease);
  };

  useFocusEffect(useCallback(() => {
    focusedRef.current = true;
    // N66-2: retire prior settled rows synchronously before focused paint.
    // Passive effect then advances gen and refreshes; old in-flight settle cannot re-enable.
    const retiredGen = ++viewGenRef.current;
    setViewGen(retiredGen);
    refreshSerialRef.current += 1;
    bumpEpoch(fenceRef.current.activateFocus());
    setFocused(true);
    return () => {
      focusedRef.current = false;
      refreshSerialRef.current += 1;
      bumpEpoch(fenceRef.current.deactivateFocus());
      setFocused(false);
    };
  }, []));

  // Identity change retires deferred presses and re-renders live buttons with a fresh lease.
  // Skip the initial mount value so this does not invalidate the focus-activated lease in the same commit.
  const identityKey = `${auth.status}|${actorId ?? ''}|${sessionId ?? ''}|${snap.actor?.actorId ?? ''}|${snap.actor?.sessionId ?? ''}|${snap.actor?.generation ?? ''}`;
  const identitySeenRef = useRef(identityKey);
  useEffect(() => {
    if (identitySeenRef.current === identityKey) return;
    identitySeenRef.current = identityKey;
    bumpEpoch(fenceRef.current.retireIdentity());
  }, [identityKey]);

  const stillCurrent = (serial: number, gen: number) => (
    focusedRef.current
    && refreshSerialRef.current === serial
    && viewGenRef.current === gen
    && fenceRef.current.isFocused()
  );

  // Focus activation / actor match: bounded fresh own+managed + required game refresh (incl. prior ready).
  useEffect(() => {
    if (!focused || !actorMatch) return;
    const gen = ++viewGenRef.current;
    setViewGen(gen);
    const serial = ++refreshSerialRef.current;
    void (async () => {
      const result = await runOwnUpcomingRefresh(participation, {
        gameMode: 'refreshAll',
        stillValid: () => {
          if (!stillCurrent(serial, gen) || !actorId || !sessionId) return false;
          const live = participation.getSnapshot();
          return !!live.actor
            && live.actor.actorId === actorId
            && live.actor.sessionId === sessionId;
        },
      });
      if (!stillCurrent(serial, gen)) return;
      if (result === 'aborted') return;
      setSettledGen(gen);
    })();
    return () => {
      refreshSerialRef.current += 1;
    };
  }, [
    focused, actorMatch, participation,
    actorId, sessionId, snap.actor?.generation,
  ]);

  if (!authenticated) return null;

  // Capture lease at this render — stale callbacks from prior focus keep the old value.
  const lease = actionEpoch;
  const authGate = { status: auth.status, me: auth.me };
  const actionAllowed = () => fenceRef.current.allow(lease, authGate, participation.getSnapshot().actor);

  const openAllGames = () => {
    if (!actionAllowed()) return;
    router.push('/my-games');
  };

  const header = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 160, gap: 4 }}>
        <Label style={{ color: colors.secondary, fontSize: 12, lineHeight: 17, fontWeight: '600' }}>
          Подтверждённое участие и организация
        </Label>
        <Label accessibilityRole="header" style={styles.subtitle}>Мои ближайшие игры</Label>
      </View>
      <TextButton title="Все мои игры →" onPress={openAllGames} />
    </View>
  );

  // Blur / actor mismatch: keep chrome, never paint prior private summary rows.
  if (!actorMatch || !focused) {
    return <View style={[styles.card, { gap: 12 }]} accessibilityLabel="Мои ближайшие игры">{header}</View>;
  }

  const refreshPending = viewGen !== settledGen;
  const listError = snap.own.status === 'error' || snap.managed.status === 'error';
  const listsReady = snap.own.status === 'ready' && snap.managed.status === 'ready';
  const resolved = !refreshPending && listsReady
    ? resolveOwnUpcomingGames(snap.managed.items, snap.own.items, snap.games)
    : null;
  const showLoading = !listError && (refreshPending || !listsReady || resolved?.kind === 'loading');
  const showError = (!refreshPending && listError) || resolved?.kind === 'error';
  const rows = resolved?.kind === 'ready' ? resolved.rows : [];

  const retry = () => {
    if (!actionAllowed()) return;
    const gen = ++viewGenRef.current;
    setViewGen(gen);
    const serial = ++refreshSerialRef.current;
    const captured = lease;
    void (async () => {
      const result = await runOwnUpcomingRefresh(participation, {
        gameMode: 'retryFailed',
        stillValid: () => {
          if (!stillCurrent(serial, gen)) return false;
          return fenceRef.current.allow(captured, authGate, participation.getSnapshot().actor);
        },
      });
      if (!stillCurrent(serial, gen)) return;
      if (result === 'aborted') return;
      setSettledGen(gen);
    })();
  };

  const openGame = (row: OwnUpcomingRow) => {
    if (!actionAllowed()) return;
    router.push({ pathname: '/games/[id]', params: { id: row.game.id } });
  };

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
