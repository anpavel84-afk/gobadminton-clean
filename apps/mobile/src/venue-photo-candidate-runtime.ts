/** Picker + 3:1 cover prepare for optional venue photo candidate — reuses profile-avatar cover primitives. */
import {
  createExpoAvatarRuntime,
  pickOwnAvatarAsset,
  prepareOwnCoverDerivative,
  releaseOwnedPickerAsset,
  type PickedAvatarAsset,
} from './profile-avatar-runtime.ts';
import type { AvatarDerivative } from './profile-avatar.ts';
import { AvatarSourceError } from './profile-avatar.ts';
import { VENUE_CANDIDATE_UPLOAD_MAX_BYTES } from './venue-photo-candidate.ts';

export { createExpoAvatarRuntime };
export type VenueCandidatePickerAsset = PickedAvatarAsset;

/** System single-file library pick — no blanket photos permission. */
export async function pickVenueCandidateAsset(
  retired: () => boolean,
  runtime = createExpoAvatarRuntime(),
): Promise<VenueCandidatePickerAsset | 'cancelled'> {
  return pickOwnAvatarAsset(runtime, retired);
}

/**
 * Exact 1200×400 cover derivative ≤ 512KiB — same sanitization path as profile/game cover.
 * `retainSource: true` keeps the app-owned picker cache across crop tweaks for the field draft
 * lifetime; callers must releaseOwnedPickerAsset on replace/clear/unmount. Never deletes library originals.
 */
export async function prepareVenueCandidateDerivative(
  asset: VenueCandidatePickerAsset,
  crop: { x: number; y: number },
  retired: () => boolean,
  runtime = createExpoAvatarRuntime(),
): Promise<AvatarDerivative> {
  try {
    return await prepareOwnCoverDerivative(runtime, asset, crop, retired, {
      maxBytes: VENUE_CANDIDATE_UPLOAD_MAX_BYTES,
      retainSource: true,
    });
  } catch (error) {
    if (error instanceof AvatarSourceError) throw error;
    throw new AvatarSourceError(
      'Не удалось подготовить фрагмент фото площадки 1200×400. Выберите другое фото.',
    );
  }
}

export function releaseVenueCandidatePickerAsset(
  asset: VenueCandidatePickerAsset | null | undefined,
  runtime = createExpoAvatarRuntime(),
) {
  if (!asset) return;
  releaseOwnedPickerAsset(runtime, asset);
}
