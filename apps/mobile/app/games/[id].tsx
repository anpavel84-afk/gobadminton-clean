import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../../src/auth.tsx';
import { gamePath } from '../../src/native-auth-protocol.ts';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useResource } from '../../src/hooks.ts';
import { publicApi } from '../../src/public-api.ts';
import { GameShare, PublicGameMedia } from '../../src/components/game-card.tsx';
import {
  GameDetailRoleLane,
  GameDetailRoleReputation,
} from '../../src/components/game-role-reputation.tsx';
import { canShareGame, deadline, formatLabel, gameTime, levelLabel, settlementLabel, statusLabel } from '../../src/presentation.ts';
import { canApply, dominantParticipation, participationLabels } from '../../src/participation.ts';
import { GameChatEntryPanel } from '../../src/components/game-chat-entry.tsx';
import { NativeGameComments } from '../../src/components/game-comments.tsx';
import { NativeGameRecommendation } from '../../src/components/game-recommendation.tsx';
import { GameCourtBookingPanel } from '../../src/components/game-court-booking.tsx';
import { GameVenueCommunitySummaryPanel } from '../../src/components/game-venue-community-summary.tsx';
import { PrivateGameVenueContactsPanel } from '../../src/components/private-game-venue-contacts.tsx';
import { BackLink, ErrorState, Header, Label, Loading, Page, PrimaryButton, TextButton, styles } from '../../src/components/ui.tsx';

export default function PublicGameDetails() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const auth = useAuth();
  const task = useCallback((signal: AbortSignal) => publicApi.game(id, signal), [id]);
  // Session establishment rereads public conditions even if this route stays mounted.
  const { state, retry } = useResource(`game:${id}:${auth.me?.session.id ?? 'public'}`, task);
  const privateSnapshot = useSyncExternalStore(auth.participation.subscribe, auth.participation.getSnapshot, auth.participation.getSnapshot);
  const actor = auth.me?.id, session = auth.me?.session.id;
  const authenticated = auth.status === 'authenticated';
  useEffect(() => {
    if (authenticated) void auth.participation.loadDetail(id);
  }, [auth.participation, id, actor, session, authenticated]);
  const gameRead = authenticated && privateSnapshot.actor?.actorId === actor && privateSnapshot.actor?.sessionId === session
    ? privateSnapshot.games[id] : undefined;
  const game = authenticated ? gameRead?.status === 'ready' ? gameRead.game : undefined : state.data;
  const loading = authenticated ? !gameRead || gameRead.status === 'loading' : state.status === 'loading';
  const error = authenticated ? gameRead?.status === 'error' : state.status === 'error';
  const retryDetail = authenticated ? () => void auth.participation.loadDetail(id) : retry;
  const format = game ? formatLabel(game.formatKey) : null;
  // This route never depends on story completion or city lookup.
  return <Page keyboard header={<Header />}>
    <BackLink title="← Все игры" onPress={() => { if (router.canGoBack()) router.back(); else router.replace('/games'); }} />
    {loading && <Loading title="Загружаем условия игры…" />}
    {error && <ErrorState error={authenticated ? gameRead?.error : state.error} retry={retryDetail} />}
    {game && game.id === id && <GameDetailRoleReputation game={game} canWrite={false}>
      <Label accessibilityRole="header" style={styles.title}>{game.title}</Label>
      <Label>{statusLabel(game)}</Label>
      {canShareGame(game)
        ? <GameShare key={game.id} gameId={game.id} title="Поделиться" />
        : null}
      <NativeGameRecommendation
        gameId={game.id}
        status={game.status}
        visibility={game.visibility}
        startsAt={game.startsAt}
      />
      <PublicGameMedia key={game.id} game={game} />
      <View style={styles.card}>
        <Label accessibilityRole="header" style={styles.subtitle}>Когда и где</Label>
        <Label>{gameTime(game)}</Label>
        <TextButton title={game.venue.name} onPress={() => router.push({ pathname: '/venues/[id]', params: { id: game.venue.id, from: 'game' } })} />
        <Label>{game.venue.address}</Label>
        <Label>Заявки до: {deadline(game)} ({game.timezone})</Label>
      </View>
      <View style={styles.card}>
        <Label accessibilityRole="header" style={styles.subtitle}>Условия</Label>
        {format && <Label>Формат: {format}</Label>}
        <Label>Уровни: {levelLabel(game.levelRule)}</Label>
        <Label>Вместимость: {game.capacity}</Label>
        <Label>Подтверждено в приложении: {game.confirmedCount}</Label>
        <Label>Зарезервировано вне приложения: {game.externalReservedCount}</Label>
        <Label>Свободных мест по данным сервера: {game.availablePlaces}</Label>
        <Label>{settlementLabel(game)}</Label>
        <Label>{game.settlement.terms || 'Дополнительные условия расчётов не указаны.'}</Label>
        <Label>Расчёты проходят вне приложения.</Label>
        {game.activityKind === 'trainer_led' && <Label>{game.trainer ? `Тренер: ${game.trainer.displayName}` : 'Занятие с тренером'}</Label>}
        {game.activityKind === 'trainer_led' && game.trainer ? <GameDetailRoleLane role="training" /> : null}
        {game.trainingDescription && <Label>{game.trainingDescription}</Label>}
      </View>
      <View style={styles.card}>
        <Label accessibilityRole="header" style={styles.subtitle}>Организатор</Label>
        <Label>{game.organizer.displayName}</Label>
        <Label selectable>{game.organizer.publicContact || 'Публичный контакт не указан.'}</Label>
        <GameDetailRoleLane role="organization" />
      </View>
      <ParticipationArea gameId={game.id} />
      {authenticated ? <GameVenueCommunitySummaryPanel venueId={game.venue.id} /> : null}
      {authenticated ? <PrivateGameVenueContactsPanel gameId={game.id} venueId={game.venue.id} /> : null}
      {authenticated ? <GameCourtBookingPanel gameId={game.id} proof="detail" /> : null}
      {authenticated
        ? <GameChatEntryPanel gameId={game.id} status={game.status} endsAt={game.endsAt} />
        : null}
      {game.status === 'published' && game.visibility === 'public'
        ? <NativeGameComments gameId={game.id} />
        : null}
    </GameDetailRoleReputation>}
  </Page>;
}

