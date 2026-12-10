import { VenueCommunityProvider } from '../src/venue-community-runtime.tsx';
import { GameCommentsProvider } from '../src/game-comments-runtime.tsx';
import { FriendshipsProvider } from '../src/friendships-runtime.tsx';
import { RadarProvider } from '../src/radar-runtime.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack } from 'expo-router';
import { ActivityIndicator, Platform, View, useWindowDimensions } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { StartupShell } from '../src/startup.tsx';
import { colors } from '../src/theme.ts';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { loadAsync } from 'expo-font';
import { MessagesOwner } from '../src/components/messages.tsx';
import { MainNavigation } from '../src/components/main-navigation.tsx';
import { AuthProvider } from '../src/auth.tsx';
import { PreferencesProvider } from '../src/state.tsx';
import { motionPolicy } from '../src/theme.ts';
import { useReduceMotion } from '../src/hooks.ts';
import { BrandLockup, Label, Page, PrimaryButton, TrajectoryArtwork } from '../src/components/ui.tsx';
import { PublicRoleReviewHost } from '../src/components/public-role-reviews.tsx';

void SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [cover, setCover] = useState(true);
  const [shellReady, setShellReady] = useState(false);
  const nativeHidden = useRef(false);
  const reportStorageRetry = useCallback((fn: (() => void) | null, failed: boolean) => { setRetryStorage(() => fn); setStorageFailed(failed); }, []);
  const [retryStorage, setRetryStorage] = useState<(() => void) | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [art, setArt] = useState<'loading' | 'ready' | 'error'>('loading');
  const [artAttempt, setArtAttempt] = useState(0);
  const artGeneration = useRef(0);
  const [watchdogAttempt, setWatchdogAttempt] = useState(0);
  const [coverLayout, setCoverLayout] = useState(false);
  const [delayed, setDelayed] = useState(false);
  const { width, height } = useWindowDimensions();
  useEffect(() => { if (!cover) return; const timer = setTimeout(() => setDelayed(true), 30000); return () => clearTimeout(timer); }, [cover, watchdogAttempt]);
  useEffect(() => { if (coverLayout && (art !== 'loading' || delayed) && !nativeHidden.current) { nativeHidden.current = true; SplashScreen.hide(); } }, [coverLayout, art, delayed]);
  useEffect(() => { if (coverLayout && art === 'ready' && shellReady) setCover(false); }, [coverLayout, art, shellReady]);
  const [font, setFont] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const fontGeneration = useRef(0);
  const reduceMotion = useReduceMotion();
  useEffect(() => {
    let active = true;
    const generation = fontGeneration.current;
    // Metro needs literal requires to bundle the native font assets. iOS cannot select a wght
    // instance of the variable face, so it gets the static instances as one family and never the
    // variable file (both carry the PostScript name Onest-Regular).
    /* eslint-disable @typescript-eslint/no-require-imports */
    const loading = Platform.OS === 'ios'
      ? loadAsync([{ fontFamily: 'Onest', fontDefinitions: [
        { path: require('../assets/onest-regular.ttf'), weight: 400 },
        { path: require('../assets/onest-medium.ttf'), weight: 500 },
        { path: require('../assets/onest-semibold.ttf'), weight: 600 },
        { path: require('../assets/onest-bold.ttf'), weight: 700 },
        { path: require('../assets/onest-extrabold.ttf'), weight: 800 },
      ] }])
      : loadAsync({ Onest: require('../assets/onest.ttf') });
    /* eslint-enable @typescript-eslint/no-require-imports */
    loading.then(() => { if (active && generation === fontGeneration.current) setFont('ready'); })
      .catch(() => { if (active && generation === fontGeneration.current) setFont('error'); });
    return () => { active = false; };
  }, [attempt]);
  return <SafeAreaProvider>
    <View style={{flex: 1}} accessibilityElementsHidden={cover} importantForAccessibility={cover ? "no-hide-descendants" : "auto"} pointerEvents={cover ? "none" : "auto"}>
    {font === 'ready' ? <PreferencesProvider>
      <AuthProvider><RadarProvider><VenueCommunityProvider><GameCommentsProvider><FriendshipsProvider><MessagesOwner><StartupShell onReady={() => setShellReady(true)} onStorageRetry={reportStorageRetry}><MainNavigation><Stack screenOptions={{ headerShown: false, animation: reduceMotion || !motionPolicy.arrivalAnimated ? 'none' : 'fade' }}>
          <Stack.Screen name="games/create/venue/[venueId]" options={{
            presentation: 'formSheet',
            headerShown: false,
            sheetAllowedDetents: [0.9],
            sheetCornerRadius: 20,
            sheetGrabberVisible: true,
            sheetExpandsWhenScrolledToEdge: false,
          }} />
        </Stack><PublicRoleReviewHost /></MainNavigation></StartupShell></MessagesOwner></FriendshipsProvider></GameCommentsProvider></VenueCommunityProvider></RadarProvider></AuthProvider>
    </PreferencesProvider> : <Page>
      <BrandLockup launch />
      {font === 'error' && <><Label>Не удалось загрузить шрифт приложения.</Label>
        <PrimaryButton title="Повторить" onPress={() => { fontGeneration.current += 1; setFont('loading'); setAttempt(value => value + 1); }} /></>}
    </Page>}
    </View>
    {cover && <View onLayout={event => setCoverLayout(event.nativeEvent.layout.width > 0 && event.nativeEvent.layout.height > 0)} style={{position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.purple, alignItems: 'center', justifyContent: 'center', padding: 24}}>
      {/* Avoid caching fallback metrics for the Onest wordmark before font registration. */}
      <BrandLockup key={font === 'ready' ? 'brand-onest' : 'brand-fallback'} light wordmarkReady={font === 'ready'} />
      <TrajectoryArtwork key={artAttempt} diameter={Math.min(width * 0.6, height * 0.35, 260)} onLoad={() => { if (artGeneration.current === artAttempt) setArt('ready'); }} onError={() => { if (artGeneration.current === artAttempt) setArt('error'); }} />
      {font === 'error' || art === 'error' || storageFailed || delayed ? <Label accessibilityLiveRegion="polite" style={{color: 'white', textAlign: 'center'}}>{font === 'error' ? 'Не удалось загрузить шрифт приложения.' : art === 'error' ? 'Изображение загрузки недоступно.' : storageFailed ? 'Не удалось прочитать настройки приложения.' : art === 'loading' || retryStorage ? 'Не удалось завершить запуск. Повторите попытку.' : 'Не удалось завершить запуск. Закройте приложение и откройте снова.'}</Label> : <ActivityIndicator color={colors.lime} accessible accessibilityLabel="Загрузка GoBadminton" accessibilityLiveRegion="polite" />}
      {(font === 'error' || art === 'error' || storageFailed || (delayed && (art === 'loading' || retryStorage))) && <PrimaryButton title="Повторить" onPress={() => { setDelayed(false); setWatchdogAttempt(value => value + 1); if (retryStorage) retryStorage(); if (art === 'error' || art === 'loading') { artGeneration.current += 1; setArt('loading'); setArtAttempt(artGeneration.current); } if (font === 'error') { fontGeneration.current += 1; setFont('loading'); setAttempt(value => value + 1); } }} />}
    </View>}
  </SafeAreaProvider>;
}
