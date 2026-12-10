/** A public read goal is separate from credentials and actor-bound auth-return goals. */
export type PublicPath = `/games/${string}` | `/players/${string}`;
export type PublicGoal = Readonly<{ version: 1; id: string; path: PublicPath; status: 'pending' | 'consumed' | 'cancelled' }>;
export type PublicEntryOwnership = Readonly<{ ready: boolean; owned: boolean; revision: string; route: string; epoch: number }>;
export type PublicLink = Readonly<{ goal: PublicGoal; blocked: boolean; authRevision: string; authReady: boolean; authEpoch: number }>;
export function publicDetailPath(raw: unknown): PublicPath | null {
  if (typeof raw !== 'string') return null;
  const match = /^\/(games|players)\/([A-Za-z0-9_-]{1,128})$/.exec(raw);
  if (!match || match[0] !== raw || (match[1] === 'games' ? ['create', 'map', 'manage'] : ['browse']).includes(match[2]!)) return null;
  return raw as PublicPath;
}
export function classifyPublicLink(raw: string): { kind: 'target'; path: PublicPath } | { kind: 'invalid' | 'unclaimed' } {
  // Entire raw text is checked before URL can normalize ports, controls or traversal.
  const prefix = 'https://dev.gobadminton.ru';
  const path = raw.startsWith(prefix) ? publicDetailPath(raw.slice(prefix.length)) : null;
  if (path) return { kind: 'target', path };
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) return { kind: 'unclaimed' }; // Existing internal navigation keeps its owner.
  if (/^https:\/\/dev\.gobadminton\.ru\/games(?:\/map)?(?:\?[^#]*)?$/.test(raw)
      && !/[\s\\%]/.test(raw)) return { kind: 'unclaimed' }; // Existing list/map filter contract.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) || raw.startsWith('//')) return { kind: 'invalid' };
  return { kind: 'invalid' };
}
export function parsePublicGoal(raw: unknown): PublicGoal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).sort().join(',') !== 'id,path,status,version' || row.version !== 1
    || typeof row.id !== 'string' || (row.id.length < 1 || row.id.length > 80 || /[^A-Za-z0-9_-]/.test(row.id))
    || !publicDetailPath(row.path) || !['pending', 'consumed', 'cancelled'].includes(String(row.status))) return null;
  return { version: 1, id: row.id, path: row.path as PublicPath, status: row.status as PublicGoal['status'] };
}
let incoming: PublicLink | null = null;
let sequence = 0;
const listeners = new Set<() => void>();
export const getPublicLink = () => incoming;
export const subscribePublicLinks = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function stagePublicLink(path: PublicPath, blocked: boolean, authRevision: string, authReady: boolean, authEpoch: number) {
  if (incoming?.goal.path === path && incoming.blocked === blocked && incoming.authRevision === authRevision && incoming.authReady === authReady && incoming.authEpoch === authEpoch) return;
  incoming = { goal: { version: 1, id: `link_${Date.now()}_${++sequence}`, path, status: 'pending' }, blocked, authRevision, authReady, authEpoch };
  for (const listener of listeners) listener();
}
/** Caller has already durably consumed/cancelled, or explicitly dismissed a blocked link. */
export function retirePublicLink(id: string) {
  if (incoming?.goal.id === id) { incoming = null; for (const listener of listeners) listener(); }
}

/** Ready captures require exact revision. Initial hydration may change snapshots, never the existing auth epoch. */
export function publicLinkMatchesOwnership(link: PublicLink, owner: PublicEntryOwnership): boolean {
  return !link.blocked && owner.ready && !owner.owned && (link.authReady
    ? link.authRevision === owner.revision
    : Number.isSafeInteger(link.authEpoch) && link.authEpoch === owner.epoch);
}
