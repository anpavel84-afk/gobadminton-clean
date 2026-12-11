import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import type { PropsWithChildren } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { useRouter } from 'expo-router';
import { nativeAuth } from './auth-runtime.ts';
import { IOS_AUTH_UNSUPPORTED, iosAuthSessionSupported } from './ios-auth.ts';
import { NATIVE_REDIRECT, isNativeCallback } from './native-auth-protocol.ts';
import type { PublicRoleLocalGoal } from './native-auth-protocol.ts';
import type { MessagesCoordinator } from './messages-coordinator.ts';
import type { PlayersCoordinator } from './players.ts';
import type { ParticipationCoordinator } from './participation.ts';
import type { PrivateGameVenueContactsCoordinator } from './private-game-venue-contacts.ts';
import type { AuthSnapshot } from './auth-coordinator.ts';

type AuthContext = AuthSnapshot & { notificationPreferences: typeof nativeAuth.notificationPreferences; postgame: typeof nativeAuth.postgame; safety: typeof nativeAuth.safety; contact: typeof nativeAuth.contact; profile: typeof nativeAuth.profile; avatar: typeof nativeAuth.avatar; cover: typeof nativeAuth.cover; gameManagement: typeof nativeAuth.gameManagement; gameCover: typeof nativeAuth.gameCover; players: PlayersCoordinator; messages: MessagesCoordinator; participation: ParticipationCoordinator; privateGameVenueContacts: PrivateGameVenueContactsCoordinator; signIn: (returnPath?: string | null, goal?: PublicRoleLocalGoal | null) => Promise<void>; signInUnavailable: string | null;
  chooseEmailChange:typeof nativeAuth.chooseEmailChange; issueEmailChange:typeof nativeAuth.issueEmailChange; resendEmailChange:typeof nativeAuth.resendEmailChange; verifyEmailChange:typeof nativeAuth.verifyEmailChange; refreshEmailChange:typeof nativeAuth.refreshEmailChange; cancelEmailChange:typeof nativeAuth.cancelEmailChange;
  chooseEmailUnlink: typeof nativeAuth.chooseEmailUnlink; confirmEmailUnlink: typeof nativeAuth.confirmEmailUnlink; cancelEmailUnlink: typeof nativeAuth.cancelEmailUnlink;
  chooseEmailLink: typeof nativeAuth.chooseEmailLink; issueEmailLink: typeof nativeAuth.issueEmailLink; resendEmailLink: typeof nativeAuth.resendEmailLink; verifyEmailLink: typeof nativeAuth.verifyEmailLink; refreshEmailLink: typeof nativeAuth.refreshEmailLink; cancelEmailLink: typeof nativeAuth.cancelEmailLink;
  chooseAttach: typeof nativeAuth.chooseAttach; startAttachBrowser: () => Promise<void>; confirmAttach: typeof nativeAuth.confirmAttach; cancelAttach: typeof nativeAuth.cancelAttach; loadAttachMethods: typeof nativeAuth.loadAttachMethods;
  chooseDetach: typeof nativeAuth.chooseDetach; startDetachBrowser: () => Promise<void>; confirmDetach: typeof nativeAuth.confirmDetach; cancelDetach: typeof nativeAuth.cancelDetach;
  claimPublicRoleGoal: () => Promise<PublicRoleLocalGoal | null>;
  logout: () => Promise<void>; cancel: () => Promise<void>; validate: () => Promise<void>;
  loadAuthMethods: () => Promise<void>; retireAuthMethods: () => void;
  loadSessions: () => Promise<void>; revokeSession: (id: string | null) => Promise<void> };
