import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { nativeAuth } from '../auth-runtime.ts';
import {
  RECOMMENDATION_UNKNOWN_NOTICE, formatRecommendationWhen, partitionReceivedRecommendations,
} from '../game-recommendations.ts';
import type { GameRecommendation } from '../game-recommendations.ts';
import type {
  MyGameRecommendationUnknownBind, MyGameRecommendationWarningBind,
} from '../my-game-recommendations-coordinator.ts';
import { colors } from '../theme.ts';
import { Label, Loading, OutlineButton, TextButton, styles } from './ui.tsx';

/** Ghost control — TextButton has no disabled; keep textButton look with a11y + callback guard. */
function SoftTextButton({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled }}
    disabled={disabled}
    onPress={() => { if (disabled) return; onPress(); }}
    style={({ pressed }) => [styles.textButton, { opacity: disabled ? 0.5 : 1 }, !disabled && pressed && { backgroundColor: colors.paper }]}
  >
    <Label style={{ color: colors.ink, textAlign: 'center' }}>{title}</Label>
  </Pressable>;
}

/**
 * Accepted-web My Games recommendations: received beside matching games + compact remainder;
 * sent under «Мои советы». Explicit hide/withdraw only — never auto-join / auto-retry.
 */
export function MyGameRecommendations({ gameIds }: { gameIds: ReadonlySet<string> }) {
  const router = useRouter();
  const owner = nativeAuth.myGameRecommendations;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);

  useFocusEffect(useCallback(() => {
    const release = owner.activate();
    owner.setForeground(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', next => {
      owner.setForeground(next === 'active');
    });
    return () => {
      sub.remove();
      release();
    };
  }, [owner, state.actor?.actorId, state.actor?.sessionId, state.actor?.generation]));

  useEffect(() => {
    if (state.active && state.foreground && state.receivedStatus === 'loading') {
      void owner.loadReceived();
    }
  }, [
    owner, state.active, state.foreground, state.receivedStatus, state.receivedCursor,
    state.episode, state.actor?.actorId, state.actor?.sessionId, state.actor?.generation,
  ]);

  useEffect(() => {
    if (state.active && state.foreground && state.sentStatus === 'loading') {
      void owner.loadSent();
    }
  }, [
    owner, state.active, state.foreground, state.sentStatus, state.sentCursor,
    state.episode, state.actor?.actorId, state.actor?.sessionId, state.actor?.generation,
  ]);

  if (!state.active) return null;

  const locked = !!state.command || !!state.outstandingWarning;
  // Attached rows are painted on hub game cards; this section keeps the compact remainder.
  const { secondary } = partitionReceivedRecommendations(state.receivedItems, gameIds);

  const unknownBind = (): MyGameRecommendationUnknownBind | null => {
    const c = state.command;
    if (!c || c.status !== 'unknown' || !state.actor) return null;
    return {
      actor: { ...state.actor },
      packet: c.packet,
      episode: state.episode,
      foreground: state.foreground,
      authority: state.authority,
    };
  };

  const warningBind = (): MyGameRecommendationWarningBind | null => {
    if (!state.outstandingWarning || !state.actor) return null;
    return {
      actor: { ...state.actor },
      warning: state.outstandingWarning,
      episode: state.episode,
      foreground: state.foreground,
      authority: state.authority,
    };
  };

  function renderAdviceActions(item: GameRecommendation, view: 'received' | 'sent') {
    const acting = state.command?.packet.recommendationId === item.id;
    if (view === 'received') {
      return <OutlineButton
        title={acting && state.command?.status === 'sending' ? 'Скрываем…' : 'Скрыть'}
        disabled={locked}
        align="left"
        onPress={() => { void owner.hide(item); }}
      />;
    }
    if (item.state === 'active') {
      return <OutlineButton
        title={acting && state.command?.status === 'sending' ? 'Отзываем…' : 'Отозвать совет'}
        disabled={locked}
        align="left"
        onPress={() => { void owner.withdraw(item); }}
      />;
    }
    return null;
  }

  function renderCompactReceived(item: GameRecommendation) {
    return <View key={item.id} style={styles.card} accessibilityLabel="Совет друга">
      <Label style={{ fontWeight: '700' }}>{item.game.title}</Label>
      <Label>{formatRecommendationWhen(item.game)}</Label>
      <Label>От {item.peer.displayName}</Label>
      <Label>Совет не подтверждает участие или наличие мест.</Label>
      <TextButton title="Открыть игру" onPress={() => router.push({ pathname: '/games/[id]', params: { id: item.game.id } })} />
      {renderAdviceActions(item, 'received')}
    </View>;
  }

  function renderSent(item: GameRecommendation) {
    return <View key={item.id} style={styles.card} accessibilityLabel={item.state === 'active' ? 'Отправленный совет' : 'Отозванный совет'}>
      <Label style={{ fontWeight: '700' }}>{item.game.title}</Label>
      <Label>{formatRecommendationWhen(item.game)}</Label>
      <Label>{item.state === 'active' ? 'Отправлено' : 'Отозвано'} · для {item.peer.displayName}</Label>
      <Label>Совет не резервирует место и не создаёт приглашение организатора.</Label>
      <TextButton title="Открыть игру" onPress={() => router.push({ pathname: '/games/[id]', params: { id: item.game.id } })} />
      {renderAdviceActions(item, 'sent')}
    </View>;
  }

  const receivedBusy = state.receivedStatus === 'loading';
  const sentBusy = state.sentStatus === 'loading';
  const receivedReady = state.receivedStatus === 'ready';
  // Compact web parity: hide received chrome when every loaded row is attached to a hub card.
  const showReceivedSection = !!state.command || !!state.outstandingWarning || !!state.successNotice
    || receivedBusy
    || ['guest', 'prerequisite', 'unavailable', 'error', 'capability-off'].includes(state.receivedStatus)
    || (receivedReady && (secondary.length > 0 || state.receivedNextCursor != null
      || (state.receivedItems.length === 0 && state.receivedNextCursor == null)));

  return <View style={{ gap: 16 }} accessibilityLabel="Рекомендации друзей">
    {state.successNotice ? (
      <Label accessibilityLiveRegion="polite" accessibilityRole="status">{state.successNotice}</Label>
    ) : null}
    {state.outstandingWarning ? (
      <View style={{ gap: 8 }}>
        <Label accessibilityLiveRegion="polite" accessibilityRole="status">{state.outstandingWarning}</Label>
        <TextButton title="Понятно" onPress={() => {
          const bind = warningBind();
          if (bind) owner.acknowledgeOutstandingWarning(bind);
        }} />
      </View>
    ) : null}
    {state.command?.status === 'unknown' ? (
      <View style={{ gap: 8 }} accessibilityLabel="Неподтверждённое действие с советом">
        <Label accessibilityLiveRegion="polite" accessibilityRole="status">
          {state.notice ?? RECOMMENDATION_UNKNOWN_NOTICE}
        </Label>
        <Label>Исход прежнего действия неизвестен. Пустой список не доказывает, что скрытие или отзыв совершились.</Label>
        <TextButton title="Обновить свой список" onPress={() => {
          const bind = unknownBind();
          if (bind) owner.refreshUnknownList(bind);
        }} />
        <TextButton title="Снять локальную блокировку" onPress={() => {
          const bind = unknownBind();
          if (bind) owner.unlockUnknown(bind);
        }} />
      </View>
    ) : null}

    {showReceivedSection ? (
      <View style={{ gap: 12 }} accessibilityLabel="Вам советуют игру">
        <Label accessibilityRole="header" style={{ fontSize: 20, fontWeight: '700' }}>Вам советуют игру</Label>
        <Label>Совет не резервирует место и не создаёт приглашение организатора. Участие оформляется отдельно.</Label>
        {receivedBusy ? <Loading title="Загружаем рекомендации…" /> : null}
        {state.receivedStatus === 'guest' ? (
          <Label>Личные рекомендации скрыты после выхода или истечения сессии.</Label>
        ) : null}
        {state.receivedStatus === 'prerequisite' ? (
          <View style={styles.card}>
            <Label accessibilityRole="header" style={styles.subtitle}>Сначала настройте свой профиль</Label>
            <Label>Сохраните игровой профиль и включите видимость в каталоге.</Label>
            <TextButton title="Открыть профиль" onPress={() => router.push('/profile')} />
          </View>
        ) : null}
        {(state.receivedStatus === 'unavailable' || state.receivedStatus === 'capability-off') ? (
          <Label>Рекомендации сейчас недоступны. Попробуйте позже.</Label>
        ) : null}
        {state.receivedStatus === 'error' ? (
          <View style={{ gap: 8 }}>
            <Label accessibilityRole="alert">Не удалось загрузить рекомендации</Label>
            <SoftTextButton title="Обновить" disabled={locked} onPress={() => owner.refresh()} />
          </View>
        ) : null}
        {receivedReady && state.receivedItems.length === 0 && !state.receivedNextCursor ? (
          <Label>Пока нет советов. Когда друг посоветует публичную игру, она появится здесь.</Label>
        ) : null}
        {receivedReady && state.receivedItems.length === 0 && state.receivedNextCursor ? (
          <Label>На этой странице нет видимых записей. Загрузите следующую — список ещё не исчерпан.</Label>
        ) : null}
        {secondary.map(renderCompactReceived)}
        {receivedReady && state.receivedNextCursor ? (
          <OutlineButton title="Ещё советы" disabled={locked} align="left" onPress={() => owner.nextReceivedPage()} />
        ) : null}
      </View>
    ) : null}

    <View style={{ gap: 12 }} accessibilityLabel="Мои советы">
      <Label accessibilityRole="header" style={{ fontSize: 20, fontWeight: '700' }}>Мои советы</Label>
      <Label>Вы советовали игры. Совет не резервирует место и не создаёт приглашение.</Label>
      {sentBusy ? <Loading title="Загружаем ваши советы…" /> : null}
      {state.sentStatus === 'guest' ? (
        <Label>Личные рекомендации скрыты после выхода или истечения сессии.</Label>
      ) : null}
      {state.sentStatus === 'prerequisite' ? (
        <View style={styles.card}>
          <Label accessibilityRole="header" style={styles.subtitle}>Сначала настройте свой профиль</Label>
          <Label>Сохраните игровой профиль и включите видимость в каталоге.</Label>
          <TextButton title="Открыть профиль" onPress={() => router.push('/profile')} />
        </View>
      ) : null}
      {(state.sentStatus === 'unavailable' || state.sentStatus === 'capability-off') ? (
        <Label>Рекомендации сейчас недоступны. Попробуйте позже.</Label>
      ) : null}
      {state.sentStatus === 'error' ? (
        <View style={{ gap: 8 }}>
          <Label accessibilityRole="alert">Не удалось загрузить ваши советы</Label>
          <SoftTextButton title="Обновить" disabled={locked} onPress={() => owner.refresh()} />
        </View>
      ) : null}
      {state.sentStatus === 'ready' && state.sentItems.length === 0 && !state.sentNextCursor ? (
        <Label>Вы ещё никому не советовали. Совет другу можно отправить со страницы публичной будущей игры.</Label>
      ) : null}
      {state.sentStatus === 'ready' && state.sentItems.length === 0 && state.sentNextCursor ? (
        <Label>На этой странице нет видимых записей. Загрузите следующую — список ещё не исчерпан.</Label>
      ) : null}
      {state.sentItems.map(renderSent)}
      {state.sentStatus === 'ready' && state.sentNextCursor ? (
        <OutlineButton title="Ещё советы" disabled={locked} align="left" onPress={() => owner.nextSentPage()} />
      ) : null}
    </View>
  </View>;
}

/** Inline received advice for a single hub game card — same owner, no second fetch. */
export function MyGameRecommendationAttached({
  gameId,
  items,
}: {
  gameId: string;
  items: readonly GameRecommendation[];
}) {
  const owner = nativeAuth.myGameRecommendations;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  if (!items.length) return null;
  const locked = !!state.command || !!state.outstandingWarning;
  return <View style={{ gap: 8 }} accessibilityLabel={`Советы к игре ${gameId}`}>
    {items.map(item => {
      const acting = state.command?.packet.recommendationId === item.id;
      return <View key={item.id} style={{ gap: 4 }}>
        <Label style={{ fontWeight: '600' }}>Совет друга</Label>
        <Label>От {item.peer.displayName}</Label>
        <OutlineButton
          title={acting && state.command?.status === 'sending' ? 'Скрываем…' : 'Скрыть'}
          disabled={locked}
          align="left"
          onPress={() => { void owner.hide(item); }}
        />
      </View>;
    })}
  </View>;
}
