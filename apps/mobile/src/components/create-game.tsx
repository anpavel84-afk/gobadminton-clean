import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentRef, ReactNode } from 'react';
import { AppState, Image, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import type { Pressable } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../auth.tsx';
import { nativeAuth } from '../auth-runtime.ts';
import { usePreferences } from '../state.tsx';
import { BackLink, Header, IosSheetSafeArea, Label, Loading, PrimaryButton, ScreenFrame, TextButton, styles } from './ui.tsx';
import { colors } from '../theme.ts';
import { ManagementCommand, ManagedTerms } from './game-management.tsx';
import { API_ORIGIN, publicApi } from '../public-api.ts';
import { useResource } from '../hooks.ts';
import { publicCoverPath } from '../media.ts';
import { venueCreatePath } from '../venues.ts';
import { createGameInstant } from '../presentation.ts';
import {
  CreateGameFormSections,
  CreateGameSheetHeader,
  LeftLink,
  OutlineButton,
  StepIndicator,
} from './create-game-controls.tsx';
import { NewVenuePanel } from './new-venue.tsx';
import { GAME_PHOTO_SELECTION_COPY } from '../game-cover.ts';
import type { AvatarDerivative } from '../profile-avatar.ts';
import { GamePhotoSelection } from './game-photo-selection.tsx';
import { InvitationChooser } from './invitation-chooser.tsx';
import type { InvitationOrigin } from '../invitation-authoring.ts';

export { GameField } from './create-game-controls.tsx';

function creationPhotoDataUri(bytes: Uint8Array, mime: string): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${globalThis.btoa(binary)}`;
}

export function CreateGame({ venueId, continuationToken }: { venueId?: string; continuationToken?: string }) {
  const auth = useAuth(), owner = auth.gameManagement, router = useRouter();
  const { preferences, hydrated } = usePreferences();
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  const actor = state.actor;
  const view = useRef(0);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [selecting, setSelecting] = useState(false);
  const [inviteContinuation,setInviteContinuation] = useState<{origin:InvitationOrigin;priorGameId:string|null}|null>(null);
  const [inviteOpen,setInviteOpen] = useState(false);
  const inviteFocus = useRef<ComponentRef<typeof Pressable> | null>(null);
  const [photoReady, setPhotoReady] = useState(true);
  const [hasConfirmedPhoto, setHasConfirmedPhoto] = useState(false);
  const [confirmedPreviewUri, setConfirmedPreviewUri] = useState<string | null>(null);
  // Blur/refocus fences local reads + create→cover→publish lease; AppState retires continuation (picker is local).
  // Bind to actor identity/session/generation only — not transient auth.status. Cold launch has no actor
  // yet (no bind); hydration/identity change rebinds while focused; same-session token refresh keeps
  // the lease and accepted photo. Cleanup still runs on real departure / identity change.
  const newVenue = nativeAuth.newVenue;
  const newVenueState = useSyncExternalStore(newVenue.subscribe, newVenue.getSnapshot, newVenue.getSnapshot);
  useFocusEffect(useCallback(() => {
    if (!actor) return;
    if (continuationToken && !venueId && AppState.currentState==='active') {
      setInviteContinuation(nativeAuth.invitationAuthoring.claimCreateContinuation(continuationToken));setInviteOpen(false);
    }
    view.current++;
    setSelecting(false);
    const release = owner.bindCreationView();
    const releaseNewVenue = newVenue.bindView();
    owner.setCreationForeground(AppState.currentState === 'active');
    newVenue.setForeground(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', next => {
      const active = next === 'active';
      owner.setCreationForeground(active);
      newVenue.setForeground(active);
      if (!active && continuationToken) {nativeAuth.invitationAuthoring.retireCreateContinuation(continuationToken);setInviteContinuation(null);setInviteOpen(false);}
    });
    return () => {
      sub.remove();
      if (continuationToken) nativeAuth.invitationAuthoring.retireCreateContinuation(continuationToken);
      setInviteContinuation(null);setInviteOpen(false);
      release();
      releaseNewVenue();
      view.current++;
      // Real route departure — sync React flags with coordinator photo retirement (not preview↔edit).
      setHasConfirmedPhoto(false);
      setConfirmedPreviewUri(null);
      setPhotoReady(true);
    };
  }, [owner, continuationToken, venueId, actor?.actorId, actor?.sessionId, actor?.generation]));
  const [selectedIntent, setSelected] = useState<string | null>(null), [attemptedIntent, setAttempted] = useState<string | null>(null);
  const selectionKey = `${venueId}:${actor?.actorId}:${actor?.sessionId}:${actor?.generation}`;
  const selected = selectedIntent === selectionKey, attempted = attemptedIntent === selectionKey;
  const venueTask = useCallback((signal: AbortSignal) => venueId ? publicApi.venue(venueId, signal) : Promise.resolve(null), [venueId]);
  const { state: venueState, retry: retryVenue } = useResource(`create-venue:${venueId ?? ''}`, venueTask);
  const citiesTask = useCallback((signal: AbortSignal) => publicApi.cities(signal), []);
  const { state: citiesState } = useResource('create-game-cities', citiesTask);
  const returnTo = venueId ? venueCreatePath(venueId) ?? '/games/create' : '/games/create';
  const contextCity = venueId ? venueState.data?.cityId ?? state.cityId : preferences.cityId;
  const sheet = Boolean(venueId);
  const closeSheet = () => { if (router.canGoBack()) router.back(); else router.replace('/games/map'); };
  const selectVenue = async () => {
    const venue = venueState.data;
    if (!venue || selecting) return;
    setSelecting(true);
    setAttempted(selectionKey);
    const actorAtPress = owner.getSnapshot().actor, viewAtPress = view.current;
    const current = () => view.current === viewAtPress && owner.getSnapshot().actor === actorAtPress;
    if (await owner.selectVenue(venue, current) && current()) setSelected(selectionKey);
    if (view.current === viewAtPress) setSelecting(false);
  };
  const continueOrdinaryForm = () => {
    view.current++; setSelecting(false);
    owner.continueOrdinaryForm(preferences.cityId);
    router.push('/games/create');
  };
  const reloadContext = () => venueId ? void selectVenue() : void owner.loadContext(preferences.cityId);
  useEffect(() => { if (!venueId && auth.status === 'authenticated' && hydrated) void owner.mountOrdinaryForm(preferences.cityId); }, [owner, auth.status, actor?.actorId, actor?.sessionId, actor?.generation, hydrated, preferences.cityId, venueId]);
  const f = state.form;
  // Auto-select after the mountedCreateGame harness slice so lifecycle tests keep calling selectVenue explicitly.
  useEffect(() => {
    if (!venueId || selected || attempted || selecting || state.created || state.creationReference) return;
    if (venueState.status !== 'ready' || !venueState.data) return;
    void selectVenue();
  // selectVenue closes over the latest fence; venue readiness + selection key drive the one-shot.
  }, [venueId, venueState.status, venueState.data, selected, attempted, selecting, state.created, state.creationReference, selectionKey]);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  // formSheet detent 0.9 in app/_layout.tsx → sheet top is 10% of the window; RN KAV needs that as keyboardVerticalOffset.
  const sheetKeyboardOffset = sheet && Platform.OS === 'ios' ? windowHeight * 0.1 : undefined;
  const active = auth.status === 'authenticated' && state.actor?.actorId === auth.me?.id;
  const blocked = ['sending','unknown'].includes(state.command?.status ?? '');
  const sheetVenue = venueState.data ?? state.venues.find(v => v.id === (venueId || f.venueId));
  // Read only the current selection; a new city or venue retires the preceding detail response.
  const selectedCoverTask = useCallback((signal: AbortSignal) =>
    f.venueId && state.cityId ? publicApi.venue(f.venueId, signal) : Promise.resolve(null), [f.venueId, state.cityId]);
  const { state: selectedCoverState } = useResource(`create-selected-cover:${state.cityId ?? ''}:${f.venueId}`, selectedCoverTask);
  const routeCover = venueState.data?.id === f.venueId && venueState.data.cityId === state.cityId ? venueState.data : undefined;
  const selectedCover = routeCover ?? selectedCoverState.data;
  const coverPath = selectedCover?.id === f.venueId && selectedCover.cityId === state.cityId
    ? publicCoverPath(selectedCover.mainImage, 'venue') : null;
  const coverUrl = coverPath ? `${API_ORIGIN}${coverPath}` : null;
  const timezone = state.venues.find(v => v.id === f.venueId)?.timezone ?? sheetVenue?.timezone ?? state.venues[0]?.timezone ?? null;
  const captureDateTimeEdit = () => {
    const lease = owner.captureCreationActionLease();
    const original = owner.getSnapshot();
    if (!lease || original.form !== f || original.context !== 'ready' || original.preview || original.created || original.creationReference || ['sending', 'unknown'].includes(original.command?.status ?? '')) return null;
    return () => {
      const current = owner.getSnapshot();
      const currentZone = current.venues.find(v => v.id === current.form.venueId)?.timezone ?? sheetVenue?.timezone ?? current.venues[0]?.timezone ?? null;
      return owner.creationActionLive(lease) && current.form === original.form && current.cityId === original.cityId && currentZone === timezone && current.context === 'ready' && !current.preview && !current.created && !current.creationReference && !['sending', 'unknown'].includes(current.command?.status ?? '');
    };
  };
  const cityTimezone = timezone
    ?? (state.cityId && citiesState.data
      ? citiesState.data.find(c => c.id === state.cityId)?.defaultTimezone ?? null
      : null);
  const awaitingVenue = Boolean(venueId && !selected && !attempted && !state.created && !state.creationReference);
  useEffect(() => {
    // City/actor fence — same key on remount must not break held UNKNOWN recovery.
    newVenue.bumpContext(
      `${state.cityId ?? ''}:${actor?.actorId ?? ''}:${actor?.sessionId ?? ''}:${actor?.generation ?? ''}`,
    );
  }, [newVenue, state.cityId, actor?.actorId, actor?.sessionId, actor?.generation]);
  const openNewVenue = () => {
    if (!state.cityId || !cityTimezone || blocked || state.preview || state.created || state.creationReference) return;
    newVenue.open({ cityId: state.cityId, timezone: cityTimezone });
  };
  const contactAlert = state.notice && !f.contact.trim()
    ? 'Укажите публичный контакт для этой игры.'
    : null;
  const previewTerms = state.preview?.settlement.terms.trim() ?? '';
  const termsLabel = state.preview?.activityKind === 'regular' ? 'Условия площадки: ' : 'Оплата тренеру: ';
  // continueOrdinaryForm remains for the mounted lifecycle harness (explicit Continue CTA removed from UI).
  void continueOrdinaryForm;

  const frame = (body: ReactNode, opts?: { footer?: ReactNode }) => <ScreenFrame keyboard header={sheet ? undefined : <Header />} keyboardVerticalOffset={sheetKeyboardOffset}>
    {sheet && <CreateGameSheetHeader
      name={sheetVenue?.name ?? 'Площадка'}
      address={sheetVenue?.address ?? ''}
      onBack={closeSheet}
      onClose={closeSheet}
    />}
    <ScrollView ref={scrollRef} nestedScrollEnabled={sheet && Platform.OS === 'android'} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ flexGrow: 1, paddingTop: 16, paddingBottom: (opts?.footer ? 16 : insets.bottom + 24), paddingHorizontal: 16, gap: 16 }}>
      {!sheet && <BackLink title="← Все игры" onPress={() => router.canGoBack() ? router.back() : router.replace('/games')} />}
      {body}
    </ScrollView>
    {opts?.footer}
  </ScreenFrame>;
  const shell = (body: ReactNode, opts?: { footer?: ReactNode }) => sheet ? <IosSheetSafeArea>{frame(body, opts)}</IosSheetSafeArea> : frame(body, opts);

  const photoScopeKey = `${actor?.actorId ?? ''}:${actor?.sessionId ?? ''}:${actor?.generation ?? ''}:${view.current}`;
  useEffect(() => {
    // Actor/session reset, view departure, or newCreation clears coordinator photo — keep React flags honest.
    if (!owner.hasCreationPhoto()) {
      setHasConfirmedPhoto(false);
      setConfirmedPreviewUri(null);
    }
  }, [owner, actor?.actorId, actor?.sessionId, actor?.generation, state.created, state.creationReference, state.preview]);
  const onPhotoChange = useCallback((derivative: AvatarDerivative | null) => {
    owner.setCreationPhoto(derivative);
    setHasConfirmedPhoto(!!derivative);
    setConfirmedPreviewUri(derivative
      ? creationPhotoDataUri(derivative.bytes, derivative.mime)
      : null);
  }, [owner]);
  const onPhotoReady = useCallback((ready: boolean) => {
    setPhotoReady(ready);
  }, []);
  const formFooter = <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.card }}>
    <OutlineButton title="Отмена" onPress={() => sheet ? closeSheet() : (router.canGoBack() ? router.back() : router.replace('/games'))} />
    <View style={{ flex: 1 }}><PrimaryButton title="Далее — к созданию" disabled={!photoReady || blocked} onPress={() => { if (photoReady) owner.preview(); }} /></View>
  </View>;
  const showFormFooter = active && auth.status !== 'hydrating' && !(blocked && state.command) && !awaitingVenue
    && state.context === 'ready' && !state.created && !state.creationReference && !state.preview;

  return shell(auth.status === 'hydrating' ? <Loading title="Проверяем сессию…" /> : !active ? <><Label>Войдите, чтобы создать игру.</Label><PrimaryButton title="Войти" onPress={() => void auth.signIn(returnTo)} /></>
    : blocked && state.command ? <>
      <Label>Сначала проверьте результат прежнего действия. Проверка повторит только его; следующее действие не выполнится автоматически.</Label>
      {state.command.packet.kind === 'create' && <>
        <Label>{state.command.packet.body.title || 'Игра'} · {createGameInstant(state.command.packet.body.startsAt, state.command.packet.body.timezone)} · {state.command.packet.body.timezone}</Label>
        <Label>Вместимость: {state.command.packet.body.capacity} · Публичный контакт: {state.command.packet.body.hostPublicContact}</Label>
        <Label>{state.command.packet.body.settlement.terms}</Label>
      </>}
      <ManagementCommand />
      {state.creationReference && <TextButton title="Открыть сводку созданной игры" onPress={() => router.push({ pathname: '/games/manage/[id]', params: { id: state.creationReference!.id } })} />}
    </> : awaitingVenue ? <>
      {(venueState.status === 'loading' || venueState.status === 'idle' || selecting) && <Loading title="Проверяем площадку…" />}
      {venueState.status === 'error' && <><Label>Не удалось проверить площадку. Прежняя форма сохранена.</Label><TextButton title="Повторить проверку площадки" onPress={retryVenue} /></>}
    </> : state.context === 'setup' ? <>
      <Label>Для создания и публикации игры нужен заполненный профиль с именем и городом. Город формы выбирается вручную или по явно выбранной площадке.</Label>
      {(!state.profile?.cityId || !state.profile?.displayName.trim()) && <>
        <Label>Обязательный следующий шаг — заполнить имя и город в профиле.</Label>
        <TextButton title="Заполнить имя и город" onPress={() => router.push({ pathname: '/profile', params: { returnTo } })} />
      </>}
      <TextButton title="Выбрать город поиска" onPress={() => router.push('/city')} />
      <TextButton title="Обновить проверку профиля" onPress={reloadContext} />
      {state.creationReference && <TextButton title="Открыть сводку созданной игры" onPress={() => router.push({ pathname: '/games/manage/[id]', params: { id: state.creationReference!.id } })} />}
    </> : state.created ? <>
      <Label style={styles.subtitle}>{state.created.status === 'published' ? 'Игра опубликована' : 'Черновик создан'}</Label>
      <ManagedTerms game={state.created} />
      <Label>{state.created.activityKind === 'regular' ? 'Создатель обычной игры занимает место по правилам сервиса.' : 'Тренер не занимает место участника автоматически.'}</Label>
      <ManagementCommand />
      {state.created.status === 'published' && inviteContinuation && state.created.id !== inviteContinuation.priorGameId && state.creationReference?.id === state.created.id && <>
        <Label>Вернитесь к приглашению: отправьте его выбранному игроку в только что созданную игру.</Label>
        <OutlineButton focusRef={inviteFocus} title="Пригласить выбранного игрока" onPress={() => {if(continuationToken && nativeAuth.invitationAuthoring.bindContinuationGame(continuationToken,owner.getSnapshot())) setInviteOpen(true);}} />
        <InvitationChooser origin={inviteContinuation.origin} visible={inviteOpen} onClose={() => setInviteOpen(false)} returnFocusRef={inviteFocus} preferredGameId={state.created.id} />
      </>}
      {state.created.status === 'draft' && !blocked && !owner.creationCoverBlocksPublish(state.created.id) && <PrimaryButton title="Опубликовать черновик"
        onPress={() => {
          if (owner.creationCoverBlocksPublish(state.created!.id)) return;
          void owner.publishDraft(state.created!.id);
        }} />}
      {state.created.status === 'draft' && owner.creationCoverBlocksPublish(state.created.id) && (
        <TextButton title="Открыть сводку — фото и публикация" onPress={() => router.push({ pathname: '/games/manage/[id]', params: { id: state.created!.id } })} />
      )}
      {state.created.status === 'published' && !blocked && <TextButton title="Создать ещё игру" onPress={() => {
        setHasConfirmedPhoto(false);
        setConfirmedPreviewUri(null);
        setPhotoReady(true);
        const preserve=!!continuationToken && !!inviteContinuation && nativeAuth.invitationAuthoring.mayContinueFromPriorGame(continuationToken,owner.getSnapshot());
        if (!preserve) {
          if (continuationToken) nativeAuth.invitationAuthoring.retireCreateContinuation(continuationToken);
          setInviteContinuation(null);setInviteOpen(false);
        }
        void owner.newCreation(contextCity);
      }} />}
      <TextButton title="Открыть сводку" onPress={() => router.push({ pathname: '/games/manage/[id]', params: { id: state.created!.id } })} />
    </> : state.creationReference ? <>
      <Label>Игра уже создана. Сначала проверьте её сводку; повторное создание недоступно.</Label>
      <TextButton title="Открыть сводку созданной игры" onPress={() => router.push({ pathname: '/games/manage/[id]', params: { id: state.creationReference!.id } })} />
    </> : state.context === 'loading' || state.context === 'idle' ? <Loading title="Проверяем профиль и площадки…" />
    : state.context === 'error' ? <><Label>Не удалось проверить профиль, настройки или каталог площадок.</Label><TextButton title="Повторить" onPress={reloadContext} /></>
    : <>
      {/* Form stays mounted under preview so GamePhotoSelection keeps crop/confirm across preview↔edit. */}
      <View style={state.preview ? { display: 'none' } : undefined} collapsable={false}>
        <StepIndicator step={1} />
        <Label accessibilityRole="header" style={[styles.title, { textAlign: 'left' }]}>Создать игру</Label>
        <CreateGameFormSections
          form={f}
          venues={state.venues}
          trainer={Boolean(state.trainer)}
          timezone={timezone}
          captureDateTimeEdit={captureDateTimeEdit}
          coverUrl={coverUrl}
          onUpdate={patch => owner.update(patch)}
          onOpenCity={() => router.push('/city')}
          contactAlert={contactAlert}
          onContactAlertLayout={anchor => {
            const content = scrollRef.current?.getInnerViewRef?.();
            if (content) anchor.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true }), () => undefined);
          }}
          photoSlot={<GamePhotoSelection
            scopeKey={photoScopeKey}
            disabled={blocked}
            onChange={onPhotoChange}
            onReady={onPhotoReady}
          />}
          onAddVenue={cityTimezone && state.cityId ? openNewVenue : undefined}
          newVenueOpen={newVenueState.mode !== 'idle' || !!newVenueState.command}
          newVenueSlot={<NewVenuePanel disabled={blocked} />}
        />
        {state.notice && !state.preview && <Label accessibilityRole="alert" onLayout={e => {
          // Empty-contact path scrolls to the field-level alert; do not steal that with the bottom notice.
          if (contactAlert) return;
          scrollRef.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - 24), animated: true });
        }}>{state.notice}</Label>}
      </View>
      {state.preview ? <>
        <StepIndicator step={2} />
        <Label accessibilityRole="header" style={[styles.subtitle, { textAlign: 'left' }]}>Проверка перед созданием</Label>
        <Label style={{ textAlign: 'left' }}>Проверьте данные. Игра появится после нажатия «Создать игру».</Label>
        <View style={[styles.card, { gap: 12 }]}>
          <Label style={{ textAlign: 'left', fontWeight: '700' }}>{state.preview.title || (state.preview.activityKind === 'regular' ? 'Игра' : 'Игра с тренером')}</Label>
          <Label style={{ textAlign: 'left' }}>{state.venues.find(v => v.id === state.preview!.venueId)?.name}</Label>
          <Label style={{ textAlign: 'left' }}>{createGameInstant(state.preview.startsAt, state.preview.timezone)} · {state.preview.timezone}</Label>
          <Label style={{ textAlign: 'left' }}>Длительность: {f.duration} мин · Количество мест: {state.preview.capacity}</Label>
          <Label style={{ textAlign: 'left' }}>{({ doubles: 'Парная игра', singles: 'Одиночная игра', mixed: 'Микст' })[f.format]} · Уровни игроков: от {f.lower.toFixed(1)} до {f.upper.toFixed(1)}</Label>
          <Label style={{ textAlign: 'left' }}>{f.visibility === 'public' ? 'В поиске' : 'Только по ссылке'}</Label>
          <Label style={{ textAlign: 'left' }}>Публичный контакт: {state.preview.hostPublicContact}</Label>
          {!!previewTerms && <Label style={{ textAlign: 'left' }}>{`${termsLabel}${previewTerms}`}</Label>}
          {!!state.preview.trainingDescription && <Label style={{ textAlign: 'left' }}>{state.preview.trainingDescription}</Label>}
          {(hasConfirmedPhoto || owner.hasCreationPhoto()) && confirmedPreviewUri ? (
            <View accessibilityLabel="Предпросмотр выбранного фото игры" style={{ gap: 8 }}>
              <Label style={{ textAlign: 'left' }}>{GAME_PHOTO_SELECTION_COPY.previewSelected}</Label>
              <View style={{ width: '100%', aspectRatio: 3, overflow: 'hidden', borderRadius: 12 }}>
                <Image source={{ uri: confirmedPreviewUri }} style={{ width: '100%', height: '100%' }} resizeMode="cover"
                  accessibilityLabel="Выбранное фото этой игры" />
              </View>
            </View>
          ) : (
            <Label style={{ textAlign: 'left' }}>{GAME_PHOTO_SELECTION_COPY.previewOmitted}</Label>
          )}
        </View>
        <ManagementCommand />
        <LeftLink title="Назад к редактированию" onPress={owner.edit} />
        <PrimaryButton title="Создать игру" disabled={blocked || !photoReady} onPress={() => {
          if (!photoReady) return;
          void owner.publishPreview();
        }} />
      </> : null}
    </>, showFormFooter ? { footer: formFooter } : undefined);
}
