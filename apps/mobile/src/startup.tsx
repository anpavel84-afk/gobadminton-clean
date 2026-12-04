import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { PropsWithChildren } from 'react';
import { View } from 'react-native';
import { usePathname } from 'expo-router';
import { useAuth } from './auth.tsx';
import { usePreferences } from './state.tsx';
import { initialShellReady } from './startup-readiness.ts';

type Report = (route: string, ready: boolean) => void;
const Context = createContext<Report>(() => {});
export function useStartupContent(route: string, ready: boolean) {
  const report = useContext(Context);
  useEffect(() => { report(route, ready); return () => report(route, false); }, [report, route, ready]);
}
export function StartupShell({ children, onReady, onStorageRetry }: PropsWithChildren<{onReady: () => void; onStorageRetry: (fn: (() => void) | null, failed: boolean) => void}>) {
  const { hydrated, storageError, retryHydration } = usePreferences();
  const auth = useAuth();
  useEffect(() => { onStorageRetry(!hydrated || storageError ? retryHydration : null, storageError); }, [hydrated, storageError, retryHydration, onStorageRetry]);
  const path = usePathname();
  const [content, setContent] = useState<{route: string; ready: boolean} | null>(null);
  const [layout, setLayout] = useState(false);
  const measured = useRef(false);
  const finished = useRef(false);
  const report = useCallback<Report>((route, ready) => setContent({route, ready}), []);
  const baseReady = initialShellReady({ hydrated, storageError, authStatus: auth.status, path });
  const dataReady = path === '/games' || path === '/city' ? content?.route === path && content.ready : true;
  useEffect(() => {
    setLayout(false);
    if (!baseReady || !dataReady || !measured.current) return;
    const frame = requestAnimationFrame(() => setLayout(true));
    return () => cancelAnimationFrame(frame);
  }, [path, baseReady, dataReady]);
  useEffect(() => {
    if (!finished.current && baseReady && dataReady && layout) { finished.current = true; onReady(); }
  }, [baseReady, dataReady, layout, onReady]);
  return <Context.Provider value={report}><View style={{flex: 1}} onLayout={event => {
    measured.current = event.nativeEvent.layout.width > 0 && event.nativeEvent.layout.height > 0;
    if (baseReady && dataReady && measured.current) requestAnimationFrame(() => setLayout(true));
  }}>{children}</View></Context.Provider>;
}