function ParticipationArea({ gameId }: { gameId: string }) {
  const auth = useAuth(), router = useRouter(), coordinator = auth.participation;
  const snapshot = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot, coordinator.getSnapshot);
  const session = auth.me?.session.id;
  const detail = snapshot.actor?.actorId === auth.me?.id && snapshot.actor?.sessionId === session ? snapshot.details[gameId] : undefined;
  const own = dominantParticipation(detail?.parts ?? []), command = detail?.command;
  const locked = command?.state === 'sending' || command?.state === 'unknown';
  return <View style={styles.card}>
    <Label accessibilityRole="header" style={styles.subtitle}>Заявка и участие</Label>
    <Label>Заявка ожидает решения организатора и не гарантирует место. Только подтверждённое участие занимает место.</Label>
    {auth.status === 'hydrating' ? <Loading title="Проверяем сессию…" /> : auth.status !== 'authenticated'
      ? <><Label>Войдите, чтобы увидеть свои заявки. После входа проверьте актуальные условия и отправьте заявку отдельным действием.</Label>
        <TextButton title="Войти и вернуться к этой игре" onPress={() => router.push({ pathname: '/profile', params: { returnTo: gamePath(gameId) ?? '' } })} /></>
      : <>
        {command?.state === 'sending' && <Label accessibilityLiveRegion="polite">Отправляем выбранное действие…</Label>}
        {command?.state === 'unknown' && <Label accessibilityLiveRegion="polite">Ответ не подтверждён. Повторная отправка заблокирована. Проверяем игру и ваши заявки; если результат ещё не виден, состояние остаётся неизвестным.</Label>}
        {command?.state === 'rejected' && <Label accessibilityLiveRegion="polite">Изменение не принято. Проверьте обновлённые условия и текущий статус перед новым подтверждением.</Label>}
        {command?.state === 'settled' && command.result && <Label accessibilityLiveRegion="polite">По данным сервера: {participationLabels[command.result.status]}.</Label>}
        {(!detail || detail.status === 'loading') && <Loading title="Проверяем игру и все ваши заявки…" />}
        {detail?.status === 'error' && <><Label>Не удалось проверить все данные. Отсутствие заявки не подтверждено.</Label>
          <TextButton title="Повторить проверку" onPress={() => void coordinator.loadDetail(gameId)} /></>}
        {detail?.status === 'ready' && detail.game && <>
          <Label>Свободных мест сейчас: {detail.game.availablePlaces}. Заявки до: {deadline(detail.game)}.</Label>
          {detail.parts.length ? detail.parts.map(part => <Label key={part.id}>{participationLabels[part.status]}</Label>) : <Label>Ваших заявок на эту игру нет.</Label>}
          {!locked && !detail.review && <>
            {(!own || !['pending', 'confirmed'].includes(own.status)) && <PrimaryButton title="Подать заявку" disabled={!canApply(detail.game)} onPress={() => coordinator.review(gameId, 'request')} />}
            {own && ['pending', 'confirmed'].includes(own.status) && <TextButton title={own.status === 'pending' ? 'Отозвать заявку' : 'Отказаться от участия'} onPress={() => coordinator.review(gameId, 'withdraw')} />}
            {!canApply(detail.game) && !own && <Label>Сейчас подать заявку нельзя: проверьте статус, срок и наличие мест.</Label>}
          </>}
          {!locked && detail.review && <>
            <Label>{detail.review === 'request' ? 'Отправить заявку на текущих условиях? Подтверждение организатора потребуется отдельно.'
              : own?.status === 'confirmed' ? 'Отказаться от подтверждённого участия? Ваше место освободится.' : 'Отозвать ожидающую заявку?'}</Label>
            <PrimaryButton title={detail.review === 'request' ? 'Подтвердить отправку заявки' : 'Подтвердить отказ / отзыв'}
              disabled={detail.review === 'request' ? !canApply(detail.game) || !!own && ['pending', 'confirmed'].includes(own.status) : !own || !['pending', 'confirmed'].includes(own.status)} onPress={() => void coordinator.confirm(gameId)} />
            <TextButton title="Отмена" onPress={() => coordinator.review(gameId)} />
          </>}
        </>}
        <TextButton title="Обновить условия и статус" onPress={() => void coordinator.loadDetail(gameId)} />
        <TextButton title="Мои игры" onPress={() => router.push('/my-games')} />
      </>}
  </View>;
}
