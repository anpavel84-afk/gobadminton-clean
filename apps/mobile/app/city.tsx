import { useStartupContent } from '../src/startup.tsx';
import { useCallback, useState } from 'react';
import { Keyboard, Platform, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { nativeAuth } from '../src/auth-runtime.ts';
import { getPublicLink, retirePublicLink } from '../src/public-links.ts';
import { publicApi } from '../src/public-api.ts';
import { filterCities, selectedCity } from '../src/entry.ts';
import { useResource } from '../src/hooks.ts';
import { usePreferences } from '../src/state.tsx';
import { CityRow } from '../src/components/city-row.tsx';
import { colors } from '../src/theme.ts';
import { BackLink, ErrorState, Header, Label, Loading, OutlineButton, Page, TextButton, styles } from '../src/components/ui.tsx';
export default function ManualCity() {
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [publicError, setPublicError] = useState(false);
  const task = useCallback((signal: AbortSignal) => publicApi.cities(signal), []);
  const { state, retry } = useResource('cities', task);
  const { preferences, chooseCity, storageError, consumePublicGoal, cancelPublicGoal, publicGoalRevision } = usePreferences();
  useStartupContent('/city', state.status === 'ready' || state.status === 'error');
  const router = useRouter();
  const matches = filterCities(state.data ?? [], all ? '' : query);
  const current = selectedCity(state.data ?? [], preferences.cityId);
  async function back() {
    const goal = preferences.publicGoal;
    if (goal?.status === 'pending') {
      if (!await cancelPublicGoal(goal.id)) { setPublicError(true); return; }
      const incoming = getPublicLink(); if (incoming && incoming.goal.id !== goal.id) return;
      retirePublicLink(goal.id);
      const owner = nativeAuth.getPublicEntryOwnership(); router.replace((owner.owned || !owner.ready ? owner.route : '/games') as '/games'); return;
    }
    if (router.canGoBack()) router.back(); else router.replace('/games');
  }
  async function pick(cityId: string) {
    Keyboard.dismiss();
    const goal = preferences.publicGoal;
    if (goal?.status === 'pending') {
      const captured = nativeAuth.getPublicEntryOwnership();
      const permit = () => { const next = nativeAuth.getPublicEntryOwnership(); const incoming = getPublicLink();
        return publicGoalRevision(goal.id) === captured.revision && captured.ready && !captured.owned && next.ready && !next.owned && next.revision === captured.revision && (!incoming || incoming.goal.id === goal.id); };
      const path = await consumePublicGoal(goal.id, permit, cityId);
      if (!path || !permit()) { if (!permit()) await cancelPublicGoal(goal.id); setPublicError(true); return; }
      retirePublicLink(goal.id); router.replace(path as '/games'); return;
    }
    chooseCity(cityId);
    if (router.canGoBack()) router.back(); else router.replace('/games');
  }
  return <Page keyboard header={<Header />}>
    <BackLink title="← К играм" onPress={back} />
    <Label accessibilityRole="header" style={styles.title}>Где хотите играть?</Label>
    <Label>Выберите город, в котором хотите играть.</Label>
    <Label nativeID="city-label">Название города</Label>
    <TextInput accessibilityLabel="Название города" placeholder="Введите город" value={query}
      onChangeText={value => { setQuery(value); setAll(false); }} autoCorrect={false} autoCapitalize="words"
      allowFontScaling style={styles.input} returnKeyType="search"
      clearButtonMode={Platform.OS === 'ios' ? 'while-editing' : undefined} />
    <TextButton title="Все доступные города" onPress={() => { setAll(true); setQuery(''); }} />
    {publicError && <Label>Переход не завершён. Завершите текущее действие входа или повторите выбор города; ссылка не открывается автоматически.</Label>}
    {storageError && <Label>Настройки не удалось сохранить или прочитать. Этот выбор будет действовать в текущем запуске.</Label>}
    {state.status === 'loading' && <Loading title="Загружаем города…" />}
    {state.status === 'error' && <ErrorState error={state.error} retry={retry} />}
    {state.status === 'ready' && <View accessibilityLiveRegion="polite" style={{ gap: 16 }}>
      {!matches.length && <Label>{query.trim() ? 'Такой город пока недоступен. Выберите другой или откройте все города.' : 'Доступных городов пока нет.'}</Label>}
      {matches.length > 0 && <View style={styles.card} accessibilityLabel="Город">
        <Label accessibilityRole="header" style={styles.subtitle}>Город</Label>
        {matches.map(city => <CityRow key={city.id} variant="select" name={city.nameRu}
          selected={city.id === preferences.cityId}
          onPress={() => pick(city.id)} />)}
        {current && <OutlineButton title={`Оставить «${current.nameRu}»`} onPress={() => pick(current.id)} />}
      </View>}
    </View>}
    <View style={{ gap: 4 }}>
      <Label style={{ fontWeight: '700' }}>Город поиска</Label>
      <Label style={{ color: colors.secondary }}>Выбор города поиска не меняет город игрового профиля.</Label>
    </View>
  </Page>;
}
