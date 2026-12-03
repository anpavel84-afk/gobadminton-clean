import { sameActor, type Actor } from './participation.ts';
import type { VenueCommunityCoordinator } from './venue-community-coordinator.ts';
import type { Comment } from './venue-community.ts';
import { isPhotoReceipt, type VenueCommentPhotoReceipt } from './venue-comment-photos.ts';

type EditContext = Readonly<{ actor: Actor; venueId: string; canonicalVenueId: string; comment: Comment }>;
type Staged = { takeReadyReceipts: () => VenueCommentPhotoReceipt[] | null };

/** Explicit press: retain the exact edit context and only current, approved stages. */
export function sendVenuePhotoEdit(owner: VenueCommunityCoordinator, context: EditContext, text: string,
  retainedIds: readonly string[], photos: Staged): boolean {
  const state = owner.getSnapshot();
  if (!sameActor(state.actor, context.actor) || state.venueId !== context.venueId
    || state.scope?.canonicalVenueId !== context.canonicalVenueId) return false;
  const staged = photos.takeReadyReceipts();
  if (!staged || staged.some(receipt => !isPhotoReceipt(receipt, context.canonicalVenueId, 'ready'))) return false;
  const packet = owner.review({kind:'edit', comment:context.comment, text,
    photoIds:[...retainedIds, ...staged.map(receipt => receipt.id)], stagedPhotos:staged});
  if (!packet) return false;
  void owner.commit(packet.key);
  return true;
}
