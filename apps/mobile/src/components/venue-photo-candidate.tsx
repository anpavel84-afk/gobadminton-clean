import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image, View } from 'react-native';
import { nativeAuth } from '../auth-runtime.ts';
import {
  VENUE_CANDIDATE_COPY,
  isCandidateEvidence,
  type CandidateEvidence,
} from '../venue-photo-candidate.ts';
import {
  createExpoAvatarRuntime,
  pickVenueCandidateAsset,
  prepareVenueCandidateDerivative,
  releaseVenueCandidatePickerAsset,
  type VenueCandidatePickerAsset,
} from '../venue-photo-candidate-runtime.ts';
import { colors } from '../theme.ts';
import { GameField, OutlineButton } from './create-game-controls.tsx';
import { Label, PrimaryButton } from './ui.tsx';

function step(value: number, delta: number) {
  return Math.min(1, Math.max(0, Math.round((value + delta) * 10) / 10));
}

function bytesToDataUri(bytes: Uint8Array, mime: string): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${globalThis.btoa(binary)}`;
}

/** Optional official venue photo proposal — accepted-web VenueCandidatePhotoField contract. */
export function VenuePhotoCandidateField({
  disabled = false,
  compact = false,
}: {
  disabled?: boolean;
  compact?: boolean;
}) {
  const owner = nativeAuth.venuePhotoCandidate;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  const [asset, setAsset] = useState<VenueCandidatePickerAsset | null>(null);
  const assetRef = useRef<VenueCandidatePickerAsset | null>(null);
  const prepareGen = useRef(0);
  const pickGen = useRef(0);
  const authorityKey = `${state.actor?.actorId ?? ''}:${state.actor?.sessionId ?? ''}:${state.actor?.generation ?? ''}:${state.host}`;

  const locked = disabled || state.busy
    || state.stage === 'sending' || state.stage === 'unknown'
    || state.receipt?.status === 'awaiting_review';
  const showEditor = !compact || (state.canCorrectUpload && state.stage !== 'failed');

  useEffect(() => {
    assetRef.current = asset;
  }, [asset]);

  useEffect(() => () => {
    releaseVenueCandidatePickerAsset(assetRef.current);
    assetRef.current = null;
  }, []);

  // Actor / logout / city-host reset clears local private picker asset — late callbacks cannot revive it.
  useEffect(() => {
    releaseVenueCandidatePickerAsset(assetRef.current);
    assetRef.current = null;
    setAsset(null);
    prepareGen.current += 1;
    pickGen.current += 1;
  }, [authorityKey]);

  // Prepare once per admitted asset/crop — foregroundGen restarts after OS background return.
  // Do not depend on stage (prepared must settle without a render loop).
  useEffect(() => {
    if (!asset || locked) return;
    const permit = owner.captureLocalPermit();
    // Wait for genuine foreground; pending identity survives AppState, live admits the result.
    if (!permit || !owner.localPermitLive(permit)) return;
    const gen = ++prepareGen.current;
    const crop = { x: state.crop.x, y: state.crop.y };
    owner.markPreparing(permit);
    let cancelled = false;
    const timer = setTimeout(() => {
      void prepareVenueCandidateDerivative(
        asset,
        crop,
        () => cancelled || prepareGen.current !== gen || !owner.localPermitPending(permit),
      ).then(derivative => {
        if (cancelled || prepareGen.current !== gen || !owner.localPermitLive(permit)) return;
        owner.setPrepared(derivative, false, permit);
      }, () => {
        if (cancelled || prepareGen.current !== gen || !owner.localPermitLive(permit)) return;
        owner.setPrepared(null, true, permit);
      });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [asset, state.crop.x, state.crop.y, owner, locked, state.foregroundGen]);

  if (!state.actor) return null;
  if (compact && !owner.shouldShow()) return null;

  const previewUri = state.preview && state.previewMime
    ? bytesToDataUri(state.preview, state.previewMime)
    : null;

  const textFields: Array<{
    key: keyof Pick<CandidateEvidence, 'creditText' | 'creditUrl' | 'sourceUrl' | 'sourceAuthor' | 'permissionBasis'>;
    label: string;
    max: number;
  }> = [
    { key: 'creditText', label: VENUE_CANDIDATE_COPY.creditText, max: 120 },
    { key: 'creditUrl', label: VENUE_CANDIDATE_COPY.creditUrl, max: 300 },
    { key: 'sourceUrl', label: VENUE_CANDIDATE_COPY.sourceUrl, max: 300 },
    { key: 'sourceAuthor', label: VENUE_CANDIDATE_COPY.sourceAuthor, max: 120 },
    { key: 'permissionBasis', label: VENUE_CANDIDATE_COPY.permissionBasis, max: 600 },
  ];

  return <View style={{ gap: 12 }} accessibilityLabel={VENUE_CANDIDATE_COPY.title}>
    <Label accessibilityRole="header" style={{ textAlign: 'left', fontWeight: '700' }}>
      {VENUE_CANDIDATE_COPY.title}
    </Label>
    <Label style={{ textAlign: 'left', color: colors.secondary }}>{VENUE_CANDIDATE_COPY.hint}</Label>

    {compact && state.canCorrectUpload && state.stage === 'failed' ? (
      <OutlineButton title="Исправить фото площадки" disabled={locked}
        onPress={() => { owner.edit(); }} />
    ) : null}

    {showEditor ? <>
      <OutlineButton title={VENUE_CANDIDATE_COPY.pick} disabled={locked} onPress={() => {
        if (locked) return;
        const permit = owner.captureLocalPermit();
        if (!permit) return;
        owner.edit();
        const gen = ++pickGen.current;
        const runtime = createExpoAvatarRuntime();
        void pickVenueCandidateAsset(
          () => pickGen.current !== gen || !owner.localPermitPending(permit),
          runtime,
        ).then(picked => {
          // Pending identity admits the pick across OS background; prepare waits for foregroundGen.
          if (pickGen.current !== gen || !owner.localPermitPending(permit)) {
            if (picked !== 'cancelled') releaseVenueCandidatePickerAsset(picked, runtime);
            return;
          }
          if (picked === 'cancelled') return;
          releaseVenueCandidatePickerAsset(assetRef.current, runtime);
          setAsset(picked);
          owner.setCrop({ x: 0.5, y: 0.5 });
        }, () => {
          if (pickGen.current !== gen || !owner.localPermitPending(permit)) return;
        });
      }} />
      <Label style={{ textAlign: 'left', color: colors.secondary, fontSize: 14, lineHeight: 20 }}>
        {VENUE_CANDIDATE_COPY.formats}
      </Label>

      {asset || state.prepared ? <>
        <View style={{ gap: 8 }}>
          <Label style={{ textAlign: 'left' }}>{VENUE_CANDIDATE_COPY.horizontal}</Label>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <OutlineButton title="−" disabled={locked} onPress={() => owner.setCrop({ ...state.crop, x: step(state.crop.x, -0.1) })} />
            <OutlineButton title="+" disabled={locked} onPress={() => owner.setCrop({ ...state.crop, x: step(state.crop.x, 0.1) })} />
          </View>
          <Label style={{ textAlign: 'left' }}>{VENUE_CANDIDATE_COPY.vertical}</Label>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <OutlineButton title="−" disabled={locked} onPress={() => owner.setCrop({ ...state.crop, y: step(state.crop.y, -0.1) })} />
            <OutlineButton title="+" disabled={locked} onPress={() => owner.setCrop({ ...state.crop, y: step(state.crop.y, 0.1) })} />
          </View>
        </View>
        {textFields.map(field => (
          <GameField key={field.key} label={field.label}
            value={state.evidence[field.key] ?? ''}
            maxLength={field.max}
            onChange={value => owner.updateEvidence({
              [field.key]: field.key === 'sourceAuthor' ? (value || null) : value,
            })} />
        ))}
        <Label style={{ textAlign: 'left', color: colors.secondary }}>{VENUE_CANDIDATE_COPY.evidenceNote}</Label>
        <OutlineButton
          title={state.rights ? `✓ ${VENUE_CANDIDATE_COPY.rights}` : VENUE_CANDIDATE_COPY.rights}
          disabled={locked}
          onPress={() => owner.setRights(!state.rights)}
        />
        <PrimaryButton title={VENUE_CANDIDATE_COPY.confirm}
          disabled={locked || !state.prepared || !state.rights || !isCandidateEvidence(state.evidence)}
          onPress={() => { owner.confirm(); }} />
        <OutlineButton title={VENUE_CANDIDATE_COPY.clear} disabled={locked} onPress={() => {
          releaseVenueCandidatePickerAsset(asset);
          setAsset(null);
          owner.clear();
        }} />
      </> : null}
    </> : null}

    {previewUri ? (
      <Image
        source={{ uri: previewUri }}
        accessibilityLabel={state.receipt ? 'Приватное фото площадки на рассмотрении' : 'Подготовленный фрагмент фото площадки'}
        style={{ width: '100%', aspectRatio: 3, backgroundColor: colors.line }}
        resizeMode="cover"
      />
    ) : null}

    <Label
      accessibilityRole={state.notice ? 'alert' : undefined}
      accessibilityState={state.stage === 'sending' || state.stage === 'preparing' ? { busy: true } : undefined}
      style={{ textAlign: 'left' }}
    >
      {state.stage === 'preparing' ? VENUE_CANDIDATE_COPY.preparing
        : state.stage === 'sending' ? VENUE_CANDIDATE_COPY.sending
          : (state.notice ?? '')}
    </Label>

    {state.canonicalVenueId ? (
      <Label style={{ textAlign: 'left', color: colors.secondary }}>{VENUE_CANDIDATE_COPY.venueSaved}</Label>
    ) : null}

    {state.stage === 'confirmed' && state.canonicalVenueId ? (
      <PrimaryButton title={VENUE_CANDIDATE_COPY.send} disabled={disabled} onPress={() => owner.send()} />
    ) : null}
    {state.stage === 'unknown' ? (
      <OutlineButton title={VENUE_CANDIDATE_COPY.retry} disabled={disabled} onPress={() => owner.retry()} />
    ) : null}
    {state.receipt ? <>
      <Label style={{ textAlign: 'left' }}>
        Статус: {VENUE_CANDIDATE_COPY.statusLabel(state.receipt.status)}
      </Label>
      <OutlineButton title={VENUE_CANDIDATE_COPY.refresh} disabled={disabled || state.busy}
        onPress={() => owner.refresh()} />
      {state.receipt.status === 'awaiting_review' && state.stage !== 'unknown' ? (
        <OutlineButton title={VENUE_CANDIDATE_COPY.withdraw} disabled={disabled || state.busy}
          onPress={() => owner.withdraw()} />
      ) : null}
    </> : null}
  </View>;
}
