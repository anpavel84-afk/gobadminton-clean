import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { PropsWithChildren } from 'react';
import { completeStory, emptyPreferences, parsePreferences } from './entry.ts';
import type { Preferences } from './entry.ts';
import type { PublicGoal } from './public-links.ts';

const STORAGE_KEY = 'gobadminton.mobile.m1.preferences';
type State = {
  preferences: Preferences; hydrated: boolean; storageError: boolean; publicStorageReady: boolean;
  claimPublicGoal: (goal: PublicGoal, permit: () => boolean, authRevision: string) => Promise<boolean>;
  publicGoalRevision: (id: string) => string | null;
  consumePublicGoal: (id: string, permit: () => boolean, cityId?: string) => Promise<string | null>;
  cancelPublicGoal: (id: string) => Promise<boolean>;
  finishStory: () => void; chooseCity: (id: string) => void; retryHydration: () => void;
};
const Context = createContext<State | null>(null);
export function PreferencesProvider({ children }: PropsWithChildren) {
  const [preferences, setPreferences] = useState<Preferences>(emptyPreferences);
  const current = useRef(preferences);
  const writes = useRef(Promise.resolve());
  const revision = useRef(0);
  const publicRevision = useRef<{ id: string; revision: string } | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [publicStorageReady, setPublicStorageReady] = useState(false);
  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const hydrationGeneration = useRef(0);
  useEffect(() => {
    let mounted = true;
    const generation = hydrationGeneration.current;
    AsyncStorage.getItem(STORAGE_KEY).then(raw => {
      if (!mounted || generation !== hydrationGeneration.current || revision.current !== 0) return;
      setStorageError(false); setPublicStorageReady(true);
      current.current = parsePreferences(raw);
      setPreferences(current.current);
    }).catch(() => { if (mounted && generation === hydrationGeneration.current) setStorageError(true); })
      .finally(() => { if (mounted && generation === hydrationGeneration.current) setHydrated(true); });
    return () => { mounted = false; };
  }, [hydrationAttempt]);
  const retryHydration = useCallback(() => { hydrationGeneration.current += 1; setHydrationAttempt(value => value + 1); }, []);
  function save(value: Preferences) {
    revision.current++;
    current.current = value;
    setPreferences(value);
    // Preserve the latest selection when native storage completes out of order.
    writes.current = writes.current.then(() => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(value)))
      .then(() => setStorageError(false)).catch(() => setStorageError(true));
  }
  // Same serialized preferences owner, but public one-shot navigation requires acknowledged durability.
  async function publicSave(value: Preferences, permit: () => boolean, previous: Preferences): Promise<boolean> {
    const goal = value.publicGoal!;
    revision.current++;
    current.current = value; setPreferences(value);
    const matches = () => current.current.publicGoal?.id === goal.id && current.current.publicGoal.status === goal.status;
    const work = writes.current.then(async () => {
      if (!matches() || !permit()) return false;
      try {
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(current.current));
        setStorageError(false);
        return matches() && permit();
      } catch {
        if (matches()) { current.current = previous; setPreferences(previous); }
        setStorageError(true); return false;
      }
    });
    writes.current = work.then(() => undefined, () => undefined);
    return work;
  }
  async function claimPublicGoal(goal: PublicGoal, permit: () => boolean, authRevision: string) {
    if (!permit()) return false;
    if (publicRevision.current?.id === goal.id && publicRevision.current.revision !== authRevision) return false;
    publicRevision.current = { id: goal.id, revision: authRevision };
    if (current.current.publicGoal?.id === goal.id && current.current.publicGoal.status !== 'pending') return false;
    return publicSave({ ...current.current, publicGoal: goal }, permit, current.current);
  }
  async function consumePublicGoal(id: string, permit: () => boolean, cityId?: string) {
    const before = current.current, goal = before.publicGoal;
    if (goal?.id !== id || goal.status !== 'pending' || !permit()) return null;
    const value = { ...before, ...(cityId ? { cityId, storyCompleted: true } : {}), publicGoal: { ...goal, status: 'consumed' as const } };
    return await publicSave(value, permit, before) ? goal.path : null;
  }
  async function cancelPublicGoal(id: string) {
    const before = current.current, goal = before.publicGoal;
    if (goal?.id !== id) return true; // Never cancel a newer goal.
    return publicSave({ ...before, publicGoal: { ...goal, status: 'cancelled' } }, () => current.current.publicGoal?.id === id, before);
  }
  return <Context.Provider value={{ preferences, hydrated, storageError, publicStorageReady,
    retryHydration, claimPublicGoal, consumePublicGoal, cancelPublicGoal,
    publicGoalRevision: id => publicRevision.current?.id === id ? publicRevision.current.revision : null,
    finishStory: () => save(completeStory(current.current)),
    chooseCity: id => save({ ...current.current, storyCompleted: true, cityId: id }),
  }}>{children}</Context.Provider>;
}
export function usePreferences() {
  const state = useContext(Context);
  if (!state) throw new Error('PreferencesProvider missing');
  return state;
}
