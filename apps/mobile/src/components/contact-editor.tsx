import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { AppState, Platform, Pressable, TextInput } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../auth.tsx';
import { nativeAuth } from '../auth-runtime.ts';
import {
  invitationRouteProgressLabel,
  invitationRouteUnknownOwned,
  type InvitationOrigin,
} from '../invitation-authoring.ts';
import { colors } from '../theme.ts';
import { BackLink, Header, Label, Loading, Page, PrimaryButton, TextButton, styles } from './ui.tsx';
import { InvitationChooser } from './invitation-chooser.tsx';

function useContact(target: string, composer = false) {
  const auth = useAuth(), owner = auth.contact;
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  const actor = state.actor;
  useFocusEffect(useCallback(() => {
    if (auth.status === 'authenticated' && actor) void (composer ? owner.openComposer(target) : owner.open(target));
    return () => {
      owner.blur();
    };
  }, [owner, target, auth.status, actor, composer]));
  return { auth, owner, state, current: state.target === target && !!state.actor };
}
export function NativeContactAction({ target }: { target: string }) {
  const { auth, owner, state, current } = useContact(target), router = useRouter();
  if (auth.status === 'guest') return <PrimaryButton title="Войти, чтобы написать" onPress={() => { void auth.signIn(`/messages/new/${target}`); }} />;
  if (auth.status !== 'authenticated') return <Label>Проверьте вход, чтобы написать.</Label>;
  if (!current || state.status === 'loading') return <PrimaryButton title="Проверяем…" disabled />;
  if (state.status === 'ready' || state.status === 'existing') {
    const label = state.contact?.state === 'accepted' ? 'К переписке' : state.status === 'existing' ? 'Открыть' : 'Написать';
    return <PrimaryButton title={label} onPress={() => {
      if (owner.getSnapshot() !== state) return;
      // Only a validated header can select an existing direct destination.
      if (state.conversation && !state.command) router.push(`/messages/direct/${state.conversation.id}`);
      else router.push(`/messages/new/${target}`);
    }} />;
  }
  return <><Label>{state.notice ?? 'Общение сейчас недоступно'}</Label><TextButton title="Проверить снова" onPress={() => { void owner.openComposer(target); }} /></>;
}
export function ContactEditor({ target }: { target: string }) {
  const { auth, owner, state, current } = useContact(target, true), router = useRouter();
  const conversation = current && state.status === 'existing' && !state.command ? state.conversation : null;
  const [chooser, setChooser] = useState(false);
  const inviteTrigger = useRef<ComponentRef<typeof Pressable>>(null);
  /** Captured new-contact origin lease — late cleanup must not re-read a foreign surface. */
  const inviteLeaseRef = useRef<InvitationOrigin | null>(null);
  const inviteAuthoring = useSyncExternalStore(
    nativeAuth.invitationAuthoring.subscribe,
    nativeAuth.invitationAuthoring.getSnapshot,
    nativeAuth.invitationAuthoring.getSnapshot,
  );
  const releaseOwnedInvite = useCallback(() => {
    const lease = inviteLeaseRef.current;
    if (lease) nativeAuth.invitationAuthoring.closeOwnedOrigin(lease);
  }, []);
  useEffect(() => {
    if (auth.status === 'authenticated' && conversation && owner.getSnapshot() === state) router.replace(`/messages/direct/${conversation.id}`);
  }, [auth.status, conversation, router, owner, state]);
  const directoryInviteOk = current
    && auth.status === 'authenticated'
    && owner.mayInviteFromDirectory(target, state.actor, state.viewGeneration);
  // Focus-owned lease + AppState — unfocused Stack hosts must not openComposer / overwrite lease / retire.
  useFocusEffect(useCallback(() => {
    if (directoryInviteOk) {
      inviteLeaseRef.current = Object.freeze({
        kind: 'new-contact' as const,
        peerId: target,
        viewGeneration: state.viewGeneration,
      });
    }
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active') {
        setChooser(false);
        releaseOwnedInvite();
        if (current) owner.retireDirectoryInviteAuthority();
      } else if (auth.status === 'authenticated' && current) {
        void owner.openComposer(target);
      }
    });
    return () => {
      sub.remove();
      setChooser(false);
      releaseOwnedInvite();
    };
  }, [directoryInviteOk, target, state.viewGeneration, auth.status, current, owner, releaseOwnedInvite]));
  // First-message command / lost directory permit close chooser; inviteBusy alone does not.
  useEffect(() => {
    if (!chooser) return;
    if (state.command || !directoryInviteOk) {
      setChooser(false);
      releaseOwnedInvite();
    }
  }, [chooser, state.command, directoryInviteOk, releaseOwnedInvite]);
  const command = state.command, ownCommand = command?.packet.body.targetPublicPlayerId === target;
  const text = current ? state.drafts[target] ?? '' : '';
  const inviteBusy = inviteAuthoring.checking || inviteAuthoring.command?.status === 'sending';
  const canOpenInvite = directoryInviteOk && !inviteBusy;
  // Route-scoped progress — A checking/sending must not paint on B (incl. under directory loading).
  const inviteOutsideProgress = !chooser
    ? invitationRouteProgressLabel(inviteAuthoring, target, state.actor)
    : null;
  // Actor/peer-scoped UNKNOWN — visible while directory refresh is pending (no new-send authority needed).
  const ownInviteUnknown = !chooser && invitationRouteUnknownOwned(inviteAuthoring, target, state.actor);
  const inviteOrigin = {
    kind: 'new-contact' as const,
    peerId: target,
    viewGeneration: state.viewGeneration,
  };
  const inviteRecovery = <>
    {inviteOutsideProgress && <Label accessibilityLiveRegion="polite">{inviteOutsideProgress}</Label>}
    {ownInviteUnknown && inviteAuthoring.notice && <Label accessibilityRole="alert">{inviteAuthoring.notice}</Label>}
    {ownInviteUnknown && <PrimaryButton title="Проверить тем же запросом" onPress={() => { void nativeAuth.invitationAuthoring.retry(); }} />}
  </>;
  return <Page keyboard header={<Header />}>
    <BackLink title="← К сообщениям" onPress={() => router.canGoBack() ? router.back() : router.replace('/messages')} accessibilityLabel="Назад к сообщениям" />
    <Label accessibilityRole="header">Сообщение</Label>
    {auth.status !== 'authenticated' ? <><Label>Войдите, чтобы написать.</Label><PrimaryButton title="Войти" onPress={() => { void auth.signIn(`/messages/new/${target}`); }} /></>
      : <>
        {inviteRecovery}
        {!current || state.status === 'loading' ? <Loading title="Загружаем профиль…" />
          : <>
            {state.player && <Label>{state.player.displayName}</Label>}
            {(state.status === 'ready' || ownCommand) && <>
              <TextInput accessibilityLabel="Текст сообщения" multiline maxLength={2000} value={text} editable={!command}
                placeholder="Сообщение" onChangeText={value => owner.draft(target, value, state.actor, state.viewGeneration)} style={styles.input}
                textContentType={Platform.OS === 'ios' ? 'none' : undefined}
                autoCorrect={Platform.OS === 'ios' ? false : undefined}
                returnKeyType={Platform.OS === 'ios' ? 'default' : undefined} />
              {!command && <PrimaryButton title="Отправить" disabled={!text.trim() || text.trim().length > 2000} onPress={() => { void owner.send(target, state.actor, state.viewGeneration); }} />}
            </>}
            {directoryInviteOk ? <Pressable
              ref={inviteTrigger}
              accessibilityRole="button"
              accessibilityLabel="Пригласить на игру"
              accessibilityState={{ disabled: !canOpenInvite }}
              disabled={!canOpenInvite}
              onPress={() => { if (canOpenInvite) setChooser(true); }}
              style={({ pressed }) => [styles.textButton, { opacity: canOpenInvite ? 1 : 0.5 }, canOpenInvite && pressed && { backgroundColor: colors.paper }]}>
              <Label style={{ color: colors.ink, textAlign: 'center' }}>Пригласить на игру</Label>
            </Pressable> : null}
            {state.notice && <Label accessibilityLiveRegion="polite">{state.notice}</Label>}
            {ownCommand && command?.status === 'unknown' && <PrimaryButton title="Проверить результат" onPress={() => { void owner.reconcile(target, state.actor, state.viewGeneration); }} />}
            {ownCommand && command?.status === 'sending' && <Label>Отправляем…</Label>}
            {command && !ownCommand && <><Label>Сначала проверьте результат прежнего сообщения.</Label><TextButton title="К прежнему сообщению" onPress={() => router.replace(`/messages/new/${command.packet.body.targetPublicPlayerId}`)} /></>}
            {!command && (state.status === 'error' || state.status === 'unavailable') && <TextButton title="Проверить снова" onPress={() => { void owner.openComposer(target); }} />}
            {directoryInviteOk || chooser ? <InvitationChooser
              origin={inviteOrigin}
              visible={chooser}
              onClose={() => setChooser(false)}
              returnFocusRef={inviteTrigger}
            /> : null}
          </>}
      </>}
  </Page>;
}
