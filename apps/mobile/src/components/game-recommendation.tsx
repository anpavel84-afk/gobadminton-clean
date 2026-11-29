import { useCallback, useEffect, useRef, useSyncExternalStore, type ComponentRef } from 'react';
import { AccessibilityInfo, AppState, findNodeHandle, Modal, Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { nativeAuth } from '../auth-runtime.ts';
import { gamePath } from '../native-auth-protocol.ts';
import {
  RECOMMENDATION_UNKNOWN_NOTICE, formatRecommendationWhen, isRecommendableGame,
} from '../game-recommendations.ts';
import type { RecommendationUnknownBind, RecommendationWarningBind } from '../game-recommendations-coordinator.ts';
import { colors } from '../theme.ts';
import {
  Label, Loading, OutlineButton, Page, PrimaryButton, TextButton, styles, iosModalOrientations,
} from './ui.tsx';

type Trigger = ComponentRef<typeof Pressable>;

function SoftTextButton({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.textButton, { opacity: disabled ? 0.5 : 1 }, !disabled && pressed && { backgroundColor: colors.paper }]}>
    <Label style={{ color: colors.ink, textAlign: 'center' }}>{title}</Label>
  </Pressable>;
}

/**
 * Accepted-web «Посоветовать другу» on native public game detail.
 * Advice ≠ invitation/seat; never auto-sends; UNKNOWN uses friendships-style unlock.
 */
