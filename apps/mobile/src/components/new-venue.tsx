import { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { nativeAuth } from '../auth-runtime.ts';
import {
  NEW_VENUE_COPY, canSubmitNewVenue,
} from '../new-venue.ts';
import { colors } from '../theme.ts';
import { GameField, OutlineButton } from './create-game-controls.tsx';
import { Label, PrimaryButton, TextButton } from './ui.tsx';

/** Bounded create-game «Новая площадка» panel — web fields + native tokens; no confirm-distinct / photos. */
export function NewVenuePanel({ disabled = false }: { disabled?: boolean }) {
  const owner = nativeAuth.newVenue;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  if (state.mode === 'idle' && !state.command) return null;

  const locked = disabled || state.command?.status === 'sending' || state.command?.status === 'unknown';
  const submitEnabled = !locked && state.mode === 'compose' && canSubmitNewVenue(state.draft);

  return <View style={{ gap: 16 }} accessibilityLabel={NEW_VENUE_COPY.title}>
    <Label accessibilityRole="header" style={{ textAlign: 'left', fontWeight: '700' }}>{NEW_VENUE_COPY.title}</Label>
    <Label style={{ textAlign: 'left', color: colors.secondary }}>{NEW_VENUE_COPY.bookingNote}</Label>

    {state.command?.status === 'unknown' ? <>
      <Label accessibilityRole="alert" style={{ textAlign: 'left' }}>{state.notice ?? NEW_VENUE_COPY.unknown}</Label>
      <PrimaryButton title={NEW_VENUE_COPY.reconcile} disabled={disabled} onPress={() => { void owner.reconcile(); }} />
    </> : null}

    {state.mode === 'duplicate' && !state.command ? <>
      <Label accessibilityRole="header" style={{ textAlign: 'left', fontWeight: '600' }}>{NEW_VENUE_COPY.duplicateTitle}</Label>
      <Label style={{ textAlign: 'left', color: colors.secondary }}>{NEW_VENUE_COPY.duplicateHint}</Label>
      {state.candidates.map(c => (
        <View key={c.id} style={{ gap: 4, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line }}>
          <Label style={{ textAlign: 'left', fontWeight: '700' }}>{c.name}</Label>
          <Label style={{ textAlign: 'left', color: colors.secondary, fontSize: 14, lineHeight: 20 }}>{c.address}</Label>
          <TextButton title={NEW_VENUE_COPY.selectCandidate} disabled={locked}
            onPress={() => { owner.selectCandidate(c.id); }} />
        </View>
      ))}
      <OutlineButton title={NEW_VENUE_COPY.editFields} disabled={locked} onPress={() => owner.editAfterDuplicate()} />
    </> : null}

    {(state.mode === 'compose' || state.command?.status === 'sending') && state.command?.status !== 'unknown' ? <>
      <GameField label={NEW_VENUE_COPY.name} value={state.draft.name}
        onChange={name => owner.updateDraft({ name })} maxLength={300} />
      <GameField label={NEW_VENUE_COPY.address} value={state.draft.address}
        onChange={address => owner.updateDraft({ address })} maxLength={1000} />
      <GameField label={NEW_VENUE_COPY.latitude} value={state.draft.latitude}
        onChange={latitude => owner.updateDraft({ latitude })} numeric maxLength={16} />
      <GameField label={NEW_VENUE_COPY.longitude} value={state.draft.longitude}
        onChange={longitude => owner.updateDraft({ longitude })} numeric maxLength={16} />
      {state.notice ? <Label accessibilityRole="alert" style={{ textAlign: 'left' }}>{state.notice}</Label> : null}
      {state.command?.status === 'sending'
        ? <Label accessibilityState={{ busy: true }} style={{ textAlign: 'left' }}>{NEW_VENUE_COPY.sending}</Label>
        : <>
          <PrimaryButton title={NEW_VENUE_COPY.submit} disabled={!submitEnabled}
            onPress={() => { void owner.submit(); }} />
          <OutlineButton title={NEW_VENUE_COPY.cancel} disabled={locked} onPress={() => owner.close()} />
        </>}
    </> : null}
  </View>;
}