const Context = createContext<AuthContext | null>(null);
const iosSignInUnavailable = Platform.OS === 'ios' && !iosAuthSessionSupported(Platform.Version) ? IOS_AUTH_UNSUPPORTED : null;
export function AuthProvider({ children }: PropsWithChildren) {
  const snapshot = useSyncExternalStore(nativeAuth.subscribe, nativeAuth.getSnapshot, nativeAuth.getSnapshot);
  const router = useRouter();
  const browserBusy = useRef(false);
  useEffect(() => {
    let active = true;
    void nativeAuth.hydrate();
    const receive = async (url: string) => {
      if (!isNativeCallback(url)) return;
      const path = await nativeAuth.callback(url);
      if (active && path) router.replace(path as '/profile');
    };
    // Raw callbacks stay solely in the coordinator; never become component state/router params.
    const links = Linking.addEventListener('url', event => { void receive(event.url); });
    void Linking.getInitialURL().then(url => { if (active && url) void receive(url); }).catch(() => {});
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void nativeAuth.validate(); });
    return () => { active = false; links.remove(); foreground.remove(); };
  }, [router]);
  useEffect(() => {
    if (snapshot.status !== 'authenticated') return;
    // Rotate only at access expiry while foregrounded; no periodic private polling.
    const timer = setTimeout(() => { if (AppState.currentState === 'active') void nativeAuth.validate(); }, nativeAuth.refreshDelay());
    return () => clearTimeout(timer);
  }, [snapshot.status, snapshot.me]);
  async function signIn(returnPath?: string | null, goal?: PublicRoleLocalGoal | null) {
    // Busy / iOS-unavailable returns must not adopt a prior selection — goal is only admitted inside beginLogin.
    if (iosSignInUnavailable) { Alert.alert('Вход недоступен', iosSignInUnavailable); return; }
    if (browserBusy.current) return;
    browserBusy.current = true;
    try {
      const start = await nativeAuth.beginLogin(returnPath, goal);
      if (!start) return;
      try {
        // iOS needs preferUniversalLinks for the HTTPS callback; Android keeps the two-argument call.
        const result = await (Platform.OS === 'ios'
          ? WebBrowser.openAuthSessionAsync(start.url, NATIVE_REDIRECT, { preferUniversalLinks: true })
          : WebBrowser.openAuthSessionAsync(start.url, NATIVE_REDIRECT));
        if (result.type === 'success') {
          const path = await nativeAuth.callback(result.url);
          if (path) router.replace(path as '/profile');
        } else await nativeAuth.cancelLogin(start.generation);
      } catch { await nativeAuth.cancelLogin(start.generation); }
    } finally { browserBusy.current = false; }
  }
  async function startDetachBrowser() {
    if (iosSignInUnavailable) { Alert.alert('Подтверждение недоступно', iosSignInUnavailable); return; }
    if (browserBusy.current) return;
    browserBusy.current=true;
    try {
      const start=await nativeAuth.beginDetach();if(!start)return;
      try {
        const result=await (Platform.OS==='ios'
          ? WebBrowser.openAuthSessionAsync(start.url,NATIVE_REDIRECT,{preferUniversalLinks:true})
          : WebBrowser.openAuthSessionAsync(start.url,NATIVE_REDIRECT));
        if(result.type==='success') await nativeAuth.callback(result.url);
        else await nativeAuth.cancelDetach(start.generation);
      } catch {await nativeAuth.cancelDetach(start.generation);}
    } finally {browserBusy.current=false;}
  }
  async function startAttachBrowser() {
    if (iosSignInUnavailable) { Alert.alert('Подтверждение недоступно', iosSignInUnavailable); return; }
    if (browserBusy.current) return;
    browserBusy.current=true;
    try {
      const start=await nativeAuth.beginAttach();if(!start)return;
      try {
        const result=await (Platform.OS==='ios'
          ? WebBrowser.openAuthSessionAsync(start.url,NATIVE_REDIRECT,{preferUniversalLinks:true})
          : WebBrowser.openAuthSessionAsync(start.url,NATIVE_REDIRECT));
        if(result.type==='success') await nativeAuth.callback(result.url);
        else await nativeAuth.cancelAttach(start.generation);
      } catch {await nativeAuth.cancelAttach(start.generation);}
    } finally {browserBusy.current=false;}
  }
  return <Context.Provider value={{ ...snapshot, notificationPreferences: nativeAuth.notificationPreferences, chooseEmailChange:nativeAuth.chooseEmailChange,issueEmailChange:nativeAuth.issueEmailChange,resendEmailChange:nativeAuth.resendEmailChange,verifyEmailChange:nativeAuth.verifyEmailChange,refreshEmailChange:nativeAuth.refreshEmailChange,cancelEmailChange:nativeAuth.cancelEmailChange, chooseEmailUnlink:nativeAuth.chooseEmailUnlink,confirmEmailUnlink:nativeAuth.confirmEmailUnlink,cancelEmailUnlink:nativeAuth.cancelEmailUnlink, chooseEmailLink:nativeAuth.chooseEmailLink,issueEmailLink:nativeAuth.issueEmailLink,resendEmailLink:nativeAuth.resendEmailLink,verifyEmailLink:nativeAuth.verifyEmailLink,refreshEmailLink:nativeAuth.refreshEmailLink,cancelEmailLink:nativeAuth.cancelEmailLink, postgame: nativeAuth.postgame, safety: nativeAuth.safety, contact: nativeAuth.contact, profile: nativeAuth.profile, avatar: nativeAuth.avatar, cover: nativeAuth.cover, gameManagement: nativeAuth.gameManagement, gameCover: nativeAuth.gameCover, players: nativeAuth.players, messages: nativeAuth.messages, participation: nativeAuth.participation, privateGameVenueContacts: nativeAuth.privateGameVenueContacts, signIn, claimPublicRoleGoal: nativeAuth.claimPublicRoleGoal, signInUnavailable: iosSignInUnavailable, logout: () => nativeAuth.logout(), cancel: () => nativeAuth.cancelLogin(),
    chooseAttach:nativeAuth.chooseAttach,startAttachBrowser,confirmAttach:nativeAuth.confirmAttach,cancelAttach:nativeAuth.cancelAttach,loadAttachMethods:nativeAuth.loadAttachMethods,
    chooseDetach:nativeAuth.chooseDetach,startDetachBrowser,confirmDetach:nativeAuth.confirmDetach,cancelDetach:nativeAuth.cancelDetach,
    validate: nativeAuth.validate, loadAuthMethods: nativeAuth.loadAuthMethods, retireAuthMethods: nativeAuth.retireAuthMethods, loadSessions: nativeAuth.loadSessions, revokeSession: nativeAuth.revokeSession }}>{children}</Context.Provider>;
}
export function useAuth() {
  const context = useContext(Context); if (!context) throw new Error('AuthProvider missing'); return context;
}
