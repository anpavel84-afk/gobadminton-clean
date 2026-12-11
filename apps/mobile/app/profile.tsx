import { NotificationPreferencesCard } from '../src/components/notification-preferences.tsx';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth.tsx';
import { usePreferences } from '../src/state.tsx';
import { OwnProfileCard } from '../src/components/own-profile.tsx';
import { GameContactPreferenceCard } from '../src/components/game-contact-preference.tsx';
import { OwnUpcomingGames } from '../src/components/own-upcoming-games.tsx';
import { OwnVenueReviewsEntry, OwnVenueReviewsHost } from '../src/components/own-venue-reviews.tsx';
import { ProfileEditor } from '../src/components/profile-editor.tsx';
import { canonicalReturnPath } from '../src/native-auth-protocol.ts';
import { bindIosBack } from '../src/ios-back.ts';
import { colors } from '../src/theme.ts';
import { Header, Label, Loading, ScreenFrame as Page, TextButton, styles } from '../src/components/ui.tsx';

const providerNames: Record<string, string> = { vk: 'VK', yandex: 'Яндекс', email: 'Email' };
const providerLabel = (method: string) => providerNames[method] ?? 'Другой подключённый способ';
const useIosBack = bindIosBack(Platform.OS, usePreventRemove);

function ProfileHardwareBack({ editing, onClose }: { editing: boolean; onClose: () => void }) {
  useFocusEffect(useCallback(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (editing) {
        onClose();
        return true;
      }
      return false;
    });
    return () => back.remove();
  }, [editing, onClose]));
  return null;
}

function ProfileIosBack({ editing, onClose }: { editing: boolean; onClose: () => void }) {
  useIosBack(editing, onClose);
  return null;
}

