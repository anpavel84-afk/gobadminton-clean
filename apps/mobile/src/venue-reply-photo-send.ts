import type { Actor } from './participation.ts';
import type { VenueCommunityCoordinator } from './venue-community-coordinator.ts';
import { commentText } from './venue-community.ts';

/** A press binds the staged IDs to the exact live actor, venue and parent. */
export function sendVenuePhotoReply(
  owner: VenueCommunityCoordinator,
  binding: { actor: Actor; venueId: string; canonicalVenueId: string; parentId: string },
  text: string,
  photos: { checking: boolean; canSend: (text: string) => boolean; takeReadyIds: (now: number) => string[]; recheckExpiry: (now: number) => void },
  remember: (key: string, ids: readonly string[]) => void,
  isLive: () => boolean,
  now = Date.now(),
): boolean {
  const live = owner.getSnapshot();
  if (!isLive() || owner.busy() || photos.checking || !photos.canSend(text) || !live.actor || !live.scope
    || live.actor.actorId !== binding.actor.actorId || live.actor.sessionId !== binding.actor.sessionId
    || live.actor.generation !== binding.actor.generation || live.venueId !== binding.venueId
    || live.scope.canonicalVenueId !== binding.canonicalVenueId) return false;
  const ids = photos.takeReadyIds(now);
  if (text.trim()) {
    try { commentText(text); } catch { return false; }
  } else if (!ids.length) {
    photos.recheckExpiry(now);
    return false;
  }
  const packet = owner.review({ kind: 'create', text, parentCommentId: binding.parentId,
    parentEntityId: binding.canonicalVenueId, ...(ids.length ? { photoIds: ids } : {}) });
  if (!packet) return false;
  if (ids.length) remember(packet.key, ids);
  void owner.commit(packet.key);
  return true;
}
