import { Redirect } from 'expo-router';
import { useRef } from 'react';
import { usePreferences } from '../src/state.tsx';
import { useAuth } from '../src/auth.tsx';
import { nativeAuth } from '../src/auth-runtime.ts';
import { hydratedEntryRoute } from '../src/entry.ts';
import { BrandLockup, Loading, Page } from '../src/components/ui.tsx';
export default function Entry() {
  const { hydrated, preferences } = usePreferences();
  const auth = useAuth();
  // Capture before the persistent review host claims its goal; keep that same expected route through its await.
  const intent = useRef<{ identity: string; path: string | null } | null>(null);
  const identity = JSON.stringify([auth.status, auth.me?.id, auth.me?.session.id]);
  if (intent.current?.identity !== identity) intent.current = { identity, path: nativeAuth.getActiveEntryReturnPath() };
  const route = hydratedEntryRoute(preferences, hydrated, { ...auth, activeReturnPath: intent.current.path });
  return route ? <Redirect href={route as '/games'} /> : <Page><BrandLockup /><Loading title="Восстанавливаем настройки и сессию…" /></Page>;
}