function ProfileScroll({ scrollRef, children }: {
  scrollRef: RefObject<ComponentRef<typeof ScrollView> | null>; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return <ScrollView
    ref={scrollRef}
    keyboardShouldPersistTaps="handled"
    keyboardDismissMode="on-drag"
    contentInsetAdjustmentBehavior="never"
    contentContainerStyle={{ flexGrow: 1, paddingTop: 16, paddingBottom: insets.bottom + 24, paddingHorizontal: 16, gap: 16 }}
  >
    {children}
  </ScrollView>;
}

export default function Profile() {
  const auth = useAuth(), router = useRouter();
  const { preferences } = usePreferences();
  const params = useLocalSearchParams<{ returnTo?: string | string[] }>();
  const requested = canonicalReturnPath(params.returnTo);
  const intent = requested?.startsWith('/games/') ? requested : auth.returnPath;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [emailAddress,setEmailAddress]=useState(''),[emailCode,setEmailCode]=useState('');
  const locked = useRef(false);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const settingsY = useRef(0);
  const scrollSettingsOnLayout = useRef(false);
  const { loadAuthMethods, retireAuthMethods, cancelDetach, cancelAttach, loadAttachMethods } = auth;
  useEffect(()=>{setEmailCode('');setEmailAddress('');},[auth.status,auth.me?.id,auth.me?.session.id]);
  useFocusEffect(useCallback(()=>()=>{setEmailCode('');setEmailAddress('');void auth.cancelEmailUnlink?.();void auth.cancelEmailLink?.();},[auth.cancelEmailLink,auth.cancelEmailUnlink]));
  useFocusEffect(useCallback(() => () => { void cancelDetach(); void cancelAttach?.(); }, [cancelDetach,cancelAttach]));
  useFocusEffect(useCallback(() => {
    if (!settingsOpen || auth.status !== 'authenticated') { retireAuthMethods(); return; }
    void loadAuthMethods().then(() => loadAttachMethods?.());
    return retireAuthMethods;
  }, [settingsOpen, auth.status, auth.me?.id, auth.me?.session.id, loadAuthMethods, retireAuthMethods, loadAttachMethods]));
  async function act(work: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true);
    try { await work(); } finally { locked.current = false; setBusy(false); }
  }
  function toggleSettings() {
    setSettingsOpen(open => {
      const next = !open;
      if (next) scrollSettingsOnLayout.current = true;
      else {setEmailCode('');setEmailAddress('');void auth.cancelEmailUnlink?.();void auth.cancelEmailLink?.();void cancelDetach();void cancelAttach?.();}
      return next;
    });
  }
  const notice = auth.notice === 'unavailable' ? 'Вход в приложение сейчас недоступен на сервере. Игра сохранена для возврата.'
    : auth.notice === 'storage' ? 'Не удалось безопасно прочитать или сохранить вход. Сессия не подтверждена; сохранённые данные не изменены автоматически.'
    : auth.notice === 'network' ? 'Не удалось подтвердить сессию. Проверьте соединение. Если ответ обмена или обновления потерян, нужен новый вход.'
    : auth.notice === 'remote-unconfirmed' ? 'Изменение сессий на сервере не подтверждено. При выходе локальная сессия очищена; серверный отзыв мог не завершиться.'
    : auth.notice === 'cancelled' ? 'Вход отменён. Можно вернуться к игре.'
    : auth.notice === 'signin' ? 'Сессия истекла или больше не подтверждена. Начните новый вход.' : null;
  async function returnToGame() {
    if (!intent) return;
    if (auth.status === 'authenticated') {
      if (intent === '/games/create') await auth.gameManagement.loadContext(preferences.cityId);
      else if (intent.startsWith('/games/manage/')) await auth.gameManagement.loadDetail(intent.slice('/games/manage/'.length));
    }
    router.replace(intent as '/games');
  }
  return <Page keyboard header={<Header />}>
    <ProfileHardwareBack editing={editing} onClose={() => setEditing(false)} />
    <ProfileIosBack editing={editing} onClose={() => setEditing(false)} />
    <ProfileScroll scrollRef={scrollRef}>
      <Label accessibilityRole="header" style={styles.title}>{auth.status === 'authenticated' && auth.me ? 'Мой профиль' : 'Профиль'}</Label>
      {auth.status === 'authenticated' && auth.me && <Label style={{ color: colors.secondary, fontSize: 15, lineHeight: 22 }}>Управляйте игровыми данными и тем, что видят другие.</Label>}
      {notice && <Label accessibilityLiveRegion="polite">{notice}</Label>}
      {auth.status === 'hydrating' && <Loading title="Проверяем сохранённую сессию…" />}
      {auth.status === 'signing-in' && <View style={styles.card}>
        <Label>Завершите вход в системном браузере. После перезапуска можно продолжить по исходной HTTPS-ссылке до истечения входа.</Label>
        <TextButton title="Отменить вход" onPress={() => void act(auth.cancel)} />
      </View>}
      {(auth.status === 'guest' || auth.status === 'unverifiable') && <View style={styles.card}>
        <Label>{auth.status === 'unverifiable' ? 'Сессия сейчас не подтверждена.' : 'Вы просматриваете игры как гость.'}</Label>
        <Label>Доступные способы входа определяет сервер. Вход откроется в системном браузере.</Label>
        {auth.signInUnavailable ? <Label accessibilityRole="alert">{auth.signInUnavailable}</Label>
          : !busy && auth.notice !== 'storage' && <TextButton title="Войти" onPress={() => void act(() => auth.signIn(intent))} />}
        {auth.status === 'unverifiable' && !busy && <TextButton title="Проверить соединение и сессию" onPress={() => void act(auth.validate)} />}
      </View>}
      {auth.status === 'authenticated' && auth.me && <>
        {!editing && <OwnProfileCard onEdit={() => setEditing(true)} onSettings={toggleSettings} settingsOpen={settingsOpen} />}
        {!editing && <GameContactPreferenceCard />}
        {!editing && <OwnUpcomingGames />}
        {!editing && <View style={{ gap: 8 }}>
          <Label accessibilityRole="header" style={styles.subtitle}>Друзья</Label>
          <Label>Дружба и личная переписка управляются отдельно.</Label>
          <TextButton title="Друзья" onPress={() => router.push('/friends')} />
        </View>}
        {!editing && <View style={{ gap: 8 }}>
          <Label accessibilityRole="header" style={styles.subtitle}>Отзывы о площадках</Label>
          <Label>Этот список видите только вы.</Label>
          <OwnVenueReviewsEntry onOpen={() => auth.postgame.openOwnVenueHistory()} />
        </View>}
        {/* Host stays mounted across Profile edit toggle — retire only on route blur/unmount. */}
        <OwnVenueReviewsHost />
        {editing && <>
          <Pressable accessibilityRole="button" accessibilityLabel="Мой профиль" onPress={() => setEditing(false)}
            style={({ pressed }) => [{ alignSelf: 'flex-start', minHeight: 44, minWidth: 44, justifyContent: 'center' }, pressed && { backgroundColor: colors.paper }]}>
            <Label style={{ color: colors.secondary, fontWeight: '600', textAlign: 'left' }}>← Мой профиль</Label>
          </Pressable>
          <ProfileEditor />
        </>}
        {settingsOpen && <>
          <NotificationPreferencesCard />
          <View style={styles.card} onLayout={e => {
            settingsY.current = e.nativeEvent.layout.y;
            if (scrollSettingsOnLayout.current) {
              scrollSettingsOnLayout.current = false;
              scrollRef.current?.scrollTo({ y: Math.max(0, settingsY.current), animated: true });
            }
          }}>
            <Label accessibilityRole="header" style={styles.subtitle}>Вход в аккаунт</Label>
            <Label>Язык: {auth.me.locale}</Label>
            <Label accessibilityRole="header" style={styles.subtitle}>Способы входа</Label>
            {(auth.authMethods.status === 'idle' || auth.authMethods.status === 'loading') && <Loading title="Загружаем способы входа…" />}
            {auth.authMethods.status === 'error' && <Label accessibilityRole="alert">Не удалось загрузить способы входа. Попробуйте ещё раз.</Label>}
            {auth.authMethods.status === 'ready' && !auth.authMethods.items.length && <Label>Нет подключённых способов входа.</Label>}
            {auth.authMethods.status === 'ready' && auth.authMethods.items.map(item => <View key={`${item.type}:${item.method}`} style={{ gap: 4 }}>
              <Label>{item.type === 'email_code' ? 'Email' : providerLabel(item.method)}</Label>
              {item.type === 'email_code' && <Label>{item.maskedEmail}</Label>}
              <Label style={{ color: colors.secondary }}>Подключён</Label>
              {item.type==='email_code' && item.methodId && auth.emailChangeAvailable && ['idle','done','error'].includes(auth.emailChange.status) && <TextButton title="Изменить email" onPress={()=>{setEmailCode('');setEmailAddress('');auth.chooseEmailChange(item.methodId!);}} />}
              {item.type==='email_code' && item.methodId && auth.authMethods.items.length>=2 && ['idle','done','error'].includes(auth.emailUnlink.status) && <TextButton title="Отключить email" onPress={()=>auth.chooseEmailUnlink(item.methodId!)} />}
              {item.type==='oauth' && (item.method==='vk' || item.method==='yandex') && auth.authMethods.items.length>=2 && ['idle','done','error'].includes(auth.detach.status) && <TextButton title={`Отключить ${providerLabel(item.method)}`} onPress={() => auth.chooseDetach(item.method as 'vk'|'yandex')} />}
            </View>)}
            {auth.authMethods.status !== 'loading' && auth.authMethods.status !== 'idle' && <TextButton title={auth.authMethods.status === 'error' ? 'Повторить загрузку способов входа' : 'Обновить способы входа'} onPress={() => void loadAuthMethods()} />}
            {auth.detach.status==='confirm' && <View style={{gap:8}}><Label>Отключить {providerLabel(auth.detach.provider!)}? Должен остаться другой способ входа.</Label><Label>Сначала подтвердите выбранную учётную запись в браузере.</Label><TextButton title={`Подтвердить через ${providerLabel(auth.detach.provider!)}`} onPress={() => void auth.startDetachBrowser()} /></View>}
            {auth.detach.status==='browser' && <Label accessibilityLiveRegion="polite">Завершите подтверждение в браузере.</Label>}
            {auth.detach.status==='ready' && <View style={{gap:8}}><Label>Учётная запись подтверждена. Отключить {providerLabel(auth.detach.provider!)} сейчас?</Label><TextButton title="Да, отключить способ входа" onPress={() => void auth.confirmDetach()} /></View>}
            {auth.detach.status==='sending' && <Label accessibilityLiveRegion="polite">Проверяем результат отключения…</Label>}
            {auth.detach.status==='unknown' && <View style={{gap:8}}><Label accessibilityRole="alert">Результат не подтверждён. Список способов входа не подтверждает результат этой операции.</Label><TextButton title="Повторить ту же операцию" onPress={() => void auth.confirmDetach()} /></View>}
            {auth.detach.status==='error' && <Label accessibilityRole="alert">{auth.detach.code==='LAST_AUTH_METHOD'?'Нельзя отключить последний способ входа.':'Подтверждение не удалось. Начните заново.'}</Label>}
            {auth.detach.status==='done' && <Label accessibilityLiveRegion="polite">Операция отключения выполнена.</Label>}
            {['confirm','browser','ready','error'].includes(auth.detach.status) && <TextButton title="Отменить отключение" onPress={() => void auth.cancelDetach()} />}
            {auth.authMethods.status==='ready' && auth.authMethods.items.length<2 && <Label style={{color:colors.secondary}}>Нельзя отключить последний способ входа.</Label>}
            {auth.attachProviders?.map(provider => ['idle','done','error'].includes(auth.attach.status) && ['idle','done'].includes(auth.detach.status) && <TextButton key={provider} title={`Подключить ${providerLabel(provider)}`} onPress={() => auth.chooseAttach(provider)} />)}
            {auth.attach?.status==='confirm' && <View style={{gap:8}}><Label>Подключить {providerLabel(auth.attach.provider!)} к текущему аккаунту? Подтвердите выбранную внешнюю учётную запись в браузере.</Label><TextButton title={`Продолжить через ${providerLabel(auth.attach.provider!)}`} onPress={() => void auth.startAttachBrowser()} /></View>}
            {auth.attach?.status==='browser' && <Label accessibilityLiveRegion="polite">Подтвердите учётную запись в браузере. Подключение ещё не выполнено.</Label>}
            {auth.attach?.status==='ready' && <View style={{gap:8}}><Label>Учётная запись подтверждена. Подключить её к текущему аккаунту сейчас?</Label><TextButton title="Да, подключить способ входа" onPress={() => void auth.confirmAttach()} /></View>}
            {auth.attach?.status==='sending' && <Label accessibilityLiveRegion="polite">Проверяем результат подключения…</Label>}
            {auth.attach?.status==='unknown' && <View style={{gap:8}}><Label accessibilityRole="alert">Результат не подтверждён. Список способов входа не подтверждает результат этой операции.</Label><TextButton title="Повторить ту же операцию подключения" onPress={() => void auth.confirmAttach()} /></View>}
            {auth.attach?.status==='error' && <Label accessibilityRole="alert">{auth.attach.code==='RECENT_AUTH_REQUIRED'?'Для подключения нужен недавний вход. Отмените подключение, затем самостоятельно выйдите и войдите в этот аккаунт заново. Текущий вход сохранён.':'Не удалось подключить способ входа. Начните заново; текущий аккаунт сохранён.'}</Label>}
            {auth.attach?.status==='done' && <Label accessibilityLiveRegion="polite">Способ входа подключён.</Label>}
            {auth.attach && ['confirm','browser','ready','error'].includes(auth.attach.status) && <TextButton title="Отменить подключение" onPress={() => void auth.cancelAttach()} />}
             {auth.emailUnlink.status==='confirm' && <View style={{gap:8}}><Label>Отключить этот email от текущего аккаунта? Должен остаться другой способ входа.</Label><TextButton title="Да, отключить email" onPress={()=>void auth.confirmEmailUnlink()} /></View>}
             {auth.emailUnlink.status==='sending' && <Label accessibilityLiveRegion="polite">Проверяем результат отключения email…</Label>}
             {auth.emailUnlink.status==='unknown' && <View style={{gap:8}}><Label accessibilityRole="alert">Результат отключения email не подтверждён. Список способов входа не подтверждает эту операцию.</Label><TextButton title="Повторить ту же операцию отключения email" onPress={()=>void auth.confirmEmailUnlink()} /></View>}
             {auth.emailUnlink.status==='error' && <Label accessibilityRole="alert">{auth.emailUnlink.code==='RECENT_AUTH_REQUIRED'?'Нужен недавний вход. Самостоятельно выйдите и войдите в этот аккаунт заново. Текущий вход сохранён.':auth.emailUnlink.code==='LAST_AUTH_METHOD'?'Нельзя отключить последний способ входа.':auth.emailUnlink.code==='EMAIL_METHOD_CHANGED'?'Способ входа изменился. Обновите список и подтвердите заново.':'Операция не выполнена; текущий аккаунт сохранён.'}</Label>}
             {auth.emailUnlink.status==='done' && <Label accessibilityLiveRegion="polite">Email отключён.</Label>}
             {auth.emailUnlink.status==='confirm' && <TextButton title="Отменить отключение email" onPress={()=>void auth.cancelEmailUnlink()} />}
            {auth.emailLinkAvailable && auth.emailLink?.status==='idle' && ['idle','done'].includes(auth.attach.status) && ['idle','done'].includes(auth.detach.status) && <TextButton title="Добавить email" onPress={()=>auth.chooseEmailLink()} />}
            {auth.emailLink && !['idle','done'].includes(auth.emailLink.status) && <View style={{gap:8}}>
              <Label accessibilityRole="header">Подключить email к текущему аккаунту</Label>
              {(auth.emailLink.status==='address' || (auth.emailLink.status==='unknown' && auth.emailLink.command==='issue')) && <>
                <Label>Введите email. Аккаунты не объединяются; код подключает адрес только к текущему аккаунту.</Label>
                <TextInput accessibilityLabel="Email для подключения" style={styles.input} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={254} value={emailAddress} onChangeText={setEmailAddress} />
                {auth.emailLink.status==='address' && <TextButton title="Запросить код" onPress={()=>void auth.issueEmailLink(emailAddress)} />}
              </>}
              {auth.emailLink.challenge && <>
                <Label accessibilityLiveRegion="polite">{auth.emailLink.challenge.deliveryState==='sent'?'Письмо отправлено.':auth.emailLink.challenge.deliveryState==='delivery_failed'?'Письмо пока не доставлено.':auth.emailLink.challenge.deliveryState==='consumed'?'Код использован. Статус не подтверждает результат вашей операции.':auth.emailLink.challenge.deliveryState==='expired'?'Код истёк.':'Письмо в очереди.'}</Label>
                <Label>Код действует до {new Date(auth.emailLink.challenge.expiresAt).toLocaleTimeString('ru')}. Повторная отправка доступна с {new Date(auth.emailLink.challenge.resendAvailableAt).toLocaleTimeString('ru')}.</Label>
              </>}
              {(auth.emailLink.status==='code' || (auth.emailLink.status==='unknown' && auth.emailLink.command==='verify')) && <>
                <TextInput accessibilityLabel="Код из письма, 8 цифр" style={styles.input} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" autoCorrect={false} maxLength={8} value={emailCode} onChangeText={value=>setEmailCode(value.replace(/\D/g,'').slice(0,8))} />
                {auth.emailLink.status==='code' && <TextButton title="Подтвердить и подключить email" onPress={()=>{const code=emailCode;setEmailCode('');void auth.verifyEmailLink(code);}} />}
              </>}
              {auth.emailLink.status==='code' && <TextButton title="Отправить новый код" onPress={()=>{setEmailCode('');void auth.resendEmailLink();}} />}
              {auth.emailLink.status==='sending' && <Label accessibilityLiveRegion="polite">Проверяем результат…</Label>}
              {auth.emailLink.status==='unknown' && <>
                <Label accessibilityRole="alert">Результат не подтверждён. Для повтора введите те же данные. Список способов входа и статус кода не подтверждают эту операцию.</Label>
                <TextButton title="Повторить ту же операцию email" onPress={()=>{const code=emailCode;setEmailCode('');void (auth.emailLink.command==='issue'?auth.issueEmailLink(emailAddress):auth.emailLink.command==='verify'?auth.verifyEmailLink(code):auth.resendEmailLink());}} />
              </>}
              {!!auth.emailLink.code && <Label accessibilityRole="alert">{auth.emailLink.code==='RECENT_AUTH_REQUIRED'?'Нужен недавний вход. Отмените операцию, затем самостоятельно выйдите и войдите в этот аккаунт заново. Текущий вход сохранён.':auth.emailLink.code==='IDEMPOTENCY_KEY_REUSED'?'Данные отличаются от исходной операции. Её результат остаётся неподтверждённым.':auth.emailLink.code==='EMAIL_RATE_LIMITED'?'Достигнут лимит попыток или отправок. Подождите перед новой попыткой.':auth.emailLink.code==='EMAIL_CODE_FORMAT'?'Введите 8 цифр из письма.':auth.emailLink.code==='EMAIL_CODE_INVALID_OR_EXPIRED'?'Код неверен или истёк. Проверьте код или запросите новый.':'Не удалось выполнить операцию. Текущий аккаунт сохранён.'}</Label>}
              {auth.emailLink.challenge && auth.emailLink.status!=='sending' && <TextButton title="Проверить статус доставки" onPress={()=>void auth.refreshEmailLink()} />}
              <TextButton title={auth.emailLink.status==='unknown'?'Скрыть операцию email':'Отменить подключение email'} onPress={()=>{setEmailCode('');setEmailAddress('');void auth.cancelEmailLink();void auth.cancelEmailChange?.();if(auth.emailLink.status==='unknown')setSettingsOpen(false);}} />
            </View>}
            {auth.emailLink?.status==='done' && <Label accessibilityLiveRegion="polite">Email подключён.</Label>}
            {auth.emailChange && !['idle','done','error'].includes(auth.emailChange.status) && <View style={{gap:8}}>
              <Label accessibilityRole="header">Изменить email текущего аккаунта</Label>
              <Label>{auth.emailChange.phase==='email_change_current'?'Сначала подтвердите текущий email. Код отправляется только на адрес, подключённый к этому аккаунту.':'Текущий email подтверждён. Укажите новый адрес и подтвердите кодом из нового письма. Аккаунты не объединяются.'}</Label>
              {auth.emailChange.status==='current' && <TextButton title="Запросить код на текущий email" onPress={()=>void auth.issueEmailChange()} />}
              {auth.emailChange.phase==='email_change' && (auth.emailChange.status==='new'||(auth.emailChange.status==='unknown'&&auth.emailChange.command==='issue')) && <>
                <TextInput accessibilityLabel="Новый email" style={styles.input} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={254} value={emailAddress} onChangeText={setEmailAddress} />
                {auth.emailChange.status==='new' && <TextButton title="Запросить код на новый email" onPress={()=>void auth.issueEmailChange(emailAddress)} />}
              </>}
              {auth.emailChange.challenge && <><Label accessibilityLiveRegion="polite">{auth.emailChange.challenge.deliveryState==='sent'?'Письмо отправлено.':auth.emailChange.challenge.deliveryState==='delivery_failed'?'Письмо пока не доставлено.':auth.emailChange.challenge.deliveryState==='consumed'?'Код использован. Статус не подтверждает результат операции.':auth.emailChange.challenge.deliveryState==='expired'?'Код истёк.':'Письмо в очереди.'}</Label><Label>Код действует до {new Date(auth.emailChange.challenge.expiresAt).toLocaleTimeString('ru')}. Повторная отправка с {new Date(auth.emailChange.challenge.resendAvailableAt).toLocaleTimeString('ru')}.</Label></>}
              {(auth.emailChange.status==='code'||(auth.emailChange.status==='unknown'&&auth.emailChange.command==='verify')) && <>
                <TextInput accessibilityLabel={auth.emailChange.phase==='email_change_current'?'Код из текущего email, 8 цифр':'Код из нового email, 8 цифр'} style={styles.input} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" autoCorrect={false} maxLength={8} value={emailCode} onChangeText={value=>setEmailCode(value.replace(/\D/g,'').slice(0,8))} />
                {auth.emailChange.status==='code' && <TextButton title={auth.emailChange.phase==='email_change_current'?'Подтвердить текущий email':'Подтвердить новый email и изменить'} onPress={()=>{const code=emailCode;setEmailCode('');void auth.verifyEmailChange(code);}} />}
              </>}
              {auth.emailChange.status==='code' && <TextButton title="Отправить новый код изменения email" onPress={()=>{setEmailCode('');void auth.resendEmailChange();}} />}
              {auth.emailChange.status==='sending' && <Label accessibilityLiveRegion="polite">Проверяем результат изменения email…</Label>}
              {auth.emailChange.status==='unknown' && <><Label accessibilityRole="alert">Результат не подтверждён. Для повтора введите те же данные. Статус и список способов входа не подтверждают операцию.</Label><TextButton title="Повторить ту же операцию изменения email" onPress={()=>{const code=emailCode;setEmailCode('');void (auth.emailChange.command==='issue'?auth.issueEmailChange(emailAddress):auth.emailChange.command==='verify'?auth.verifyEmailChange(code):auth.resendEmailChange());}} /></>}
              {!!auth.emailChange.code && <Label accessibilityRole="alert">{auth.emailChange.code==='EMAIL_CODE_INVALID_OR_EXPIRED'?'Код неверен или истёк. Проверьте код.':auth.emailChange.code==='EMAIL_RATE_LIMITED'?'Достигнут лимит. Подождите или начните подтверждение заново.':auth.emailChange.code==='EMAIL_ALREADY_LINKED'?'Новый email уже подключён к аккаунту. Аккаунты не объединяются. Начните заново.':auth.emailChange.code==='IDEMPOTENCY_KEY_REUSED'?'Данные отличаются от исходной операции. Её результат остаётся неподтверждённым.':'Подтверждение устарело или запрос не выполнен. Начните с текущего email.'}</Label>}
              {auth.emailChange.challenge&&auth.emailChange.status!=='sending'&&<TextButton title="Проверить статус письма изменения email" onPress={()=>void auth.refreshEmailChange()} />}
              <TextButton title={auth.emailChange.status==='unknown'?'Скрыть изменение email':'Отменить изменение email'} onPress={()=>{setEmailCode('');setEmailAddress('');void auth.cancelEmailChange();if(auth.emailChange.status==='unknown')setSettingsOpen(false);}} />
            </View>}
            {auth.emailChange?.status==='done'&&<Label accessibilityLiveRegion="polite">Email изменён.</Label>}
            {auth.emailChange?.status==='error'&&<Label accessibilityRole="alert">{auth.emailChange.code==='RECENT_AUTH_REQUIRED'?'Нужен недавний вход. Самостоятельно выйдите и войдите в этот аккаунт заново. Текущий вход сохранён.':'Способ входа изменился или запрос не выполнен. Обновите список и начните заново.'}</Label>}

          </View>
          <View style={styles.card}>
            <Label accessibilityRole="header" style={styles.subtitle}>Сессии</Label>
            {!busy && <TextButton title="Загрузить / обновить сессии" onPress={() => void act(auth.loadSessions)} />}
            {auth.sessions.map(session => <View key={session.id} style={{ gap: 8 }}>
              <Label>{session.current ? 'Текущая сессия' : 'Другая сессия'}</Label>
              <Label>Создана: {new Date(session.createdAt).toLocaleString('ru')}</Label>
              <Label>Последняя активность: {new Date(session.lastSeenAt).toLocaleString('ru')}</Label>
              <Label>Истекает: {new Date(session.expiresAt).toLocaleString('ru')}</Label>
              {!busy && <TextButton title={session.current ? 'Завершить текущую сессию' : 'Завершить сессию'} onPress={() => void act(() => auth.revokeSession(session.id))} />}
            </View>)}
            {!busy && <TextButton title="Завершить другие сессии" onPress={() => void act(() => auth.revokeSession(null))} />}
          </View>
          <View style={styles.card}>
            <Label accessibilityRole="header" style={styles.subtitle}>Помощь и документы</Label>
            <TextButton title="Помощь" onPress={() => router.push('/help')} />
            <TextButton title="Документы сервиса" onPress={() => router.push('/legal')} />
          </View>
          <TextButton title="Выйти" onPress={() => void auth.logout()} />
        </>}
      </>}
      {busy && <Label accessibilityState={{ busy: true }} accessibilityLiveRegion="polite">Подождите…</Label>}
      {intent && <TextButton title="Вернуться к игре" onPress={() => void act(returnToGame)} />}
      {!settingsOpen && <View style={{ gap: 8 }}>
        <Label accessibilityRole="header" style={styles.subtitle}>Помощь и документы</Label>
        <TextButton title="Помощь" onPress={() => router.push('/help')} />
        <TextButton title="Документы сервиса" onPress={() => router.push('/legal')} />
      </View>}
      <Label>Вход не подаёт заявку и не создаёт игру.</Label>
    </ProfileScroll>
  </Page>;
}