export function NativeGameRecommendation({
  gameId,
  status,
  visibility,
  startsAt,
}: {
  gameId: string;
  status: string;
  visibility: string;
  startsAt: string;
}) {
  const auth = useAuth();
  const router = useRouter();
  const owner = nativeAuth.gameRecommendations;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);

  const eligible = isRecommendableGame({ status, visibility, startsAt });
  const trigger = useRef<Trigger>(null);
  const focused = state.gameId === gameId;

  useFocusEffect(useCallback(() => {
    if (!eligible || !gameId) return;
    const release = owner.focus(gameId, { status, visibility, startsAt });
    owner.setForeground(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', next => {
      owner.setForeground(next === 'active');
    });
    return () => {
      sub.remove();
      release();
    };
  }, [
    owner, gameId, status, visibility, startsAt, eligible,
    state.actor?.actorId, state.actor?.sessionId, state.actor?.generation,
  ]));

  useEffect(() => {
    if (focused && state.pickerOpen && state.pickerStatus === 'loading') {
      void owner.loadFriends();
    }
  }, [
    owner, focused, state.pickerOpen, state.pickerStatus, state.friendsCursor,
    state.episode, state.actor?.actorId, state.actor?.sessionId, state.actor?.generation,
  ]);

  useEffect(() => {
    if (focused && state.sentStatus === 'loading') void owner.loadSent();
  }, [
    owner, focused, state.sentStatus, state.episode,
    state.actor?.actorId, state.actor?.sessionId, state.actor?.generation,
  ]);

  if (!eligible) return null;
  if (!focused) return null;

  const locked = !!state.command || !!state.outstandingWarning;
  const sending = state.command?.status === 'sending';

  function openPicker() {
    if (auth.status !== 'authenticated') {
      router.push({ pathname: '/profile', params: { returnTo: gamePath(gameId) ?? '' } });
      return;
    }
    owner.openPicker();
  }

  const unknownBind = (): RecommendationUnknownBind | null => {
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

  const warningBind = (): RecommendationWarningBind | null => {
    if (!state.outstandingWarning || !state.actor) return null;
    return {
      actor: { ...state.actor },
      warning: state.outstandingWarning,
      episode: state.episode,
      foreground: state.foreground,
      authority: state.authority,
    };
  };

  return <View style={{ gap: 8 }} accessibilityLabel="Посоветовать другу">
    <OutlineButton
      title="Посоветовать другу"
      align="center"
      disabled={sending}
      onPress={openPicker}
    />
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
      <View style={{ gap: 8 }} accessibilityLabel="Неподтверждённая отправка совета">
        <Label accessibilityLiveRegion="polite" accessibilityRole="status">
          {state.notice ?? RECOMMENDATION_UNKNOWN_NOTICE}
        </Label>
        <Label>Совет не резервирует место и не заменяет заявку или приглашение.</Label>
        <SoftTextButton title="Обновить свой список советов" onPress={() => {
          const bind = unknownBind();
          if (bind) owner.refreshUnknownSent(bind);
        }} />
        {state.sentStatus === 'loading' ? (
          <Label accessibilityLiveRegion="polite">Обновляем список ваших советов…</Label>
        ) : null}
        {state.sentStatus === 'guest' ? (
          <Label accessibilityLiveRegion="polite">Сессия больше не действует. Список советов скрыт.</Label>
        ) : null}
        {state.sentStatus === 'unavailable' ? (
          <Label accessibilityLiveRegion="polite">
            Список советов сейчас недоступен. Результат отправки по-прежнему неизвестен.
          </Label>
        ) : null}
        {state.sentStatus === 'error' ? (
          <Label accessibilityLiveRegion="polite">
            Не удалось загрузить список советов. Результат отправки по-прежнему неизвестен.
          </Label>
        ) : null}
        {state.sentStatus === 'empty' ? (
          <Label accessibilityLiveRegion="polite">
            В списке пока нет видимых советов. Это не подтверждает и не опровергает отправку.
          </Label>
        ) : null}
        {state.sentStatus === 'ready' ? (
          <View accessibilityLiveRegion="polite">
            <Label>
              {state.sentPreview.length
                ? `В списке видно советов: ${state.sentPreview.length}${state.sentHasMore ? ' (есть ещё)' : ''}. Отсутствие конкретной записи не опровергает отправку.`
                : 'На этой странице нет видимых записей, но список ещё не исчерпан. Это не опровергает отправку.'}
            </Label>
            {state.sentPreview.slice(0, 3).map(row => (
              <Label key={row.id}>
                {row.game.title} · {formatRecommendationWhen(row.game)} · для {row.peer.displayName}
              </Label>
            ))}
          </View>
        ) : null}
        <SoftTextButton title="Снять локальную блокировку" onPress={() => {
          const bind = unknownBind();
          if (bind) owner.unlockUnknown(bind);
        }} />
      </View>
    ) : null}
    {state.pickerOpen && auth.status === 'authenticated' ? (
      <Modal visible animationType="none" onRequestClose={() => owner.closePicker()}
        supportedOrientations={iosModalOrientations}
        onShow={() => {
          requestAnimationFrame(() => {
            const node = findNodeHandle(trigger.current);
            if (node) AccessibilityInfo.setAccessibilityFocus(node);
          });
        }}>
        <Page keyboard header={
          <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel="Отмена"
            disabled={sending} onPress={() => owner.closePicker()}
            style={({ pressed }) => [styles.textButton, pressed && { backgroundColor: colors.paper }, { opacity: sending ? 0.5 : 1 }]}>
            <Label style={{ color: colors.ink, textAlign: 'center' }}>Отмена</Label>
          </Pressable>
        }>
          <View accessibilityViewIsModal onAccessibilityEscape={() => { if (!sending) owner.closePicker(); }} style={{ gap: 16 }}>
            <Label accessibilityRole="header" style={styles.subtitle}>Посоветовать другу</Label>
            <Label>Выберите одного принятого друга. Совет не резервирует место и не заменяет заявку на участие.</Label>
            <Label>Это не внешняя ссылка «Поделиться» и не приглашение организатора.</Label>
            {state.notice && state.command?.status !== 'unknown' ? (
              <Label accessibilityLiveRegion="polite" accessibilityRole="alert">{state.notice}</Label>
            ) : null}
            {state.pickerStatus === 'loading' ? <Loading title="Загружаем друзей…" /> : null}
            {state.pickerStatus === 'guest' ? (
              <Label>Сессия больше не действует.</Label>
            ) : null}
            {state.pickerStatus === 'capability-off' || state.pickerStatus === 'unavailable' ? (
              <Label>Рекомендации сейчас недоступны. Попробуйте позже.</Label>
            ) : null}
            {state.pickerStatus === 'error' ? (
              <View style={{ gap: 8 }}>
                <Label accessibilityRole="alert">Не удалось загрузить друзей</Label>
                <TextButton title="Обновить список" onPress={() => owner.refreshFriends()} />
              </View>
            ) : null}
            {state.pickerStatus === 'empty' ? (
              <Label>Нет подходящих друзей. Нужен принятый взаимный контакт. Запрос можно отправить из профиля игрока.</Label>
            ) : null}
            {state.pickerStatus === 'ready' ? (
              <View style={{ gap: 12 }} accessibilityRole="radiogroup" accessibilityLabel="Друзья">
                {state.friends.map(friend => {
                  const selected = state.selectedFriendshipId === friend.friendshipId;
                  return <Pressable key={friend.friendshipId} accessibilityRole="radio"
                    accessibilityState={{ selected, disabled: locked }}
                    accessibilityLabel={friend.displayName}
                    disabled={locked}
                    onPress={() => owner.selectFriend(friend.friendshipId)}
                    style={({ pressed }) => [{
                      minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12,
                      borderWidth: 1, borderColor: selected ? colors.ink : colors.lineDark,
                      backgroundColor: pressed ? colors.paper : colors.card,
                      opacity: locked ? 0.5 : 1,
                    }]}>
                    <Label style={{ fontWeight: selected ? '700' : '500' }}>{friend.displayName}</Label>
                  </Pressable>;
                })}
                <PrimaryButton
                  title={sending ? 'Отправляем…' : 'Отправить совет'}
                  disabled={!state.selectedFriendshipId || locked}
                  onPress={() => void owner.send()}
                />
                {state.friendsNextCursor ? (
                  <OutlineButton title="Ещё друзья" disabled={locked} align="center"
                    onPress={() => owner.nextFriendsPage()} />
                ) : null}
              </View>
            ) : null}
          </View>
        </Page>
      </Modal>
    ) : null}
  </View>;
}
