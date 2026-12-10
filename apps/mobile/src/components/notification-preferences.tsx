import { useCallback, useSyncExternalStore } from 'react';
import { AppState, Switch, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { NOTIFICATION_GROUPS } from '../notification-preferences.ts';
import { Label, Loading, PrimaryButton, TextButton, styles } from './ui.tsx';

export function NotificationPreferencesCard() {
  const auth = useAuth(), owner = auth.notificationPreferences;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  useFocusEffect(useCallback(() => {
    let release = owner.mount();
    void owner.load();
    const subscription = AppState.addEventListener('change', phase => {
      release();
      if (phase === 'active') { release = owner.mount(); void owner.load(); }
    });
    return () => { subscription.remove(); release(); };
  }, [owner, auth.status, auth.me?.id, auth.me?.session.id]));
  const locked = state.status !== 'ready' || !!state.command;
  return <View style={styles.card}>
    <Label accessibilityRole="header" style={styles.subtitle}>Уведомления аккаунта</Label>
    <Label>Эти настройки действуют для уже подключённых устройств аккаунта. Уведомления на этом телефоне здесь не подключаются.</Label>
    {(state.status === 'idle' || state.status === 'loading') && <Loading title="Загружаем настройки уведомлений…" />}
    {state.notice && <Label accessibilityLiveRegion="polite">{state.notice}</Label>}
    {state.status === 'error' && <TextButton title="Повторить загрузку настроек уведомлений" onPress={() => void owner.load()} />}
    {state.value && !state.value.featureAvailable && <Label>Уведомления сейчас недоступны.</Label>}
    {state.value?.featureAvailable && state.draft && <>
      <Label>Получать уведомления аккаунта</Label>
      <Switch accessibilityLabel="Получать уведомления аккаунта" value={state.draft.enabled} disabled={locked}
        onValueChange={enabled => owner.update(enabled)} />
      {state.draft.enabled && NOTIFICATION_GROUPS.map(([key, title]) => <View key={key} style={{ gap: 4 }}>
        <Label>{title}</Label>
        <Switch accessibilityLabel={title} value={state.draft!.events[key]} disabled={locked}
          onValueChange={value => owner.update(state.draft!.enabled, { ...state.draft!.events, [key]: value })} />
      </View>)}
      {!state.command && <PrimaryButton title="Сохранить настройки уведомлений" disabled={locked} onPress={() => void owner.save()} />}
    </>}
    {state.status === 'sending' && <Label accessibilityState={{ busy: true }}>Сохраняем настройки…</Label>}
    {state.command && state.status === 'unknown' && <>
      <TextButton title="Повторить исходное сохранение" onPress={() => void owner.retry()} />
      <TextButton title="Загрузить актуальные настройки без повтора" onPress={() => void owner.discardAndReload()} />
      <Label>Загрузка без повтора не подтверждает прежнее сохранение. Новый выбор можно сохранить отдельно после загрузки.</Label>
    </>}
  </View>;
}
