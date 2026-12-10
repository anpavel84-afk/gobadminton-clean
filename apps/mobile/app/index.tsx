import { Redirect } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePreferences } from '../src/state.tsx';
import { useAuth } from '../src/auth.tsx';
import { nativeAuth } from '../src/auth-runtime.ts';
import { entryRoute, hydratedEntryRoute } from '../src/entry.ts';
import type { PublicGoal } from '../src/public-links.ts';
import { getPublicLink, publicLinkMatchesOwnership, retirePublicLink, subscribePublicLinks } from '../src/public-links.ts';
import { BrandLockup, Label, Loading, Page, TextButton } from '../src/components/ui.tsx';
export default function Entry() {
  const prefs = usePreferences();
  const { hydrated, preferences } = prefs;
  const auth = useAuth();
  const incoming = useSyncExternalStore(subscribePublicLinks, getPublicLink, getPublicLink);
  const owner = nativeAuth.getPublicEntryOwnership();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ route?: string; revision?: string; error?: boolean; blocked?: boolean; resume?: boolean }>({});
  const ownedGoal = useRef<PublicGoal | null>(null);
  const publicFence = useRef<{ id: string; revision: string } | null>(null);
  const navigation = useRef<{ id: string; route: string; revision: string } | null>(null);
  // Preserve the live auth origin through the existing root-host claim await.
  const intent = useRef<{ identity: string; path: string | null } | null>(null);
  const identity = JSON.stringify([auth.status, auth.me?.id, auth.me?.session.id]);
  if (intent.current?.identity !== identity) intent.current = { identity, path: nativeAuth.getActiveEntryReturnPath() };
  const offered = incoming?.goal ?? (preferences.publicGoal?.status === 'pending' ? preferences.publicGoal : null);
  if (offered) ownedGoal.current = offered;
  // Optimistic consumed publication must not retire the component-owned transaction before acknowledgement.
  const goal = offered ?? ownedGoal.current;
  useEffect(() => {
    if (!hydrated || !owner.ready) return;
    if (navigation.current && navigation.current.revision === owner.revision && (!incoming || incoming.goal.id === navigation.current.id)) return;
    if (!goal) { setResult({}); return; }
    if (publicFence.current?.id !== goal.id) publicFence.current = { id: goal.id, revision: owner.revision };
    let live = true;
    const captured = owner.revision, incomingId = incoming?.goal.id;
    const same = () => live && (!incomingId || getPublicLink()?.goal.id === incomingId);
    const permit = () => { const next = nativeAuth.getPublicEntryOwnership(); return same() && next.ready && !next.owned && next.revision === captured; };
    setResult({});
    void (async () => {
      const savedRevision = prefs.publicGoalRevision(goal.id);
      if (incoming && !publicLinkMatchesOwnership(incoming, owner) || owner.owned || publicFence.current?.revision !== owner.revision || savedRevision !== null && savedRevision !== owner.revision) {
        if (preferences.publicGoal && preferences.publicGoal.status !== 'cancelled' && !await prefs.cancelPublicGoal(preferences.publicGoal.id)) { if (same()) setResult({ error: true }); return; }
        if (same()) setResult({ blocked: true }); return;
      }
      if (!prefs.publicStorageReady) { if (same()) setResult({ error: true }); return; }
      if (!incoming && preferences.cityId && attempt === 0) { setResult({ resume: true }); return; }
      if (!await prefs.claimPublicGoal(goal, permit, captured)) {
        if (!same()) return;
        if (!permit()) { await prefs.cancelPublicGoal(goal.id); if (same()) setResult({ blocked: true }); }
        else setResult({ error: true });
        return;
      }
      if (!permit()) { await prefs.cancelPublicGoal(goal.id); if (same()) setResult({ blocked: true }); return; }
      const route = entryRoute(preferences);
      if (route === '/games') {
        const path = await prefs.consumePublicGoal(goal.id, permit);
        if (!same()) return;
        if (!permit()) { await prefs.cancelPublicGoal(goal.id); if (same()) setResult({ blocked: true }); return; }
        if (!path) { setResult({ error: true }); return; }
        navigation.current = { id: goal.id, route: path, revision: captured };
        setResult({ route: path, revision: captured }); retirePublicLink(goal.id); return;
      }
      navigation.current = { id: goal.id, route, revision: captured };
      setResult({ route, revision: captured });
    })();
    return () => { live = false; };
    // Public operations have their own synchronous identity/authority fences across storage awaits.
  }, [hydrated, prefs.publicStorageReady, owner.ready, owner.revision, incoming?.goal.id, goal?.id, preferences.storyCompleted, preferences.cityId, attempt]);
  const ordinary = hydratedEntryRoute(preferences, hydrated, { ...auth, activeReturnPath: intent.current.path });
  const route = result.route && result.revision === owner.revision ? result.route : !goal && !result.blocked && !result.error ? ordinary : null;
  if (result.resume) return <Page><Label>Сохранённый переход по ссылке. Открыть его сейчас?</Label>
    <TextButton title="Продолжить переход по ссылке" onPress={() => setAttempt(value => value + 1)} />
    <TextButton title="Отменить переход" onPress={async () => {
      if (!goal || !await prefs.cancelPublicGoal(goal.id)) { setResult({ error: true }); return; }
      const nextLink = getPublicLink(); if (nextLink && nextLink.goal.id !== goal.id) return;
      const next = nativeAuth.getPublicEntryOwnership(); const destination = next.owned || !next.ready ? next.route : '/games';
      navigation.current = { id: goal.id, route: destination, revision: next.revision };
      setResult({ route: destination, revision: next.revision });
    }} /></Page>;
  if (result.blocked) return <Page><Label>Ссылка не открыта: сначала завершите текущий вход или действие в профиле. Затем откройте ссылку снова.</Label>
    <TextButton title="Продолжить текущее действие" onPress={() => { if (incoming) retirePublicLink(incoming.goal.id); navigation.current = { id: goal?.id ?? '', route: owner.route, revision: owner.revision }; setResult({ route: owner.route, revision: owner.revision }); }} /></Page>;
  if (result.error) return <Page><Label>Не удалось сохранить переход. Ссылка не открыта. Повторите после восстановления настроек.</Label>
    <TextButton title="Повторить" onPress={() => { prefs.retryHydration(); setAttempt(value => value + 1); }} /></Page>;
  return route ? <Redirect href={route as '/games'} /> : <Page><BrandLockup /><Loading title="Восстанавливаем настройки и сессию…" /></Page>;
}
