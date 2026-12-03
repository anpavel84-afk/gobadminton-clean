import type * as ExpoFileSystemModule from 'expo-file-system';
import type { AuthDependencies } from './auth-coordinator.ts';

/** Lives in the app Documents container, which iOS wipes on uninstall while Keychain items survive. */
export const IOS_INSTALL_MARKER = 'gobadminton.install-marker.v1';

export type ReinstallGuardDeps = {
  os: string;
  markerExists: () => boolean | Promise<boolean>;
  writeMarker: () => void | Promise<void>;
  deleteSession: () => Promise<void>;
};

/** Share in-flight/successful runs; reject unconfirmed deletion and allow a later retry. No-op off iOS. */
export function createReinstallGuard(deps: ReinstallGuardDeps): () => Promise<void> {
  let run: Promise<void> | undefined;
  return () => (run ??= (deps.os === 'ios' ? clearSessionOnFreshInstall(deps) : Promise.resolve()).catch(error => {
    run = undefined;
    throw error;
  }));
}

async function clearSessionOnFreshInstall(deps: ReinstallGuardDeps): Promise<void> {
  let present: boolean;
  // An unreadable marker counts as a fresh install: a lost session is recoverable, a restored stale one is not.
  try { present = await deps.markerExists(); } catch { present = false; }
  if (present) return;
  // Without a confirmed delete, reject before any session access and leave the marker absent for retry.
  await deps.deleteSession();
  try { await deps.writeMarker(); } catch { /* Unwritable marker: the next launch clears again instead of crashing. */ }
}

/** The production store boundary must await the same guard before either Keychain operation. */
export function guardSessionStore(guard: () => Promise<void>, store: AuthDependencies['store']): AuthDependencies['store'] {
  return {
    getItem: async key => { await guard(); return store.getItem(key); },
    setItem: async (key, value) => { await guard(); return store.setItem(key, value); },
  };
}

/** Live iOS adapter; expo-file-system is required lazily so it is only loaded when the guard actually runs. */
export function createExpoReinstallGuard(os: string, deleteSession: () => Promise<void>): () => Promise<void> {
  const marker = () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { File, Paths } = require('expo-file-system') as typeof ExpoFileSystemModule;
    return new File(Paths.document, IOS_INSTALL_MARKER);
  };
  return createReinstallGuard({ os, deleteSession, markerExists: () => marker().exists, writeMarker: () => marker().write('1') });
}
