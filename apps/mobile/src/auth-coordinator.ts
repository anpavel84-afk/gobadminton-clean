import { NotificationPreferencesCoordinator } from './notification-preferences.ts';
import { parseNativeEmailChangeChallenge, parseNativeEmailChangeReceipt, parseNativeEmailChangeTerminalReceipt, NativeEmailChangeTerminalError } from './native-auth-protocol.ts';
import type { NativeEmailChangeCommand } from './native-auth-protocol.ts';
import type { PublicEntryOwnership } from './public-links.ts';
import type { Packet as CommunityPacket, Query as CommunityQuery } from './venue-community.ts';
import type { GameCommentPacket, GameCommentQuery } from './game-comments.ts';
import { PostgameCoordinator } from './postgame-coordinator.ts';
import { PostgameError } from './postgame.ts';
import type { RadarCommand, RadarRead } from './radar.ts';
import type { PlayInterestPacket } from './play-interests.ts';
import type { FriendshipPacket, FriendsTab } from './friendships.ts';
import { SafetyCoordinator } from './safety-coordinator.ts';
import { SafetyError } from './safety.ts';
import { ContactCoordinator } from './contact-coordinator.ts';
import { ProfileCoordinator, ProfileError } from './profile.ts';
import { ProfileAvatarCoordinator } from './profile-avatar.ts';
import { ProfileCoverCoordinator } from './profile-cover.ts';
import { CoverLockNoSendError, GameManagementCoordinator } from './game-management.ts';
import { TrainerProfileCoordinator } from './trainer-profile.ts';
import { GameContactPreferenceCoordinator } from './game-contact-preference.ts';
import { GameCourtBookingCoordinator } from './game-court-booking.ts';
import { GameChatEntryCoordinator, isChatWindowOpen } from './game-chat-entry.ts';
import { GameCoverCoordinator, gameCoverMutationSucceeded } from './game-cover.ts';
import { cloneDerivativeBytes } from './profile-avatar.ts';
import { PrivateGameVenueContactsCoordinator } from './private-game-venue-contacts.ts';
import { InvitationAuthoringCoordinator } from './invitation-authoring.ts';
import { NewVenueCoordinator, NewVenueError } from './new-venue.ts';
import { VenuePhotoCandidateCoordinator, VenuePhotoCandidateError } from './venue-photo-candidate.ts';
import { GameRecommendationsCoordinator } from './game-recommendations-coordinator.ts';
import { MyGameRecommendationsCoordinator } from './my-game-recommendations-coordinator.ts';
import type {
  GameRecommendationDecisionPacket, GameRecommendationPacket,
} from './game-recommendations.ts';
import { MessagesCoordinator } from './messages-coordinator.ts';
import { MessagesError } from './messages.ts';
import { PlayersCoordinator, PlayersError } from './players.ts';
import { publicApi, PublicApiError } from './public-api.ts';
import { ParticipationCoordinator, ParticipationError, sameActor } from './participation.ts';
import type { Actor } from './participation.ts';
import type { NativeMe, NativeReauthProof, NativeAttachProof, NativeEmailChallenge, NativeEmailChangePhase, NativeEmailChangeChallenge } from '@gobadminton/contracts/native-auth';
import type { NativeApi } from './native-api.ts';
import { NATIVE_CLIENT_ID, NATIVE_REDIRECT, SECURE_AUTH_KEY, NativeAuthError, canonicalReturnPath,
  parseCallback, parseCredentials, parseNativeMe, parseOwnAuthMethods, parsePublicRoleLocalGoal, parseSecureEnvelope, parseSessions,
  parseTransaction, publicRoleGoalPath, NativeReauthError, parseReauthProof, parseDetachReceipt, parseAttachProof, parseAttachReceipt, parseNativeEmailChallenge, parseNativeEmailReceipt, parseNativeEmailTerminalReceipt, NativeEmailTerminalError, parseNativeEmailUnlinkReceipt, parseNativeEmailUnlinkTerminalReceipt, NativeEmailUnlinkTerminalError } from './native-auth-protocol.ts';
import type { PendingLogin, PublicRoleLocalGoal, SecureEnvelope, SecureSession, NativeSessionRow, OwnAuthMethod, NativeDetachPacket, NativeAttachPacket, NativeEmailCommand, NativeEmailUnlinkCommand } from './native-auth-protocol.ts';

type DetachStatus = 'idle'|'confirm'|'browser'|'ready'|'sending'|'unknown'|'error'|'done';
type DetachIntent = { generation:string;epoch:number;actorId:string;sessionId:string;provider:'vk'|'yandex';transactionId?:string;pending?:PendingLogin;proof?:NativeReauthProof;packet?:NativeDetachPacket;dispatched?:boolean };
type AttachIntent = { generation:string;epoch:number;actorId:string;sessionId:string;provider:'vk'|'yandex';transactionId?:string;pending?:PendingLogin;proof?:NativeAttachProof;packet?:NativeAttachPacket;dispatched?:boolean };
type EmailUnlinkIntent = {epoch:number;actorId:string;sessionId:string;expectedMethodId:string;command?:NativeEmailUnlinkCommand;dispatched?:boolean};
type EmailChangeIntent={epoch:number;actorId:string;sessionId:string;expectedMethodId:string;phase:NativeEmailChangePhase;proofChallengeId?:string;challenge?:NativeEmailChangeChallenge;retryTarget?:{challengeId:string;generation:number};command?:NativeEmailChangeCommand;dispatched?:boolean};
type EmailLinkIntent = {epoch:number;actorId:string;sessionId:string;challenge?:NativeEmailChallenge;retryTarget?:Pick<NativeEmailChallenge,'challengeId'|'generation'>;command?:NativeEmailCommand;dispatched?:boolean};
export type AuthSnapshot = {
  status: 'hydrating' | 'guest' | 'signing-in' | 'authenticated' | 'unverifiable';
  me: NativeMe | null; sessions: NativeSessionRow[]; returnPath: string | null;
  authMethods: { status: 'idle' | 'loading' | 'ready' | 'error'; items: OwnAuthMethod[] };
  detach: {status:DetachStatus;provider:'vk'|'yandex'|null;code:string};
  attach: {status:DetachStatus;provider:'vk'|'yandex'|null;code:string};
  attachProviders: ('vk'|'yandex')[];
  emailUnlink:{status:'idle'|'confirm'|'sending'|'unknown'|'error'|'done';expectedMethodId:string|null;code:string};
  emailChangeAvailable:boolean;
  emailChange:{status:'idle'|'current'|'code'|'new'|'sending'|'unknown'|'error'|'done';phase:NativeEmailChangePhase;challenge:NativeEmailChangeChallenge|null;command:NativeEmailChangeCommand['operation']|null;code:string};
  emailLinkAvailable: boolean;
  emailLink: {status:'idle'|'address'|'code'|'sending'|'unknown'|'done';challenge:NativeEmailChallenge|null;command:NativeEmailCommand['operation']|null;code:string};
  notice: 'unavailable' | 'signin' | 'storage' | 'network' | 'cancelled' | 'remote-unconfirmed' | null;
};
type Store = { getItem: (key: string) => Promise<string | null>; setItem: (key: string, value: string) => Promise<void> };
export type AuthDependencies = {
  api: NativeApi;
  store: Store;
  random: () => string;
  challenge: (verifier: string) => Promise<string>;
  now?: () => number;
  /** Optional OS opener (e.g. Linking.openURL). Injected by auth-runtime; absent under node tests. */
  openExternalUrl?: (url: string) => Promise<void>;
};
/** Sole owner of credentials, pending login and private caches. UI never receives bearer/refresh/verifier. */
export class AuthCoordinator {
  private readonly deps: AuthDependencies;
  private readonly now: () => number;
  private epoch = 0;
  private envelope: SecureEnvelope | null = null;
  private access: { token: string; expiresAt: number } | null = null;
  private listeners = new Set<() => void>();
  private writes: Promise<void> = Promise.resolve();
  private boot: Promise<void> | null = null;
  private rotation: Promise<void> | null = null;
  private exchange: { pending: PendingLogin; code: string; work: Promise<string | null>; goal: PublicRoleLocalGoal | null } | null = null;
  private validation: Promise<void> | null = null;
  private writable = true;
  private starting: Promise<{ url: string; generation: string } | null> | null = null;
  private snapshot: AuthSnapshot = { emailChangeAvailable:false,emailChange:{status:'idle',phase:'email_change_current',challenge:null,command:null,code:''}, emailUnlink:{status:'idle',expectedMethodId:null,code:''},emailLinkAvailable:false,emailLink:{status:'idle',challenge:null,command:null,code:''},attach:{status:'idle',provider:null,code:''},attachProviders:[],detach:{status:'idle',provider:null,code:''}, status: 'hydrating', me: null, sessions: [], returnPath: null, notice: null, authMethods: { status: 'idle', items: [] } };
  private emailUnlinkIntent:EmailUnlinkIntent|null=null;
  private emailUnlinkView=0;
  private emailUnlinkDispatch=0;
  private emailChangeIntent:EmailChangeIntent|null=null;
  private emailChangeView=0;
  private emailChangeDispatch=0;
  private emailLinkIntent: EmailLinkIntent|null=null;
  private emailLinkView=0;
  private emailLinkDispatch=0;
  private attachIntent: AttachIntent | null = null;
  private attachExchange: {code:string;pending:PendingLogin;work:Promise<string|null>} | null = null;
  private attachRead=0;
  private detachIntent: DetachIntent | null = null;
  private reauthExchange: {code:string;pending:PendingLogin;work:Promise<string|null>} | null = null;
  private authMethodsRead = 0;
  private authMethodsView = false;
  /** Root FriendshipsProvider binds here — same authority lifecycle as contact/safety owners. */
  private friendshipsLifecycle: { setActor: (actor: Actor | null) => void; forget: () => void } | null = null;
  readonly players = new PlayersCoordinator();
  readonly participation: ParticipationCoordinator;
  readonly messages: MessagesCoordinator;
  readonly gameManagement: GameManagementCoordinator;
  readonly profile: ProfileCoordinator;
  readonly avatar: ProfileAvatarCoordinator;
  readonly cover: ProfileCoverCoordinator;
  readonly trainer: TrainerProfileCoordinator;
  readonly gameContactPreference: GameContactPreferenceCoordinator;
  readonly notificationPreferences: NotificationPreferencesCoordinator;
  readonly gameCourtBooking: GameCourtBookingCoordinator;
  readonly gameChatEntry: GameChatEntryCoordinator;
  readonly gameCover: GameCoverCoordinator;
  readonly privateGameVenueContacts: PrivateGameVenueContactsCoordinator;
  readonly invitationAuthoring: InvitationAuthoringCoordinator;
  readonly newVenue: NewVenueCoordinator;
  readonly venuePhotoCandidate: VenuePhotoCandidateCoordinator;
  readonly gameRecommendations: GameRecommendationsCoordinator;
  readonly myGameRecommendations: MyGameRecommendationsCoordinator;
  readonly contact: ContactCoordinator;
  readonly safety: SafetyCoordinator;
  readonly postgame: PostgameCoordinator;
  constructor(deps: AuthDependencies) {
    this.deps = deps; this.now = deps.now ?? Date.now;
    this.postgame = new PostgameCoordinator({
      own: (actor,cursor) => this.participationRead(access => deps.api.postgameOwn(access,cursor),actor),
      reminders: actor => this.participationRead(access => deps.api.postgameReminders(access),actor),
      invitations: (actor,cursor) => this.participationRead(access => deps.api.myInvitations(access,cursor),actor),
      results: (actor,id,query) => this.participationRead(access => deps.api.postgameResults(access,id,query),actor),
      dispute: (actor,disputeId) => this.participationRead(access => deps.api.postgameDispute(access,disputeId),actor),
      history: (actor,gameId,contextId,limit) => this.participationRead(access => deps.api.postgameHistory(access,gameId,contextId,limit),actor),
      note: (actor,gameId,contextId) => this.participationRead(access => deps.api.postgameNote(access,gameId,contextId),actor),
      reviews: (actor,direction,cursor) => this.participationRead(access => deps.api.postgameReviews(access,direction,cursor),actor),
      publicEligibility: (actor, roleHandle) => this.participationRead(access => deps.api.publicRoleEligibility(access, roleHandle), actor),
      publicConsentPreview: (actor, body) => this.participationRead(access => deps.api.publicRoleConsentPreview(access, body), actor),
      publicOwnReviews: actor => this.participationRead(access => deps.api.publicRoleOwn(access), actor),
      publicRoleByHandle: (actor, roleHandle, query, expected) => this.participationRead(
        access => deps.api.publicRoleByHandle(access, roleHandle, query, expected),
        actor,
      ),
      // Credential-omit public origin reads — resumed cold goals only; never bearer opt-in.
      publicGameRoleOrigin: (gameId, role) => publicApi.gameRoleReputation(gameId, role),
      publicPlayerRoleOrigin: (publicPlayerId, role, query) => publicApi.playerRoleReputation(publicPlayerId, role, query),
      venueExperienceEligibility: (actor, venueId) => this.participationRead(
        access => deps.api.venueExperienceEligibility(access, venueId),
        actor,
      ),
      venueExperienceOwnList: actor => this.participationRead(
        access => deps.api.venueExperienceOwnList(access),
        actor,
      ),
      venueExperienceOwnDetail: (actor, id) => this.participationRead(
        access => deps.api.venueExperienceOwnDetail(access, id),
        actor,
      ),
      venueExperienceConsentPreview: (actor, body) => this.participationRead(
        access => deps.api.venueExperienceConsentPreview(access, body),
        actor,
      ),
      send: (packet, authority) => {
        // Local permit before token await; recheck age + fresh venue authority after refresh/retire.
        const permit = this.postgame.dispatchPermit(packet);
        return this.participationRead(access => {
          if (!this.postgame.mayDispatchRetention(packet, permit)) {
            throw new PostgameError(
              'network',
              503,
              this.postgame.retentionExpiredFor(packet)
                ? 'POSTGAME_RETENTION_EXPIRED'
                : 'POSTGAME_DISPATCH_STALE',
            );
          }
          return deps.api.postgameMutation(access, packet);
        }, authority);
      },
    },deps.random);
    this.contact = new ContactCoordinator({
      preview: context => this.participationRead(access => { if (!context.valid()) throw new MessagesError('private'); return deps.api.radarRead(access, { kind: 'preview', resultRef: context.resultRef, target: context.target }, deps.random()); }, context.actor),
      state: (target, actor) => this.participationRead(access => deps.api.contactState(access, target), actor),
      player: (target, actor) => this.participationRead(access => deps.api.player(access, target), actor),
      conversation: (id, actor) => this.participationRead(access => deps.api.conversation(access, id), actor),
      send: (packet, actor) => {
        const permit = this.contact.safetyPermit();
        return this.participationRead(access => {
          if (!this.contact.mayDispatchSafety(packet.body.targetPublicPlayerId, permit)) throw new MessagesError('network');
          return deps.api.createContact(access, packet);
        }, actor);
      },
    }, deps.random);
    this.avatar = new ProfileAvatarCoordinator({
      mutate: (packet, authority) => this.participationRead(access => deps.api.mutateOwnAvatar(access, packet), authority),
      reconcile: authority => this.participationRead(access => deps.api.ownProfile(access), authority),
    }, deps.random, {
      isTextBusy: () => !!this.profile.getSnapshot().command || this.cover.blocksEdits() || this.trainer.blocksMutations(),
      currentProfile: () => this.profile.getSnapshot().profile,
      applyReceipt: receipt => this.profile.applyAvatarReceipt(receipt),
      rebaseProfile: fresh => this.profile.rebaseFromAuthoritative(fresh),
    });
    this.cover = new ProfileCoverCoordinator({
      mutate: (packet, authority) => this.participationRead(access => deps.api.mutateOwnCover(access, packet), authority),
      reconcile: authority => this.participationRead(access => deps.api.ownCover(access), authority),
    }, deps.random, {
      isTextBusy: () => !!this.profile.getSnapshot().command || this.avatar.blocksEdits() || this.trainer.blocksMutations(),
      currentProfile: () => this.profile.getSnapshot().profile,
      applyReceipt: receipt => this.profile.applyCoverReceipt(receipt),
      accessToken: () => this.access?.token ?? null,
    });
    this.profile = new ProfileCoordinator({
      read: () => this.participationRead(access => deps.api.ownProfile(access)),
      cities: () => publicApi.cities(),
      send: (packet, authority) => this.participationRead(access => deps.api.saveOwnProfile(access, packet), authority),
      looking: (packet, authority) => this.participationRead(access => deps.api.mutateOwnLooking(access, packet), authority),
      visibility: (packet, authority) => this.participationRead(access => deps.api.mutateOwnVisibility(access, packet), authority),
    }, deps.random, () => this.avatar.blocksEdits() || this.cover.blocksEdits() || this.trainer.blocksMutations());
    this.trainer = new TrainerProfileCoordinator({
      read: () => this.participationRead(access => deps.api.ownTrainerProfile(access)),
      send: (packet, authority) => this.participationRead(access => deps.api.mutateOwnTrainer(access, packet), authority),
      refreshSocial: authority => this.participationRead(access => deps.api.ownProfile(access), authority),
    }, deps.random, {
      isPeerBusy: () => !!this.profile.getSnapshot().command || this.avatar.blocksEdits() || this.cover.blocksEdits(),
      accountDisplayName: () => this.snapshot.me?.displayName
        ?? this.profile.getSnapshot().profile?.displayName
        ?? '',
      applySocial: fresh => { this.profile.rebaseFromAuthoritative(fresh); },
      invalidateGameTrainer: () => { void this.gameManagement.refreshOwnTrainerContext(); },
    });
    // Own game-contact preference: GET already admitted; PATCH uses closed mutateGamePreferences port only.
    // Never pushes into an in-flight creation form — next ordinary loadContext GET remains authoritative.
    this.gameContactPreference = new GameContactPreferenceCoordinator({
      read: () => this.participationRead(access => deps.api.gamePreferences(access)),
      send: (packet, authority) => this.participationRead(access => deps.api.mutateGamePreferences(access, packet), authority),
    }, deps.random);
    this.notificationPreferences = new NotificationPreferencesCoordinator({
      read: actor => this.participationRead(access => deps.api.notificationPreferences(access), actor),
      send: (packet, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new ProfileError('invalid');
        return deps.api.saveNotificationPreferences(access, packet);
      }, authority),
    }, deps.store, deps.random);
    // Organizer-declared court arrangement: GET/PUT principal opt-in; eligibility before private GET.
    // Permit rechecked after token await on managed pages, private GET, and PUT — not PUT-only.
    this.gameCourtBooking = new GameCourtBookingCoordinator({
      detailParts: gameId => {
        const detail = this.participation.getSnapshot().details[gameId];
        // null = not ready yet (no speculative GET); error falls through to managed lookup.
        if (!detail || detail.status === 'loading') return null;
        if (detail.status === 'error') return [];
        return detail.parts;
      },
      managedMembership: gameId => {
        const detail = this.gameManagement.getSnapshot().details[gameId];
        if (!detail || detail.status === 'loading') return null;
        return detail.status === 'ready' && !!detail.management;
      },
      managed: (cursor, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.managedGames(access, cursor);
      }),
      read: (gameId, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.gameCourtBooking(access, gameId);
      }),
      send: (packet, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.mutateGameCourtBooking(access, packet);
      }, authority),
    }, deps.random);
    // Game-detail chat entry: eligibility before GET /games/:id/chat; never focuses Messages to probe.
    // Permit + chat window rechecked after token await immediately before private chat header.
    this.gameChatEntry = new GameChatEntryCoordinator({
      detailParts: gameId => {
        const detail = this.participation.getSnapshot().details[gameId];
        if (!detail || detail.status === 'loading') return null;
        if (detail.status === 'error') return [];
        return detail.parts;
      },
      managed: (cursor, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.managedGames(access, cursor);
      }),
      readChat: (gameId, permit) => this.participationRead(access => {
        // Actor/view/foreground first; then eligibility window at actual post-token dispatch.
        if (!permit()) throw new ParticipationError('stale');
        const focus = this.gameChatEntry.getSnapshot().focus;
        if (!focus || focus.gameId !== gameId || !isChatWindowOpen(focus.window, this.now())) {
          throw new ParticipationError('business', 0, 'CHAT_WINDOW_CLOSED');
        }
        return deps.api.gameChat(access, gameId);
      }),
    });
    // Public game-detail «Посоветовать другу»: principal POST send + GET sent list; never auto-dispatch.
    this.gameRecommendations = new GameRecommendationsCoordinator({
      capabilities: actor => this.participationRead(access => deps.api.socialCapabilities(access), actor),
      listFriends: (cursor, actor) => this.participationRead(
        access => deps.api.listFriendships(access, 'accepted', cursor), actor,
      ),
      listSent: (cursor, actor) => this.participationRead(
        access => deps.api.listGameRecommendations(access, 'sent', cursor), actor,
      ),
      send: (packet, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.sendGameRecommendation(access, packet);
      }, packet.actor),
      random: () => deps.random(),
    });
    // My Games received/sent lists + explicit hide/withdraw — separate from detail send coordinator.
    this.myGameRecommendations = new MyGameRecommendationsCoordinator({
      capabilities: actor => this.participationRead(access => deps.api.socialCapabilities(access), actor),
      ownProfile: actor => this.participationRead(access => deps.api.ownProfile(access), actor),
      list: (view, cursor, actor) => this.participationRead(
        access => deps.api.listGameRecommendations(access, view, cursor), actor,
      ),
      decide: (packet, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.decideGameRecommendation(access, packet);
      }, packet.actor),
      random: () => deps.random(),
    });
    // Private game-detail venue contacts: existing GET /games/:id bearer only; never via gameDetail() shared parser.
    // Surface/read permit rechecked after token await immediately before native-api.
    // Opener is an injected AuthDependencies port (static Linking in auth-runtime) — no lazy RN require here.
    this.privateGameVenueContacts = new PrivateGameVenueContactsCoordinator({
      read: (gameId, venueId, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.privateGameVenueContacts(access, gameId, venueId);
      }),
      openUrl: deps.openExternalUrl,
    });
    // avatar ↔ cover ↔ trainer busy fences are closed over `this` and resolve after fields exist.
    this.messages = new MessagesCoordinator({
      inbox: (filter,cursor) => this.participationRead(access => deps.api.inbox(access,filter,cursor)),
      counts: () => this.participationRead(access => deps.api.inboxCounts(access)),
      identity: () => this.participationRead(access => deps.api.messageIdentity(access)),
      direct: id => this.participationRead(access => deps.api.conversation(access,id)),
      game: id => this.participationRead(access => deps.api.gameChat(access,id)),
      members: id => this.participationRead(access => deps.api.chatMembers(access,id)),
      invitation: id => this.participationRead(access => deps.api.invitation(access,id)),
      history: (r,before,after) => this.participationRead(access => deps.api.messageHistory(access,r,before,after)),
      // Current managed-game projection for manager revoke eligibility — same /me/games port as chooser.
      managed: cursor => this.participationRead(access => deps.api.managedGames(access, cursor)),
      send: packet => {
        // Capture dispatch attempt + view + foreground lifecycle before token await; revoke rechecks after refresh.
        const permit = this.messages.safetyPermit(packet);
        const viewGeneration = this.messages.getSnapshot().viewGeneration;
        const foregroundGeneration = this.messages.foregroundLifecycle();
        return this.participationRead(access => {
          if (packet.action === 'revoke') {
            if (!this.messages.mayDispatchRevoke(packet, permit, viewGeneration, foregroundGeneration)) throw new MessagesError('stale');
          } else if (!this.messages.mayDispatchSafety(packet, permit)) {
            throw new MessagesError('network');
          }
          return deps.api.messageMutation(access,packet.resource,packet.action,packet.body,packet.key);
        },packet.actor);
      },
    },deps.random);
    // DM or directory first-contact invitation create: managed list + fresh game GET + POST create.
    // Messages safety fence for held peers; new-contact also binds ContactCoordinator directory permit.
    // Final actor/session + surface/peer/safety/origin permit runs after token await, immediately before createInvitation.
    this.invitationAuthoring = new InvitationAuthoringCoordinator({
      managed: cursor => this.participationRead(access => deps.api.managedGames(access, cursor)),
      game: id => this.participationRead(access => deps.api.gameDetail(access, id)),
      send: (packet, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new ParticipationError('stale');
        return deps.api.createInvitation(access, packet);
      }, authority),
      isPeerHeld: peerId => this.messages.isPeerSafetyHeld(peerId),
      mayInitialOrigin: origin => {
        if (origin.kind === 'direct') return true;
        if (origin.kind === 'create-continuation') return false;
        const contact = this.contact.getSnapshot();
        return this.contact.mayInviteFromDirectory(origin.peerId, contact.actor, origin.viewGeneration);
      },
    }, deps.random, this.now);
    // Optional official venue photo proposal — four principal routes; separate from game-cover.
    this.venuePhotoCandidate = new VenuePhotoCandidateCoordinator({
      upload: (packet, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new VenuePhotoCandidateError('network');
        return deps.api.uploadVenuePhotoCandidate(access, packet);
      }, authority),
      status: (id, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new VenuePhotoCandidateError('network');
        const venueId = this.venuePhotoCandidate.getSnapshot().canonicalVenueId
          || this.venuePhotoCandidate.getSnapshot().receipt?.venueId;
        if (!venueId) throw new VenuePhotoCandidateError('invalid');
        return deps.api.venuePhotoCandidateStatus(access, id, venueId);
      }, authority),
      content: (candidate, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new VenuePhotoCandidateError('network');
        return deps.api.venuePhotoCandidateContent(access, candidate.id);
      }, authority),
      withdraw: (id, key, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new VenuePhotoCandidateError('network');
        return deps.api.withdrawVenuePhotoCandidate(access, id, key);
      }, authority),
    }, deps.random);
    // Create-game new venue: POST /venues principal opt-in; admits into draft only (no auto publish).
    this.newVenue = new NewVenueCoordinator({
      send: (packet, authority, permit) => this.participationRead(access => {
        if (!permit()) throw new NewVenueError('stale');
        return deps.api.createVenue(access, packet);
      }, authority),
      admit: (venue, notice, live) => this.gameManagement.admitVenueResult(venue, notice, live),
      afterCreate: (created, live) => {
        if (!live()) return;
        // Server authorizes creator; 200 foreign reuse → PHOTO_CANDIDATE_UNAVAILABLE, venue stays.
        this.venuePhotoCandidate.submitForVenue(created.id);
      },
    }, deps.random);
    this.safety = new SafetyCoordinator({
      send: (packet, authority, permit) => {
        // Capture messages view + foreground epoch before token await for game/member safety only.
        const gameId = packet.context.gameId;
        const conversationId = packet.context.conversationId;
        const gameBound = gameId !== undefined;
        const messagesView = gameBound ? this.messages.getSnapshot().viewGeneration : 0;
        const foregroundGeneration = gameBound ? this.messages.foregroundLifecycle() : 0;
        return this.participationRead(access => {
          // Recheck after token await: retired game/member view must not start a delayed request.
          if (!permit()) throw new SafetyError('network');
          if (gameBound) {
            if (!conversationId || !this.messages.mayDispatchGameSafety(
              { peerId: packet.context.peerId, conversationId, gameId: gameId! },
              authority,
              messagesView,
              foregroundGeneration,
            )) throw new SafetyError('network');
          }
          return deps.api.safetyMutation(access, packet);
        }, authority);
      },
      verified: (peer, blocked, context) => {
        this.contact.setPeerSafety(peer, blocked);
        // Game chat conversation IDs must not enter the direct-peer map; block remains personal only.
        this.messages.setPeerSafety(peer, blocked, context.gameId ? undefined : context.conversationId);
        this.players.rereadSafety(peer);
      },
      reread: (context, authority) => {
        if (!this.matchesActor(authority)) return;
        // Replay receipts are history only. Existing reads establish current
        // authorized views without inventing either a block or an unblock.
        if (this.contact.getSnapshot().target === context.peerId) void this.contact.openComposer(context.peerId);
        if (!this.matchesActor(authority)) return;
        this.messages.rereadPeerSafety(context.peerId, context.gameId ? undefined : context.conversationId);
        if (this.matchesActor(authority)) this.players.rereadSafety(context.peerId);
      },
    }, deps.random);
    this.gameManagement = new GameManagementCoordinator({
      profile: () => this.participationRead(access => deps.api.creatorProfile(access)),
      preferences: () => this.participationRead(access => deps.api.gamePreferences(access)),
      trainer: () => this.participationRead(access => deps.api.ownTrainer(access)),
      venues: (cityId,cursor) => publicApi.venues(cityId,cursor),
      managed: cursor => this.participationRead(access => deps.api.managedGames(access,cursor)),
      game: id => this.participationRead(access => deps.api.gameDetail(access,id)),
      participants: (id,cursor) => this.participationRead(access => deps.api.gameParticipants(access,id,cursor)),
      send: async packet => {
        // Port-level recheck after delayed token acquisition — UI disabled is not sufficient.
        if (packet.kind !== 'create' && this.gameCover.blocksManagedWrites(packet.gameId)) {
          throw new CoverLockNoSendError();
        }
        // Capture create-continuation guard before token — unrelated managed publish leaves it open.
        const creationLive = () => this.gameManagement.isCreationContinuationLive();
        const result = await this.participationRead(access => {
          if (packet.kind !== 'create' && this.gameCover.blocksManagedWrites(packet.gameId)) {
            throw new CoverLockNoSendError();
          }
          if (!creationLive()) throw new ParticipationError('stale');
          return deps.api.managementMutation(access,packet);
        },packet.actor);
        if (packet.kind !== 'create') {
          // Reconcile existing My Games rows after a known receipt, preserving its independent packets.
          void this.participation.loadManaged();
          void this.participation.loadGame(packet.gameId);
        }
        return result;
      },
    },deps.random,this.now,{
      coverBlocksWrites: gameId => this.gameCover.blocksManagedWrites(gameId),
      saveCreationCover: async ({ gameId, gameVersion, derivative, actor, live }) => {
        if (!live() || !sameActor(actor, this.gameCover.getSnapshot().actor)) return null;
        // Bind cover view BEFORE awaits so post-token admission has a real viewGen (not null).
        // Do not force cover foreground true — that would override a real background lifecycle.
        const release = this.gameCover.openView(gameId);
        try {
          if (!live()) return null;
          const permit = this.gameCover.renderedPermit();
          if (!permit || permit.gameId !== gameId) return null;
          await this.gameCover.load(gameId, permit);
          if (!live() || !this.gameCover.permitLive(permit)) return null;
          const before = this.gameCover.getSnapshot();
          if (before.gameId !== gameId || before.status !== 'ready' || !before.access) return null;
          if (before.access.version < gameVersion) return null;
          // Pass original permit — do not mint a fresh lease after load I/O.
          await this.gameCover.change(async retired => {
            if (retired() || !live() || !this.gameCover.permitLive(permit)) return 'cancelled';
            return Object.freeze({
              mime: derivative.mime,
              bytes: cloneDerivativeBytes(derivative.bytes),
            });
          }, permit);
          if (!live() || !this.gameCover.permitLive(permit)) return null;
          const after = this.gameCover.getSnapshot();
          if (!gameCoverMutationSucceeded(after) || !after.access || after.access.version < gameVersion) return null;
          return { version: after.access.version };
        } finally {
          release();
        }
      },
    });
    // Managed game photo: GET/PUT/DELETE principal opt-in; hasCover gates remove; receipt refreshes managed detail version.
    this.gameCover = new GameCoverCoordinator({
      read: (gameId, authority) => this.participationRead(access => deps.api.gameCover(access, gameId), authority),
      mutate: (packet, authority) => {
        // Capture original photo-command admission BEFORE token await — no minting a new permit later.
        const admission = this.gameCover.captureDispatchAdmission(packet);
        // Original create-intent live guard (when armed) — creation blur must stop delayed PUT.
        const creationLive = () => this.gameManagement.isCreationContinuationLive();
        return this.participationRead(access => {
          // Recheck actor/session/game/view/foreground generation + packet identity after token, before API.
          if (!this.gameCover.dispatchAdmissionLive(admission, packet)) {
            throw new ParticipationError('stale');
          }
          if (!creationLive()) throw new ParticipationError('stale');
          const command = this.gameManagement.getSnapshot().command;
          if (command && ['sending','unknown'].includes(command.status)
            && command.packet.kind !== 'create' && command.packet.gameId === packet.gameId) {
            throw new ParticipationError('stale');
          }
          return deps.api.mutateGameCover(access, packet);
        }, authority);
      },
    }, deps.random, {
      onReceipt: (gameId) => {
        this.gameManagement.acknowledgeCreationCoverResolved(gameId);
        void this.gameManagement.loadDetail(gameId);
      },
      accessToken: () => this.access?.token ?? null,
      managementBlocksWrites: gameId => {
        const command = this.gameManagement.getSnapshot().command;
        return !!command && ['sending','unknown'].includes(command.status)
          && command.packet.kind !== 'create' && command.packet.gameId === gameId;
      },
    });
    this.participation = new ParticipationCoordinator({
      own: cursor => this.participationRead(access => deps.api.ownParticipations(access, cursor)),
      managed: cursor => this.participationRead(access => deps.api.managedGames(access, cursor)),
      send: packet => this.participationRead(access => packet.kind === 'request'
        ? deps.api.requestParticipation(access, packet.gameId, packet.body, packet.key)
        : deps.api.withdrawParticipation(access, packet.participationId, packet.body, packet.key), packet.actor),
    }, deps.random, undefined, id => this.participationRead(access => deps.api.gameDetail(access, id)));
    // One hub reload after an acknowledged invitation receipt; never auto-accept or settle on list read.
    // loadInvitations invalidates/queues a fresh root GET across any in-flight initial or load-more.
    this.messages.invitationSettled = () => {
      void this.postgame.loadInvitations();
      void this.participation.loadOwn();
    };
  }
  /** Thin closed Radar ports. Existing token/session fences still own authentication. */
  radarRead = (operation: RadarRead, actor: Actor) => this.participationRead(access => this.deps.api.radarRead(access, operation, this.deps.random()), actor);
  radarCommand = (packet: RadarCommand, permit: () => boolean) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.radarCommand(access, packet);
  }, packet.actor);
  /** Closed play-interest ports share the existing private token and actor fences. */
  playInterestStates = (ids: readonly string[], actor: Actor) => {
    const capturedIds = Object.freeze([...ids]);
    const capturedActor = Object.freeze({...actor});
    return this.participationRead(access => this.deps.api.playInterestStates(access, capturedIds), capturedActor);
  };
  playInterestMutation = (packet: PlayInterestPacket, permit: () => boolean) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.playInterestMutation(access, packet);
  }, packet.actor);
  /** Closed friendship ports share the existing private token and actor fences. */
  socialCapabilities = (actor: Actor) => this.participationRead(access => this.deps.api.socialCapabilities(access), actor);
  listFriendships = (tab: FriendsTab, cursor: string | null, actor: Actor) =>
    this.participationRead(access => this.deps.api.listFriendships(access, tab, cursor), actor);
  friendshipStates = (peerId: string, actor: Actor) =>
    this.participationRead(access => this.deps.api.friendshipStates(access, peerId), actor);
  friendshipsOwnProfile = (actor: Actor) =>
    this.participationRead(access => this.deps.api.ownProfile(access), actor);
  friendshipMutation = (packet: FriendshipPacket, permit: () => boolean) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.friendshipMutation(access, packet);
  }, packet.actor);
  /** Closed game-recommendation ports share the existing private token and actor fences. */
  listGameRecommendations = (view: 'sent' | 'received', cursor: string | null, actor: Actor) =>
    this.participationRead(access => this.deps.api.listGameRecommendations(access, view, cursor), actor);
  sendGameRecommendation = (packet: GameRecommendationPacket, permit: () => boolean) =>
    this.participationRead(access => {
      if (!permit()) throw new ParticipationError('stale');
      return this.deps.api.sendGameRecommendation(access, packet);
    }, packet.actor);
  decideGameRecommendation = (packet: GameRecommendationDecisionPacket, permit: () => boolean) =>
    this.participationRead(access => {
      if (!permit()) throw new ParticipationError('stale');
      return this.deps.api.decideGameRecommendation(access, packet);
    }, packet.actor);
  /** Closed venue-only ports use the same actor/session/generation gate as participation. */
  communityOwn = (venueId: string, actor: Actor) => this.participationRead(access => this.deps.api.communityOwn(access, venueId), actor);
  communityComments = (query: CommunityQuery, actor: Actor) => this.participationRead(access => this.deps.api.communityComments(access, query), actor);
  communityDetail = (commentId: string, actor: Actor) => this.participationRead(access => this.deps.api.communityDetail(access, commentId), actor);
  communityMutation = (packet: CommunityPacket, permit: () => boolean) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.communityMutation(access, packet);
  }, packet.actor);
  /** Closed public-game discussion ports — same actor/session/generation fence; no guest fallback. */
  gameComments = (query: GameCommentQuery, actor: Actor) => this.participationRead(access => this.deps.api.gameComments(access, query), actor);
  gameCommentMutation = (packet: GameCommentPacket, permit: () => boolean) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.gameCommentMutation(access, packet);
  }, packet.actor);
  /** Bearer stays inside the coordinator — same closed wrapper as avatar binary ports. */
  uploadCommentPhoto = (
    input: Readonly<{ venueId: string; key: string; mime: string; bytes: Uint8Array }>,
    actor: Actor,
    permit: () => boolean,
  ) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.uploadCommentPhoto(access, input);
  }, actor);
  commentPhotoStatus = (
    input: Readonly<{ id: string; venueId: string }>,
    actor: Actor,
    permit: () => boolean,
  ) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.commentPhotoStatus(access, input);
  }, actor);
  withdrawCommentPhoto = (
    input: Readonly<{ id: string; key: string; venueId: string }>,
    actor: Actor,
    permit: () => boolean,
  ) => this.participationRead(access => {
    if (!permit()) throw new ParticipationError('stale');
    return this.deps.api.withdrawCommentPhoto(access, input);
  }, actor);
  /** Closed authenticated operations only; never returns access credentials to UI. No mutation retry. */
  private async participationRead<T>(operation: (access: string) => Promise<T>, actor = this.participation.getSnapshot().actor): Promise<T> {
    const epoch = this.epoch;
    if (!actor || !this.matchesActor(actor)) throw new ParticipationError('stale');
    try {
      const token = await this.token(epoch); this.check(epoch);
      if (!this.matchesActor(actor)) throw new ParticipationError('stale');
      const result = await operation(token); this.check(epoch);
      if (!this.matchesActor(actor)) throw new ParticipationError('stale');
      return result;
    } catch (error) {
      if (epoch !== this.epoch) throw new ParticipationError('stale');
      if ((error instanceof SafetyError && error.kind === 'authority') || (error instanceof ProfileError && error.kind === 'authority') || (error instanceof MessagesError && error.status === 401) || (error instanceof ParticipationError && error.kind === 'authority') ||
          (error instanceof NativeAuthError && ['authority', 'expired'].includes(error.kind))) await this.fail(epoch, new NativeAuthError('authority'));
      throw error;
    }
  }
  private matchesActor(actor: Actor) {
    return actor.generation === this.epoch && sameActor(actor, this.participation.getSnapshot().actor);
  }
  private readonly publicEntryObjects = new WeakMap<object, number>();
  private publicEntrySerial = 0;
  /** Nonsecret, read-only projection. Does not claim/clear/authenticate or change auth transactions. */
  getPublicEntryOwnership = (): PublicEntryOwnership => {
    const reference = (value: object | null | undefined) => {
      if (!value) return 0;
      let id = this.publicEntryObjects.get(value);
      if (id === undefined) { id = ++this.publicEntrySerial; this.publicEntryObjects.set(value, id); }
      return id;
    };
    const active = this.getActiveEntryReturnPath();
    const pending = this.envelope?.pending;
    const owned = Boolean(this.starting || this.exchange || this.attachIntent || this.attachExchange
      || this.detachIntent || this.reauthExchange || this.emailChangeIntent || this.envelope?.nativeEmailChange || this.emailUnlinkIntent || this.envelope?.nativeEmailUnlink || this.emailLinkIntent || this.envelope?.nativeEmailLink
      || this.envelope?.nativeAttach || this.envelope?.nativeDetach || active
      || pending && pending.expiresAt > this.now() || this.snapshot.status === 'signing-in');
    return { ready: this.snapshot.status !== 'hydrating', owned, route: active ?? '/profile', epoch: this.epoch,
      revision: JSON.stringify([this.epoch, reference(this.snapshot), reference(this.envelope), reference(this.starting),
        reference(this.exchange), reference(this.attachIntent), reference(this.attachExchange), reference(this.detachIntent),
        reference(this.reauthExchange), reference(this.emailLinkIntent), reference(this.emailUnlinkIntent), reference(this.emailChangeIntent)]) };
  };
  getSnapshot = (): AuthSnapshot => this.snapshot;
  /** Root entry may recover live auth intent; historical returnPath alone is not launch intent. No claim/write. */
  getActiveEntryReturnPath = (): string | null => {
    const envelope = this.envelope, pending = envelope?.pending;
    if (this.snapshot.status === 'signing-in' && pending && pending.expiresAt > this.now()) return pending.returnPath;
    const goal = envelope?.unclaimedPublicRoleGoal, session = envelope?.session, me = this.snapshot.me;
    if (this.snapshot.status !== 'authenticated' || !envelope || !goal || !session || !me || goal.expiresAt <= this.now()
      || goal.generation !== envelope.generation || goal.actorId !== session.actorId || goal.sessionId !== session.sessionId
      || goal.actorId !== me.id || goal.sessionId !== me.session.id) return null;
    return publicRoleGoalPath(goal) === envelope.returnPath ? envelope.returnPath : null;
  };
  refreshDelay = () => Math.max(1, (this.access?.expiresAt ?? this.now()) - this.now() + 1);
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  /** FriendshipsProvider registers setActor/forget; unmount clears the binding. */
  bindFriendshipsLifecycle = (
    lifecycle: { setActor: (actor: Actor | null) => void; forget: () => void } | null,
  ) => { this.friendshipsLifecycle = lifecycle; };
  private show(patch: Partial<AuthSnapshot>) {
    const previous = this.snapshot.me;
    this.snapshot = { ...this.snapshot, ...patch };
    if(this.snapshot.status!=='authenticated'||(this.emailChangeIntent&&(this.snapshot.me?.id!==this.emailChangeIntent.actorId||this.snapshot.me.session.id!==this.emailChangeIntent.sessionId))){this.emailChangeIntent=null;++this.emailChangeView;this.snapshot.emailChangeAvailable=false;this.snapshot.emailChange={status:'idle',phase:'email_change_current',challenge:null,command:null,code:''};}
    if(this.snapshot.status==='authenticated'&&!this.emailChangeIntent&&this.envelope?.nativeEmailChange&&this.snapshot.me?.id===this.envelope.nativeEmailChange.actorId&&this.snapshot.me.session.id===this.envelope.nativeEmailChange.sessionId){const command=this.envelope.nativeEmailChange;this.emailChangeIntent={epoch:this.epoch,actorId:command.actorId,sessionId:command.sessionId,expectedMethodId:command.expectedMethodId,phase:command.phase,proofChallengeId:command.proofChallengeId,command,dispatched:true};this.snapshot.emailChange={status:'unknown',phase:command.phase,challenge:null,command:command.operation,code:''};}
    if(this.snapshot.status!=='authenticated' || (this.emailUnlinkIntent && (this.snapshot.me?.id!==this.emailUnlinkIntent.actorId || this.snapshot.me.session.id!==this.emailUnlinkIntent.sessionId))) {
      this.emailUnlinkIntent=null;++this.emailUnlinkView;this.snapshot.emailUnlink={status:'idle',expectedMethodId:null,code:''};
    }
    if(this.snapshot.status==='authenticated' && !this.emailUnlinkIntent && this.envelope?.nativeEmailUnlink && this.snapshot.me?.id===this.envelope.nativeEmailUnlink.actorId && this.snapshot.me.session.id===this.envelope.nativeEmailUnlink.sessionId) {
      const command=this.envelope.nativeEmailUnlink;this.emailUnlinkIntent={epoch:this.epoch,actorId:command.actorId,sessionId:command.sessionId,expectedMethodId:command.expectedMethodId,command,dispatched:true};
      this.snapshot.emailUnlink={status:'unknown',expectedMethodId:command.expectedMethodId,code:''};
    }
    if(this.snapshot.status!=='authenticated' || (this.emailLinkIntent && (this.snapshot.me?.id!==this.emailLinkIntent.actorId || this.snapshot.me.session.id!==this.emailLinkIntent.sessionId))) {
      this.emailLinkIntent=null;++this.emailLinkView;this.snapshot.emailLinkAvailable=false;
      this.snapshot.emailLink={status:'idle',challenge:null,command:null,code:''};
    }
    if(this.snapshot.status==='authenticated' && !this.emailLinkIntent && this.envelope?.nativeEmailLink && this.snapshot.me?.id===this.envelope.nativeEmailLink.actorId && this.snapshot.me.session.id===this.envelope.nativeEmailLink.sessionId) {
      const command=this.envelope.nativeEmailLink;this.emailLinkIntent={epoch:this.epoch,actorId:command.actorId,sessionId:command.sessionId,command,dispatched:true};
      this.snapshot.emailLink={status:'unknown',challenge:null,command:command.operation,code:''};
    }
    if (this.snapshot.status!=='authenticated' || (this.snapshot.status==='authenticated' && this.attachIntent && (this.snapshot.me?.id!==this.attachIntent.actorId || this.snapshot.me.session.id!==this.attachIntent.sessionId))) {
      this.attachIntent=null;this.attachExchange=null;this.snapshot.attach={status:'idle',provider:null,code:''};
      this.snapshot.attachProviders=[];++this.attachRead;
    }
    if (this.snapshot.status==='authenticated' && !this.attachIntent && this.envelope?.nativeAttach && this.snapshot.me?.id===this.envelope.nativeAttach.actorId && this.snapshot.me.session.id===this.envelope.nativeAttach.sessionId) {
      const packet=this.envelope.nativeAttach;
      this.attachIntent={generation:this.deps.random(),epoch:this.epoch,actorId:packet.actorId,sessionId:packet.sessionId,provider:packet.provider,transactionId:packet.transactionId,packet,dispatched:true};
      this.snapshot.attach={status:'unknown',provider:packet.provider,code:''};
    }
    if (this.snapshot.status==='guest' || this.snapshot.status==='unverifiable' || (this.snapshot.status==='authenticated' && this.detachIntent && (this.snapshot.me?.id!==this.detachIntent.actorId || this.snapshot.me.session.id!==this.detachIntent.sessionId))) {
      this.detachIntent=null;this.reauthExchange=null;this.snapshot.detach={status:'idle',provider:null,code:''};
    }
    if (this.snapshot.status==='authenticated' && !this.detachIntent && this.envelope?.nativeDetach && this.snapshot.me?.id===this.envelope.nativeDetach.actorId && this.snapshot.me.session.id===this.envelope.nativeDetach.sessionId) {
      const packet=this.envelope.nativeDetach;
      this.detachIntent={generation:this.deps.random(),epoch:this.epoch,actorId:packet.actorId,sessionId:packet.sessionId,provider:packet.provider,transactionId:packet.transactionId,packet,dispatched:true};
      this.snapshot.detach={status:'unknown',provider:packet.provider,code:''};
    }
    if (this.snapshot.status !== 'authenticated' || !this.snapshot.me || previous?.id !== this.snapshot.me.id
      || previous.session.id !== this.snapshot.me.session.id) {
      ++this.authMethodsRead; this.authMethodsView = false;
      this.snapshot.authMethods = { status: 'idle', items: [] };
    }
    if (this.snapshot.status === 'authenticated' && this.snapshot.me) {
      this.participation.setActor({ actorId: this.snapshot.me.id, sessionId: this.snapshot.me.session.id, generation: this.epoch });
    } else if (this.snapshot.status !== 'hydrating') {
      // A transient unverifiable identity must also fence callbacks if this session is later validated again.
      if (this.participation.getSnapshot().actor?.generation === this.epoch) this.epoch++;
      this.participation.setActor(null);
    }
    const actor = this.participation.getSnapshot().actor;
    if (this.snapshot.status !== 'hydrating') {
      this.messages.setActor(actor); this.gameManagement.setActor(actor); this.profile.setActor(actor);
      this.avatar.setActor(actor); this.cover.setActor(actor); this.trainer.setActor(actor);
      this.notificationPreferences.setActor(actor);
      this.gameContactPreference.setActor(actor); this.gameCourtBooking.setActor(actor);
      this.gameChatEntry.setActor(actor);
      this.gameCover.setActor(actor);
      this.privateGameVenueContacts.setActor(actor);
      this.invitationAuthoring.setActor(actor);
      this.newVenue.setActor(actor);
      this.venuePhotoCandidate.setActor(actor);
      this.gameRecommendations.setActor(actor);
      this.myGameRecommendations.setActor(actor);
      this.contact.setActor(actor);
    }
    this.safety.setActor(this.snapshot.status === 'authenticated' ? actor : null);
    this.postgame.setActor(this.snapshot.status === 'authenticated' ? actor : null);
    this.friendshipsLifecycle?.setActor(this.snapshot.status === 'authenticated' ? actor : null);
    if (this.snapshot.status === 'authenticated' && actor) {
      this.players.setScope(`native:${actor.actorId}:${actor.sessionId}:${actor.generation}`, {
        list: (filters, cursor) => this.participationRead(access => this.deps.api.players(access, filters, cursor), actor),
        detail: id => this.participationRead(access => this.deps.api.player(access, id), actor),
      });
    } else if (this.snapshot.status === 'guest' && (this.snapshot.notice === null || this.snapshot.notice === 'cancelled')) {
      const publicRead = async <T>(work: Promise<T>): Promise<T> => {
        try { return await work; } catch (error) {
          if (error instanceof PublicApiError) throw new PlayersError(error.kind, error.status);
          throw error;
        }
      };
      this.players.setScope('guest', { list: (filters, cursor) => publicRead(publicApi.players(filters, cursor)), detail: id => publicRead(publicApi.player(id)) });
    } else this.players.setScope(null, null);
    this.listeners.forEach(listener => listener());
  }
  private check(epoch: number) { if (epoch !== this.epoch) throw new NativeAuthError('stale'); }
  private empty(returnPath = this.snapshot.returnPath): SecureEnvelope {
    return { version: 1, generation: this.deps.random(), returnPath };
  }
  /** Serialize secure writes; a logout clear is queued after any already dispatched old write. */
  private persist(value: SecureEnvelope, epoch: number): Promise<void> {
    const work = this.writes.catch(() => {}).then(async () => {
      this.check(epoch);
      if (!this.writable) throw new NativeAuthError('storage');
      try { await this.deps.store.setItem(SECURE_AUTH_KEY, JSON.stringify(value)); }
      catch { throw new NativeAuthError('storage'); }
      this.check(epoch);
    });
    this.writes = work; return work;
  }
  hydrate = (): Promise<void> => {
    if (this.boot) return this.boot;
    const epoch = this.epoch;
    this.boot = (async () => {
      try {
        const raw = await this.deps.store.getItem(SECURE_AUTH_KEY); this.check(epoch);
        this.envelope = parseSecureEnvelope(raw, this.now()) ?? this.empty(null);
        this.show({ returnPath: this.envelope.returnPath });
        // Cold parse drops expired pending/unclaimed from memory only — persist that retirement
        // through the existing writer so warm/cold agree. Future/corrupt envelopes stay untouched.
        if (raw !== null) await this.persistExpiredAuthDrops(raw, epoch);
        if (this.envelope.session) await this.refresh();
        else this.show({ status: this.envelope.pending ? 'signing-in' : 'guest', notice: null });
      } catch (error) {
        if (epoch !== this.epoch) return;
        // Unknown/corrupt future storage is preserved byte-for-byte; do not silently migrate it.
        this.writable = false; this.access = null; this.envelope = null;
        this.show({ status: 'unverifiable', me: null, sessions: [], notice: error instanceof NativeAuthError && error.kind !== 'storage' ? 'signin' : 'storage' });
      }
    })();
    return this.boot;
  };
  /** When parse dropped an expired pending/goal, rewrite the cleaned envelope (same returnPath). */
  private async persistExpiredAuthDrops(raw: string, epoch: number): Promise<void> {
    if (!this.envelope || !this.writable) return;
    let mustPersist = false;
    try {
      const row = JSON.parse(raw) as Record<string, unknown>;
      if (row.version !== 1) return;
      const clock = this.now();
      const pending = row.pending && typeof row.pending === 'object' ? row.pending as Record<string, unknown> : null;
      const unclaimed = row.unclaimedPublicRoleGoal && typeof row.unclaimedPublicRoleGoal === 'object'
        ? row.unclaimedPublicRoleGoal as Record<string, unknown> : null;
      const droppedPending = !!(pending && typeof pending.expiresAt === 'number' && pending.expiresAt <= clock
        && !this.envelope.pending);
      const droppedUnclaimed = !!(unclaimed && typeof unclaimed.expiresAt === 'number' && unclaimed.expiresAt <= clock
        && !this.envelope.unclaimedPublicRoleGoal);
      if (!droppedPending && !droppedUnclaimed) return;
      mustPersist = true;
    } catch {
      // Inspect failure: leave original bytes; future/corrupt envelopes stay byte-preserved.
      return;
    }
    // Cleanup write failure must fail-closed (not guest+notice=null with expired goal still durable).
    if (!mustPersist) return;
    await this.persist(this.envelope, epoch); this.check(epoch);
  }
  /** Warm expiry: retire matching pending+goal durably; keep safe guest returnPath. */
  private async retireExpiredPendingLogin(epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    const pending = this.envelope?.pending;
    if (!pending || pending.expiresAt > this.now()) return;
    const next = ++this.epoch;
    this.clearWarmPublicGoals();
    this.exchange = null;
    const envelope = this.empty(this.envelope!.returnPath);
    this.envelope = envelope;
    this.show({ status: 'guest', me: null, sessions: [], returnPath: envelope.returnPath, notice: 'signin' });
    try { await this.persist(envelope, next); }
    catch { if (next === this.epoch) { this.writable = false; this.show({ status: 'unverifiable', notice: 'storage' }); } }
  }
  private clearWarmPublicGoals() {
    this.postgame.clearPendingPublicGoals();
  }
  private async fail(epoch: number, error: unknown) {
    if (epoch !== this.epoch) return;
    this.epoch++; const next = this.epoch;
    this.access = null; this.rotation = null; this.exchange = null; this.validation = null;
    this.clearWarmPublicGoals();
    this.envelope = this.empty();
    const kind = error instanceof NativeAuthError ? error.kind : 'network';
    this.show({ status: kind === 'network' ? 'unverifiable' : 'guest', me: null, sessions: [],
      notice: kind === 'storage' ? 'storage' : kind === 'unavailable' ? 'unavailable' : kind === 'network' ? 'network' : 'signin' });
    try { await this.persist(this.envelope, next); }
    catch { if (next === this.epoch) { this.writable = false; this.show({ status: 'unverifiable', notice: 'storage' }); } }
  }
  private async accept(
    raw: unknown,
    epoch: number,
    previous?: SecureSession,
    admittedGoal?: PublicRoleLocalGoal | null,
    goalExpiresAt?: number,
  ) {
    this.check(epoch);
    const receivedAt = this.now();
    const credentials = parseCredentials(raw, receivedAt);
    if (previous && credentials.sessionId !== previous.sessionId) throw new NativeAuthError('authority');
    // Access is still private to this work until verified identity and durable rotated refresh commit.
    const me = parseNativeMe(await this.deps.api.me(credentials.accessToken)); this.check(epoch);
    if (me.session.id !== credentials.sessionId || (previous && me.id !== previous.actorId)) throw new NativeAuthError('authority');
    const envelope: SecureEnvelope = { ...this.envelope!, session: {
      refreshToken: credentials.refreshToken, sessionId: credentials.sessionId, actorId: me.id,
      refreshExpiresAt: credentials.refreshExpiresAt, refreshAbsoluteExpiresAt: credentials.refreshAbsoluteExpiresAt,
    } };
    delete envelope.pending;
    // Refresh keeps a still-matching unclaimed goal; login exchange may admit one bound to this session.
    if (previous) {
      const prior = this.envelope?.unclaimedPublicRoleGoal;
      if (prior && prior.actorId === me.id && prior.sessionId === credentials.sessionId
          && prior.generation === envelope.generation && prior.expiresAt > this.now()) {
        envelope.unclaimedPublicRoleGoal = prior;
      } else {
        delete envelope.unclaimedPublicRoleGoal;
      }
    } else if (admittedGoal && typeof goalExpiresAt === 'number' && goalExpiresAt > this.now()
        && publicRoleGoalPath(admittedGoal) === envelope.returnPath) {
      envelope.unclaimedPublicRoleGoal = {
        ...admittedGoal,
        generation: envelope.generation,
        expiresAt: goalExpiresAt,
        actorId: me.id,
        sessionId: credentials.sessionId,
      };
    } else {
      delete envelope.unclaimedPublicRoleGoal;
    }
    await this.persist(envelope, epoch); this.check(epoch);
    this.envelope = envelope;
    const expiresAt = receivedAt + credentials.expiresIn * 1000 - 30_000;
    if (expiresAt <= this.now()) throw new NativeAuthError('expired');
    this.access = { token: credentials.accessToken, expiresAt };
    this.show({ status: 'authenticated', me, sessions: [], notice: null });
  }
  refresh = (): Promise<void> => {
    if (this.rotation) return this.rotation;
    const epoch = this.epoch, session = this.envelope?.session;
    if (!session) return Promise.resolve();
    const work = (async () => {
      try {
        this.access = null;
        this.show({ status: 'hydrating', me: null, sessions: [] });
        const consumed: SecureEnvelope = { ...this.envelope! }; delete consumed.session;
        this.envelope = consumed;
        await this.persist(consumed, epoch); this.check(epoch);
        if (Date.parse(session.refreshExpiresAt) <= this.now() || Date.parse(session.refreshAbsoluteExpiresAt) <= this.now()) throw new NativeAuthError('expired');
        const raw = await this.deps.api.refresh(session.refreshToken); this.check(epoch);
        await this.accept(raw, epoch, session);
      } catch (error) { await this.fail(epoch, error); }
    })();
    this.rotation = work;
    void work.finally(() => { if (this.rotation === work) this.rotation = null; });
    return work;
  };
  beginLogin = (
    returnPath?: string | null,
    goal?: PublicRoleLocalGoal | null,
  ): Promise<{ url: string; generation: string } | null> => {
    if (this.starting) return this.starting;
    const work = this.startLogin(returnPath, goal); this.starting = work;
    void work.finally(() => { if (this.starting === work) this.starting = null; });
    return work;
  };
  private async startLogin(
    returnPath?: string | null,
    goal?: PublicRoleLocalGoal | null,
  ): Promise<{ url: string; generation: string } | null> {
    await this.hydrate();
    if (!this.writable) return null;
    // Account switch is explicit and fences all old requests before creating the new pending login.
    const before = this.epoch;
    await this.logout(false, false);
    if (this.epoch !== before + 1 || !this.writable) return null;
    const epoch = this.epoch;
    // Generic / replacement login must never adopt a previous warm selection.
    this.clearWarmPublicGoals();
    const pathHint = canonicalReturnPath(returnPath);
    const goalPath = goal ? publicRoleGoalPath(goal) : null;
    const admitted = goal && goalPath ? parsePublicRoleLocalGoal(goal, pathHint ?? goalPath) : null;
    // Goal path wins when admitted; mismatched optional returnPath drops the goal (path-only login).
    const intent = (admitted && (!pathHint || pathHint === publicRoleGoalPath(admitted))
      ? publicRoleGoalPath(admitted) : null) ?? pathHint ?? this.snapshot.returnPath;
    const closedGoal = admitted && publicRoleGoalPath(admitted) === intent ? admitted : null;
    this.envelope = this.empty(intent);
    this.show({ status: 'signing-in', me: null, sessions: [], returnPath: intent, notice: null });
    try {
      const verifier = this.deps.random(), state = this.deps.random();
      const challenge = await this.deps.challenge(verifier); this.check(epoch);
      // Retain intent even if methods or default-off native endpoint is unavailable.
      await this.persist(this.envelope, epoch); this.check(epoch);
      const methods = await this.deps.api.methods(); this.check(epoch);
      if (!methods.some(method => method.available)) throw new NativeAuthError('unavailable');
      const transaction = parseTransaction(await this.deps.api.transaction({ clientId: NATIVE_CLIENT_ID, redirectUri: NATIVE_REDIRECT,
        codeChallenge: challenge, codeChallengeMethod: 'S256', state, ...(intent ? { returnPath: intent } : {}) }), this.now());
      this.check(epoch);
      const pending: PendingLogin = { generation: this.envelope.generation, clientId: NATIVE_CLIENT_ID, redirectUri: NATIVE_REDIRECT,
        verifier, state, transactionId: transaction.transactionId, expiresAt: Date.parse(transaction.expiresAt), returnPath: intent,
        ...(closedGoal ? { goal: closedGoal } : {}) };
      const envelope = { ...this.envelope, pending };
      await this.persist(envelope, epoch); this.check(epoch); this.envelope = envelope;
      return { url: transaction.browserStartUrl, generation: pending.generation };
    } catch (error) { await this.fail(epoch, error); return null; }
  };
  callback = async (raw: string): Promise<string | null> => {
    await this.hydrate();
    if (this.attachIntent || this.attachExchange) return this.attachCallback(raw);
    if (this.detachIntent || this.reauthExchange) return this.detachCallback(raw);
    const active = this.exchange;
    if (active) {
      try {
        if (parseCallback(raw, active.pending, this.now(), this.envelope!.generation) === active.code) return await active.work;
      } catch { /* Ignore an unrelated delivery without interrupting the legitimate exchange. */ }
      return null;
    }
    const pending = this.envelope?.pending, epoch = this.epoch;
    if (!pending) return null;
    let code: string;
    try { code = parseCallback(raw, pending, this.now(), this.envelope!.generation); }
    catch {
      if (pending.expiresAt <= this.now()) await this.retireExpiredPendingLogin(epoch);
      else this.show({ notice: this.snapshot.notice });
      return null;
    }
    // Synchronous memory consumption fences duplicate WebBrowser + Linking delivery before the first await.
    const admittedGoal = pending.goal ?? null;
    const consumed = { ...this.envelope! }; delete consumed.pending; this.envelope = consumed;
    const work = (async () => {
      try {
        await this.persist(consumed, epoch); this.check(epoch);
        const rawCredentials = await this.deps.api.exchange({ clientId: NATIVE_CLIENT_ID, redirectUri: NATIVE_REDIRECT, code, verifier: pending.verifier });
        this.check(epoch); await this.accept(rawCredentials, epoch, undefined, admittedGoal, pending.expiresAt);
        return pending.returnPath ?? '/profile';
      } catch (error) { await this.fail(epoch, error); return null; }
    })();
    this.exchange = { pending, code, work, goal: admittedGoal };
    try { return await work; }
    finally { if (this.exchange?.work === work) this.exchange = null; }
  };
  cancelLogin = async (generation?: string) => {
    await this.hydrate();
    const pending = this.envelope?.pending;
    const exchange = this.exchange;
    // Matching cancel must fence in-flight exchange after pending was consumed; obsolete
    // generation cannot erase a newer pending or a different in-flight exchange.
    if (generation) {
      if (pending) {
        if (generation !== this.envelope!.generation) return;
      } else if (exchange) {
        if (generation !== exchange.pending.generation) return;
      } else return;
    } else if (!pending && !exchange) return;
    const epoch = ++this.epoch;
    this.clearWarmPublicGoals();
    this.exchange = null;
    const envelope = this.empty(); this.envelope = envelope;
    this.show({ status: 'guest', me: null, sessions: [], notice: 'cancelled' });
    try { await this.persist(envelope, epoch); } catch (error) { await this.fail(epoch, error); }
  };
  /**
   * Durable at-most-once claim of an unclaimed public-role goal for the current actor/session.
   * Synchronous reservation before any await; failed clear write never opens a sheet.
   */
  claimPublicRoleGoal = async (): Promise<PublicRoleLocalGoal | null> => {
    await this.hydrate();
    const epoch = this.epoch;
    const envelope = this.envelope;
    const unclaimed = envelope?.unclaimedPublicRoleGoal;
    const session = envelope?.session;
    const me = this.snapshot.me;
    if (!envelope || !unclaimed || !session || this.snapshot.status !== 'authenticated' || !me) return null;
    if (unclaimed.actorId !== session.actorId || unclaimed.sessionId !== session.sessionId
        || unclaimed.actorId !== me.id || unclaimed.sessionId !== me.session.id
        || unclaimed.generation !== envelope.generation) {
      return null;
    }
    // Reserve synchronously — sharing one promise that delivers the same goal is not at-most-once.
    if (this.envelope !== envelope || this.envelope.unclaimedPublicRoleGoal !== unclaimed) return null;
    const reserved: SecureEnvelope = { ...envelope };
    delete reserved.unclaimedPublicRoleGoal;
    this.envelope = reserved;
    const closed = parsePublicRoleLocalGoal({
      mode: unclaimed.mode, role: unclaimed.role, roleHandle: unclaimed.roleHandle, origin: unclaimed.origin,
    }, envelope.returnPath);
    const deadline = unclaimed.expiresAt;
    const persistReserved = async () => {
      await this.persist(reserved, epoch); this.check(epoch);
    };
    if (!closed || deadline <= this.now()) {
      try { await persistReserved(); }
      catch { if (epoch === this.epoch) { this.writable = false; this.show({ status: 'unverifiable', notice: 'storage' }); } }
      return null;
    }
    try { await persistReserved(); }
    catch {
      if (epoch === this.epoch) { this.writable = false; this.show({ status: 'unverifiable', notice: 'storage' }); }
      return null;
    }
    // Recheck epoch / actor / original deadline after durable clearing before handoff.
    if (epoch !== this.epoch || this.snapshot.status !== 'authenticated' || !this.snapshot.me) return null;
    if (this.snapshot.me.id !== unclaimed.actorId || this.snapshot.me.session.id !== unclaimed.sessionId) return null;
    if (deadline <= this.now()) return null;
    return closed;
  };
  private async token(epoch: number): Promise<string> {
    if (this.rotation) await this.rotation;
    else if (!this.access || this.access.expiresAt <= this.now()) await this.refresh();
    this.check(epoch);
    if (!this.access || this.access.expiresAt <= this.now()) throw new NativeAuthError('authority');
    return this.access.token;
  }
  validate = (): Promise<void> => {
    if (this.validation) return this.validation;
    const epoch = this.epoch;
    const work = (async () => {
      await this.hydrate();
      // Foreground warm expiry: retire expired pending/goal without a background timer.
      if (this.envelope?.pending && this.envelope.pending.expiresAt <= this.now()) {
        await this.retireExpiredPendingLogin(this.epoch);
        return;
      }
      if (!this.envelope?.session) return;
      try {
        const access = await this.token(epoch);
        const me = parseNativeMe(await this.deps.api.me(access)); this.check(epoch);
        if (me.id !== this.envelope?.session?.actorId || me.session.id !== this.envelope?.session?.sessionId) throw new NativeAuthError('authority');
        this.show({ status: 'authenticated', me, notice: null });
      } catch (error) {
        if (epoch !== this.epoch) return;
        if (error instanceof NativeAuthError && error.kind === 'network') this.show({ status: 'unverifiable', me: null, sessions: [], notice: 'network' });
        else await this.fail(epoch, error);
      }
    })();
    this.validation = work;
    void work.finally(() => { if (this.validation === work) this.validation = null; });
    return work;
  };
  private detachCurrent(intent:DetachIntent) {
    return this.detachIntent===intent && intent.epoch===this.epoch && this.snapshot.status==='authenticated'
      && this.snapshot.me?.id===intent.actorId && this.snapshot.me.session.id===intent.sessionId
      && this.envelope?.session?.actorId===intent.actorId && this.envelope.session.sessionId===intent.sessionId;
  }
  chooseDetach = (provider:'vk'|'yandex') => {
    if (this.snapshot.status!=='authenticated' || !this.snapshot.me || !this.envelope?.session || !this.writable
      || this.emailChangeIntent || this.envelope.nativeEmailChange || this.emailUnlinkIntent || this.envelope.nativeEmailUnlink || this.emailLinkIntent || this.envelope.nativeEmailLink || this.attachIntent || !['idle','done','error'].includes(this.snapshot.detach.status) || this.envelope.nativeDetach) return;
    if (this.snapshot.authMethods.status!=='ready' || this.snapshot.authMethods.items.length<2
      || !this.snapshot.authMethods.items.some(item=>item.type==='oauth' && item.method===provider)) return;
    this.detachIntent={generation:this.deps.random(),epoch:this.epoch,actorId:this.snapshot.me.id,sessionId:this.snapshot.me.session.id,provider};
    this.show({detach:{status:'confirm',provider,code:''}});
  };
  beginDetach = async ():Promise<{url:string;generation:string}|null> => {
    const intent=this.detachIntent;
    if (!intent || this.snapshot.detach.status!=='confirm' || !this.detachCurrent(intent)) return null;
    this.show({detach:{status:'browser',provider:intent.provider,code:''}});
    try {
      const access=await this.token(intent.epoch);if(!this.detachCurrent(intent)) return null;
      const verifier=this.deps.random(),state=this.deps.random(),challenge=await this.deps.challenge(verifier);
      if(!this.detachCurrent(intent)) return null;
      const tx=parseTransaction(await this.deps.api.reauthTransaction(access,{clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,codeChallenge:challenge,codeChallengeMethod:'S256',state,operation:'oauth_detach',provider:intent.provider}),this.now());
      if(!this.detachCurrent(intent)) { void this.deps.api.cancelReauth(access,tx.transactionId).catch(()=>{});return null; }
      intent.transactionId=tx.transactionId;
      intent.pending={generation:intent.generation,clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,verifier,state,transactionId:tx.transactionId,expiresAt:Date.parse(tx.expiresAt),returnPath:null};
      return {url:tx.browserStartUrl,generation:intent.generation};
    } catch(error) {
      if(this.detachIntent!==intent) return null;
      if(error instanceof NativeAuthError && error.kind==='authority') await this.fail(intent.epoch,error);
      else this.show({detach:{status:'error',provider:intent.provider,code:error instanceof NativeReauthError?error.code:'REAUTH_FAILED'}});
      return null;
    }
  };
  private async detachCallback(raw:string):Promise<string|null> {
    const intent=this.detachIntent,active=this.reauthExchange;
    if(active) {
      try { if(parseCallback(raw,active.pending,this.now(),active.pending.generation)===active.code) return await active.work; } catch { /* unrelated delivery */ }
      return null;
    }
    const pending=intent?.pending;
    if(!intent || !pending || !this.detachCurrent(intent)) return null;
    let code:string;
    try {code=parseCallback(raw,pending,this.now(),intent.generation);}catch {if(pending.expiresAt<=this.now()) await this.cancelDetach(intent.generation);return null;}
    delete intent.pending; // synchronous admission fences WebBrowser + Linking duplicates
    const work=(async()=>{
      try {
        const access=await this.token(intent.epoch);if(!this.detachCurrent(intent)) return null;
        const proof=parseReauthProof(await this.deps.api.reauthExchange(access,{transactionId:pending.transactionId,clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,code,verifier:pending.verifier}),this.now(),pending.transactionId,intent.provider);
        if(!this.detachCurrent(intent)) return null;
        intent.proof=proof;this.show({detach:{status:'ready',provider:intent.provider,code:''}});
      } catch(error) {
        if(this.detachIntent!==intent) return null;
        if(error instanceof NativeAuthError && error.kind==='authority') await this.fail(intent.epoch,error);
        else this.show({detach:{status:'error',provider:intent.provider,code:error instanceof NativeReauthError?error.code:'REAUTH_FAILED'}});
      }
      return null; // never replace identity, route, or dispatch detach from a callback
    })();
    this.reauthExchange={code,pending,work};
    try{return await work;}finally{if(this.reauthExchange?.work===work)this.reauthExchange=null;}
  }
  confirmDetach = async () => {
    const intent=this.detachIntent;
    if(!intent || !this.detachCurrent(intent) || !['ready','unknown'].includes(this.snapshot.detach.status)) return;
    const wasUnknown=this.snapshot.detach.status==='unknown';
    const packet=intent.packet ?? (intent.proof ? {actorId:intent.actorId,sessionId:intent.sessionId,provider:intent.provider,transactionId:intent.proof.transactionId,proof:intent.proof.proof,expiresAt:intent.proof.expiresAt,key:this.deps.random()}:null);
    if(!packet) return;
    if(!intent.packet && Date.parse(packet.expiresAt)<=this.now()) {await this.cancelDetach();this.show({detach:{status:'error',provider:intent.provider,code:'REAUTH_PROOF_EXPIRED'}});return;}
    intent.packet=packet;
    this.show({detach:{status:'sending',provider:intent.provider,code:''}});
    try {
      const envelope={...this.envelope!,nativeDetach:packet};this.envelope=envelope;
      await this.persist(envelope,intent.epoch);if(!this.detachCurrent(intent)) return;
      const access=await this.token(intent.epoch);if(!this.detachCurrent(intent)) return;
      intent.dispatched=true;
      const receipt=parseDetachReceipt(await this.deps.api.detachAuthMethod(access,{transactionId:packet.transactionId,proof:packet.proof},packet.key),packet);
      if(!this.detachCurrent(intent) || receipt.provider!==intent.provider) return;
      const cleared={...this.envelope!};delete cleared.nativeDetach;
      await this.persist(cleared,intent.epoch);if(!this.detachCurrent(intent))return;
      this.envelope=cleared;this.detachIntent=null;
      this.show({detach:{status:'done',provider:intent.provider,code:''}});
      if(this.authMethodsView) await this.loadAuthMethods();
    } catch(error) {
      if(this.detachIntent!==intent) return;
      if(error instanceof NativeAuthError && error.kind==='authority') {await this.fail(intent.epoch,error);return;}
      // A packet durably stored before dispatch remains UNKNOWN on timeout/invalid receipt/storage failure.
      // Only explicit user confirmation can send this exact key again; inventory is not settlement.
      if(!wasUnknown && error instanceof NativeReauthError && error.kind==='refused') {
        // A definitive first-attempt refusal is known not to have committed. Retire this proof.
        intent.dispatched=false;
        await this.cancelDetach();
        if(intent.epoch===this.epoch && !this.detachIntent) this.show({detach:{status:'error',provider:intent.provider,code:error.code}});
      } else if(intent.dispatched) this.show({detach:{status:'unknown',provider:intent.provider,code:''}});
      else {
        await this.cancelDetach();
        if(intent.epoch===this.epoch && !this.detachIntent) this.show({detach:{status:'error',provider:intent.provider,code:'REAUTH_FAILED'}});
      }
    }
  };
  cancelDetach = async (generation?:string) => {
    const intent=this.detachIntent;
    if(!intent || (generation && intent.generation!==generation) || intent.dispatched || this.snapshot.detach.status==='unknown') return;
    const access=this.access && this.access.expiresAt>this.now()?this.access.token:null;
    this.detachIntent=null;this.reauthExchange=null;
    if(this.envelope?.nativeDetach) {
      const cleared={...this.envelope};delete cleared.nativeDetach;this.envelope=cleared;
      try{await this.persist(cleared,intent.epoch);}catch { /* no mutation was admitted; secure writer retains failure */ }
    }
    if(intent.epoch!==this.epoch || this.detachIntent) return;
    this.show({detach:{status:'idle',provider:null,code:''}});
    if(intent.transactionId && access) void this.deps.api.cancelReauth(access,intent.transactionId).catch(()=>{});
  };
  private attachCurrent(intent:AttachIntent) {
    return this.attachIntent===intent && intent.epoch===this.epoch && this.snapshot.status==='authenticated'
      && this.snapshot.me?.id===intent.actorId && this.snapshot.me.session.id===intent.sessionId
      && this.envelope?.session?.actorId===intent.actorId && this.envelope.session.sessionId===intent.sessionId;
  }
  chooseAttach = (provider:'vk'|'yandex') => {
    if (this.snapshot.status!=='authenticated' || !this.snapshot.me || !this.envelope?.session || !this.writable
      || this.emailChangeIntent || this.envelope.nativeEmailChange || this.emailUnlinkIntent || this.envelope.nativeEmailUnlink || this.emailLinkIntent || this.envelope.nativeEmailLink || this.detachIntent || !['idle','done','error'].includes(this.snapshot.attach.status) || this.envelope.nativeAttach) return;
    if (this.snapshot.authMethods.status!=='ready' || !this.snapshot.attachProviders.includes(provider)
      || this.snapshot.authMethods.items.some(item=>item.type==='oauth' && item.method===provider)) return;
    this.attachIntent={generation:this.deps.random(),epoch:this.epoch,actorId:this.snapshot.me.id,sessionId:this.snapshot.me.session.id,provider};
    this.show({attach:{status:'confirm',provider,code:''}});
  };
  beginAttach = async ():Promise<{url:string;generation:string}|null> => {
    const intent=this.attachIntent;
    if (!intent || this.snapshot.attach.status!=='confirm' || !this.attachCurrent(intent)) return null;
    this.show({attach:{status:'browser',provider:intent.provider,code:''}});
    try {
      const access=await this.token(intent.epoch);if(!this.attachCurrent(intent)) return null;
      const verifier=this.deps.random(),state=this.deps.random(),challenge=await this.deps.challenge(verifier);
      if(!this.attachCurrent(intent)) return null;
      const tx=parseTransaction(await this.deps.api.attachTransaction(access,{clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,codeChallenge:challenge,codeChallengeMethod:'S256',state,operation:'oauth_attach',provider:intent.provider}),this.now());
      if(!this.attachCurrent(intent)) { void this.deps.api.cancelAttach(access,tx.transactionId).catch(()=>{});return null; }
      intent.transactionId=tx.transactionId;
      intent.pending={generation:intent.generation,clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,verifier,state,transactionId:tx.transactionId,expiresAt:Date.parse(tx.expiresAt),returnPath:null};
      return {url:tx.browserStartUrl,generation:intent.generation};
    } catch(error) {
      if(this.attachIntent!==intent) return null;
      if(error instanceof NativeAuthError && error.kind==='authority') await this.fail(intent.epoch,error);
      else this.show({attach:{status:'error',provider:intent.provider,code:error instanceof NativeReauthError?error.code:'ATTACH_FAILED'}});
      return null;
    }
  };
  private async attachCallback(raw:string):Promise<string|null> {
    const intent=this.attachIntent,active=this.attachExchange;
    if(active) {
      try { if(parseCallback(raw,active.pending,this.now(),active.pending.generation)===active.code) return await active.work; } catch { /* unrelated delivery */ }
      return null;
    }
    const pending=intent?.pending;
    if(!intent || !pending || !this.attachCurrent(intent)) return null;
    let code:string;
    try {code=parseCallback(raw,pending,this.now(),intent.generation);}catch {if(pending.expiresAt<=this.now()) await this.cancelAttach(intent.generation);return null;}
    delete intent.pending; // synchronous admission fences WebBrowser + Linking duplicates
    const work=(async()=>{
      try {
        const access=await this.token(intent.epoch);if(!this.attachCurrent(intent)) return null;
        const proof=parseAttachProof(await this.deps.api.attachExchange(access,{transactionId:pending.transactionId,clientId:NATIVE_CLIENT_ID,redirectUri:NATIVE_REDIRECT,code,verifier:pending.verifier}),this.now(),pending.transactionId,intent.provider);
        if(!this.attachCurrent(intent)) return null;
        intent.proof=proof;this.show({attach:{status:'ready',provider:intent.provider,code:''}});
      } catch(error) {
        if(this.attachIntent!==intent) return null;
        if(error instanceof NativeAuthError && error.kind==='authority') await this.fail(intent.epoch,error);
        else this.show({attach:{status:'error',provider:intent.provider,code:error instanceof NativeReauthError?error.code:'ATTACH_FAILED'}});
      }
      return null; // never replace identity, route, or dispatch attach from a callback
    })();
    this.attachExchange={code,pending,work};
    try{return await work;}finally{if(this.attachExchange?.work===work)this.attachExchange=null;}
  }
  confirmAttach = async () => {
    const intent=this.attachIntent;
    if(!intent || !this.attachCurrent(intent) || !['ready','unknown'].includes(this.snapshot.attach.status)) return;
    const wasUnknown=this.snapshot.attach.status==='unknown';
    const packet=intent.packet ?? (intent.proof ? {actorId:intent.actorId,sessionId:intent.sessionId,provider:intent.provider,transactionId:intent.proof.transactionId,proof:intent.proof.proof,expiresAt:intent.proof.expiresAt,key:this.deps.random()}:null);
    if(!packet) return;
    if(!intent.packet && Date.parse(packet.expiresAt)<=this.now()) {await this.cancelAttach();this.show({attach:{status:'error',provider:intent.provider,code:'ATTACH_PROOF_EXPIRED'}});return;}
    intent.packet=packet;
    this.show({attach:{status:'sending',provider:intent.provider,code:''}});
    try {
      const envelope={...this.envelope!,nativeAttach:packet};this.envelope=envelope;
      await this.persist(envelope,intent.epoch);if(!this.attachCurrent(intent)) return;
      const access=await this.token(intent.epoch);if(!this.attachCurrent(intent)) return;
      intent.dispatched=true;
      const receipt=parseAttachReceipt(await this.deps.api.attachAuthMethod(access,{transactionId:packet.transactionId,proof:packet.proof},packet.key),packet);
      if(!this.attachCurrent(intent) || receipt.provider!==intent.provider) return;
      const cleared={...this.envelope!};delete cleared.nativeAttach;
      await this.persist(cleared,intent.epoch);if(!this.attachCurrent(intent))return;
      this.envelope=cleared;this.attachIntent=null;
      this.show({attach:{status:'done',provider:intent.provider,code:''}});
      if(this.authMethodsView) {await this.loadAuthMethods();await this.loadAttachMethods();}
    } catch(error) {
      if(this.attachIntent!==intent) return;
      if(error instanceof NativeAuthError && error.kind==='authority') {await this.fail(intent.epoch,error);return;}
      // A packet durably stored before dispatch remains UNKNOWN on timeout/invalid receipt/storage failure.
      // Only explicit user confirmation can send this exact key again; inventory is not settlement.
      if(!wasUnknown && error instanceof NativeReauthError && error.kind==='refused') {
        // A definitive first-attempt refusal is known not to have committed. Retire this proof.
        intent.dispatched=false;
        await this.cancelAttach();
        if(intent.epoch===this.epoch && !this.attachIntent) this.show({attach:{status:'error',provider:intent.provider,code:error.code}});
      } else if(intent.dispatched) this.show({attach:{status:'unknown',provider:intent.provider,code:''}});
      else {
        await this.cancelAttach();
        if(intent.epoch===this.epoch && !this.attachIntent) this.show({attach:{status:'error',provider:intent.provider,code:'ATTACH_FAILED'}});
      }
    }
  };
  cancelAttach = async (generation?:string) => {
    const intent=this.attachIntent;
    if(!intent || (generation && intent.generation!==generation) || intent.dispatched || this.snapshot.attach.status==='unknown') return;
    this.attachIntent=null;this.attachExchange=null;
    if(this.envelope?.nativeAttach) {
      const cleared={...this.envelope};delete cleared.nativeAttach;this.envelope=cleared;
      try{await this.persist(cleared,intent.epoch);}catch { /* no mutation was admitted; secure writer retains failure */ }
    }
    if(intent.epoch!==this.epoch || this.attachIntent) return;
    this.show({attach:{status:'idle',provider:null,code:''}});
    if(intent.transactionId) {try {const access=await this.token(intent.epoch);if(intent.epoch===this.epoch) await this.deps.api.cancelAttach(access,intent.transactionId);}catch { /* Local retirement is final even when server cancellation is unavailable. */ }}
  };
  private emailUnlinkCurrent(intent:EmailUnlinkIntent) {
    return this.emailUnlinkIntent===intent && intent.epoch===this.epoch && this.snapshot.status==='authenticated'
      && this.snapshot.me?.id===intent.actorId && this.snapshot.me.session.id===intent.sessionId
      && this.envelope?.session?.actorId===intent.actorId && this.envelope.session.sessionId===intent.sessionId;
  }
  chooseEmailUnlink = (expectedMethodId:string) => {
    if(this.snapshot.status!=='authenticated' || !this.snapshot.me || !this.envelope?.session || !this.writable || !this.authMethodsView
      || this.attachIntent || this.detachIntent || this.emailLinkIntent || this.envelope.nativeEmailLink || this.envelope.nativeAttach || this.envelope.nativeDetach || this.emailChangeIntent || this.envelope.nativeEmailChange || this.emailUnlinkIntent || this.envelope.nativeEmailUnlink
      || this.snapshot.authMethods.status!=='ready' || this.snapshot.authMethods.items.length<2
      || !this.snapshot.authMethods.items.some(item=>item.type==='email_code' && item.methodId===expectedMethodId))return;
    this.emailUnlinkIntent={epoch:this.epoch,actorId:this.snapshot.me.id,sessionId:this.snapshot.me.session.id,expectedMethodId};
    this.show({emailUnlink:{status:'confirm',expectedMethodId,code:''}});
  };
  confirmEmailUnlink = async () => {
    const intent=this.emailUnlinkIntent;
    if(!intent || !this.emailUnlinkCurrent(intent) || !this.authMethodsView || !this.writable || !['confirm','unknown'].includes(this.snapshot.emailUnlink.status))return;
    const wasUnknown=this.snapshot.emailUnlink.status==='unknown',view=this.emailUnlinkView,attempt=++this.emailUnlinkDispatch;
    const command=intent.command??{actorId:intent.actorId,sessionId:intent.sessionId,key:this.deps.random(),expectedMethodId:intent.expectedMethodId};intent.command=command;
    const current=()=>this.emailUnlinkCurrent(intent) && this.authMethodsView && view===this.emailUnlinkView && attempt===this.emailUnlinkDispatch;
    this.show({emailUnlink:{status:'sending',expectedMethodId:command.expectedMethodId,code:''}});
    try {
      const envelope={...this.envelope!,nativeEmailUnlink:command};this.envelope=envelope;
      await this.persist(envelope,intent.epoch);if(!current())return;
      const access=await this.token(intent.epoch);if(!current())return;
      intent.dispatched=true;
      const raw=await this.deps.api.emailUnlink(access,{expectedMethodId:command.expectedMethodId},command.key);if(!current())return;
      parseNativeEmailUnlinkReceipt(raw,command);
      const cleared={...this.envelope!};delete cleared.nativeEmailUnlink;
      await this.persist(cleared,intent.epoch);if(!current())return;
      this.envelope=cleared;this.emailUnlinkIntent=null;this.show({emailUnlink:{status:'done',expectedMethodId:null,code:''}});
      await this.loadAuthMethods();await this.loadAttachMethods();
    } catch(error) {
      if(!current())return;
      if(error instanceof NativeAuthError && error.kind==='authority'){await this.fail(intent.epoch,error);return;}
      const terminal=error instanceof NativeEmailUnlinkTerminalError?parseNativeEmailUnlinkTerminalReceipt(error.receipt,error.code,error.status,command):undefined;
      const knownPreflight=!wasUnknown && error instanceof NativeReauthError && error.kind==='refused' && ['RECENT_AUTH_REQUIRED','EMAIL_REQUEST_INVALID','EMAIL_FLOW_REQUIRED'].includes(error.code);
      if(terminal || knownPreflight) {
        const cleared={...this.envelope!};delete cleared.nativeEmailUnlink;
        try{await this.persist(cleared,intent.epoch);if(!current())return;this.envelope=cleared;}
        catch{this.show({emailUnlink:{status:'unknown',expectedMethodId:command.expectedMethodId,code:''}});return;}
        this.emailUnlinkIntent=null;this.show({emailUnlink:{status:'error',expectedMethodId:null,code:error instanceof NativeReauthError?error.code:''}});
      } else this.show({emailUnlink:{status:'unknown',expectedMethodId:command.expectedMethodId,code:error instanceof NativeReauthError?error.code:''}});
    }
  };
  cancelEmailUnlink = async () => {
    ++this.emailUnlinkView;
    const intent=this.emailUnlinkIntent;if(!intent)return;
    if(intent.dispatched || this.snapshot.emailUnlink.status==='unknown') {
      this.show({emailUnlink:{status:'unknown',expectedMethodId:intent.expectedMethodId,code:this.snapshot.emailUnlink.code}});return;
    }
    if(this.envelope?.nativeEmailUnlink) {
      const cleared={...this.envelope};delete cleared.nativeEmailUnlink;
      try{await this.persist(cleared,intent.epoch);if(!this.emailUnlinkCurrent(intent))return;this.envelope=cleared;}
      catch{if(this.emailUnlinkCurrent(intent))this.show({emailUnlink:{status:'unknown',expectedMethodId:intent.expectedMethodId,code:'EMAIL_STORAGE_FAILED'}});return;}
    }
    if(!this.emailUnlinkCurrent(intent))return;
    this.emailUnlinkIntent=null;this.show({emailUnlink:{status:'idle',expectedMethodId:null,code:''}});
  };
  private emailChangeCurrent(intent:EmailChangeIntent){return this.emailChangeIntent===intent&&intent.epoch===this.epoch&&this.snapshot.status==='authenticated'&&this.snapshot.me?.id===intent.actorId&&this.snapshot.me.session.id===intent.sessionId&&this.envelope?.session?.actorId===intent.actorId&&this.envelope.session.sessionId===intent.sessionId;}
  chooseEmailChange=(expectedMethodId:string)=>{
    if(this.snapshot.status!=='authenticated'||!this.snapshot.me||!this.envelope?.session||!this.writable||!this.authMethodsView||this.snapshot.authMethods.status!=='ready'||!this.snapshot.authMethods.items.some(x=>x.type==='email_code'&&x.methodId===expectedMethodId)
      ||!this.snapshot.emailChangeAvailable||this.emailChangeIntent||this.envelope.nativeEmailChange||this.emailLinkIntent||this.envelope.nativeEmailLink||this.emailUnlinkIntent||this.envelope.nativeEmailUnlink||this.attachIntent||this.envelope.nativeAttach||this.detachIntent||this.envelope.nativeDetach)return;
    this.emailChangeIntent={epoch:this.epoch,actorId:this.snapshot.me.id,sessionId:this.snapshot.me.session.id,expectedMethodId,phase:'email_change_current'};this.show({emailChange:{status:'current',phase:'email_change_current',challenge:null,command:null,code:''}});
  };
  private async runEmailChange(operation:NativeEmailChangeCommand['operation'],value?:string){
    const intent=this.emailChangeIntent;if(!intent||!this.emailChangeCurrent(intent)||!this.authMethodsView||!this.writable||['idle','done','error','sending'].includes(this.snapshot.emailChange.status))return;
    const wasUnknown=this.snapshot.emailChange.status==='unknown';if(intent.command&&(intent.command.operation!==operation||!wasUnknown))return;
    if(!intent.command&&(operation==='issue'?!['current','new'].includes(this.snapshot.emailChange.status):!(intent.challenge??intent.retryTarget)))return;
    if(operation==='issue'&&intent.phase==='email_change'&&(!value?.trim()||value.trim().length>254)){this.show({emailChange:{...this.snapshot.emailChange,code:'EMAIL_REQUEST_INVALID'}});return;}
    if(operation==='verify'&&!/^\d{8}$/.test(value??'')){this.show({emailChange:{...this.snapshot.emailChange,code:'EMAIL_CODE_FORMAT'}});return;}
    const command:NativeEmailChangeCommand=intent.command??{actorId:intent.actorId,sessionId:intent.sessionId,key:this.deps.random(),phase:intent.phase,operation,expectedMethodId:intent.expectedMethodId,
      ...(operation==='issue'?(intent.phase==='email_change'?{proofChallengeId:intent.proofChallengeId}:{}):{challengeId:(intent.challenge??intent.retryTarget)!.challengeId,expectedGeneration:(intent.challenge??intent.retryTarget)!.generation})};
    if(command.phase==='email_change'&&operation==='issue'&&!command.proofChallengeId)return;
    intent.command=command;const view=this.emailChangeView,attempt=++this.emailChangeDispatch,current=()=>this.emailChangeCurrent(intent)&&this.authMethodsView&&view===this.emailChangeView&&attempt===this.emailChangeDispatch;
    this.show({emailChange:{status:'sending',phase:command.phase,challenge:intent.challenge??null,command:operation,code:''}});
    try{
      const envelope={...this.envelope!,nativeEmailChange:command};this.envelope=envelope;await this.persist(envelope,intent.epoch);if(!current())return;const access=await this.token(intent.epoch);if(!current())return;intent.dispatched=true;
      const raw=operation==='issue'?await this.deps.api.emailChangeIssue(access,command.phase,{expectedMethodId:command.expectedMethodId,...(command.phase==='email_change'?{email:value!.trim(),proofChallengeId:command.proofChallengeId!}:{})},command.key)
        :operation==='resend'?await this.deps.api.emailChangeResend(access,command.phase,command.challengeId!,{expectedGeneration:command.expectedGeneration!},command.key)
        :await this.deps.api.emailChangeVerify(access,command.phase,command.challengeId!,{expectedGeneration:command.expectedGeneration!,code:value!},command.key);
      if(!current())return;const receipt=operation==='verify'?parseNativeEmailChangeReceipt(raw,command):null,challenge=operation!=='verify'?parseNativeEmailChangeChallenge(raw,command):null;
      const cleared={...this.envelope!};delete cleared.nativeEmailChange;await this.persist(cleared,intent.epoch);if(!current())return;this.envelope=cleared;intent.command=undefined;intent.dispatched=false;intent.retryTarget=undefined;
      if(receipt?.operation==='email_change_current'){
        intent.phase='email_change';intent.proofChallengeId=receipt.proofChallengeId;intent.challenge=undefined;this.show({emailChange:{status:'new',phase:'email_change',challenge:null,command:null,code:''}});
      }else if(receipt){this.emailChangeIntent=null;this.show({emailChange:{status:'done',phase:'email_change',challenge:null,command:null,code:''}});await this.loadAuthMethods();await this.loadAttachMethods();}
      else{intent.challenge=challenge!;this.show({emailChange:{status:'code',phase:intent.phase,challenge:challenge!,command:null,code:''}});}
    }catch(error){
      if(!current())return;if(error instanceof NativeAuthError&&error.kind==='authority'){await this.fail(intent.epoch,error);return;}
      const terminal=error instanceof NativeEmailChangeTerminalError?parseNativeEmailChangeTerminalReceipt(error.receipt,error.code,error.status,command):undefined;
      const knownPreflight=!wasUnknown&&error instanceof NativeReauthError&&error.kind==='refused'&&['EMAIL_REQUEST_INVALID','EMAIL_CODE_FORMAT','EMAIL_FLOW_REQUIRED','EMAIL_GENERATION_CHANGED','EMAIL_CHALLENGE_NOT_FOUND','RECENT_AUTH_REQUIRED','EMAIL_RATE_LIMITED','EMAIL_CURRENT_PROOF_REQUIRED','EMAIL_UNCHANGED','EMAIL_METHOD_CHANGED'].includes(error.code);
      if(terminal||knownPreflight){
        const cleared={...this.envelope!};delete cleared.nativeEmailChange;
        try{await this.persist(cleared,intent.epoch);if(!current())return;this.envelope=cleared;}catch{this.show({emailChange:{status:'unknown',phase:command.phase,challenge:intent.challenge??null,command:operation,code:''}});return;}
        intent.command=undefined;intent.dispatched=false;
        const code=error instanceof NativeReauthError?error.code:'';
        if(['RECENT_AUTH_REQUIRED','EMAIL_METHOD_CHANGED'].includes(code)){this.emailChangeIntent=null;this.show({emailChange:{status:'error',phase:command.phase,challenge:null,command:null,code}});return;}
        if(terminal?.recovery==='restart'||code==='EMAIL_CURRENT_PROOF_REQUIRED'){intent.phase='email_change_current';intent.proofChallengeId=undefined;intent.challenge=undefined;intent.retryTarget=undefined;}
        else if(terminal?.recovery==='code')intent.retryTarget={challengeId:command.challengeId!,generation:command.expectedGeneration!};
        this.show({emailChange:{status:intent.challenge||intent.retryTarget?'code':intent.phase==='email_change_current'?'current':'new',phase:intent.phase,challenge:intent.challenge??null,command:null,code}});
      }else if(intent.dispatched||wasUnknown){this.show({emailChange:{status:'unknown',phase:command.phase,challenge:intent.challenge??null,command:operation,code:error instanceof NativeReauthError?error.code:''}});}
      else{await this.cancelEmailChange();if(intent.epoch===this.epoch&&this.emailChangeView===view+1&&this.authMethodsView&&!this.emailChangeIntent&&!this.envelope?.nativeEmailChange)this.show({emailChange:{status:'error',phase:command.phase,challenge:null,command:null,code:'EMAIL_STORAGE_FAILED'}});}
    }
  }
  issueEmailChange=(email?:string)=>this.runEmailChange('issue',email);
  resendEmailChange=()=>this.runEmailChange('resend');
  verifyEmailChange=(code:string)=>this.runEmailChange('verify',code);
  refreshEmailChange=async()=>{
    const intent=this.emailChangeIntent,id=intent?.challenge?.challengeId??intent?.retryTarget?.challengeId??intent?.command?.challengeId,view=this.emailChangeView;if(!intent||!id||!this.emailChangeCurrent(intent)||!this.authMethodsView)return;
    try{const access=await this.token(intent.epoch);if(!this.emailChangeCurrent(intent)||view!==this.emailChangeView||!this.authMethodsView)return;const challenge=parseNativeEmailChangeChallenge(await this.deps.api.emailChangeStatus(access,intent.phase,id),{phase:intent.phase,expectedMethodId:intent.expectedMethodId,challengeId:id});if(!this.emailChangeCurrent(intent)||view!==this.emailChangeView||!this.authMethodsView)return;intent.challenge=challenge;this.show({emailChange:{...this.snapshot.emailChange,challenge}});}
    catch(error){if(!this.emailChangeCurrent(intent)||view!==this.emailChangeView)return;if(error instanceof NativeAuthError&&error.kind==='authority')await this.fail(intent.epoch,error);else this.show({emailChange:{...this.snapshot.emailChange,code:error instanceof NativeReauthError?error.code:'EMAIL_STATUS_UNAVAILABLE'}});}
  };
  cancelEmailChange=async()=>{
    ++this.emailChangeView;const intent=this.emailChangeIntent;if(!intent)return;
    if(intent.dispatched||this.snapshot.emailChange.status==='unknown'){this.show({emailChange:{status:'unknown',phase:intent.phase,challenge:intent.challenge??null,command:intent.command?.operation??null,code:this.snapshot.emailChange.code}});return;}
    if(this.envelope?.nativeEmailChange){const cleared={...this.envelope};delete cleared.nativeEmailChange;try{await this.persist(cleared,intent.epoch);if(!this.emailChangeCurrent(intent))return;this.envelope=cleared;}catch{if(this.emailChangeCurrent(intent))this.show({emailChange:{status:'unknown',phase:intent.phase,challenge:intent.challenge??null,command:intent.command?.operation??null,code:'EMAIL_STORAGE_FAILED'}});return;}}
    if(!this.emailChangeCurrent(intent))return;this.emailChangeIntent=null;this.show({emailChange:{status:'idle',phase:'email_change_current',challenge:null,command:null,code:''}});
  };
  private emailLinkCurrent(intent:EmailLinkIntent) {
    return this.emailLinkIntent===intent && intent.epoch===this.epoch && this.snapshot.status==='authenticated'
      && this.snapshot.me?.id===intent.actorId && this.snapshot.me.session.id===intent.sessionId
      && this.envelope?.session?.actorId===intent.actorId && this.envelope.session.sessionId===intent.sessionId;
  }
  chooseEmailLink = () => {
    if(this.snapshot.status!=='authenticated' || !this.snapshot.me || !this.envelope?.session || !this.writable || !this.authMethodsView
      || this.emailChangeIntent || this.envelope.nativeEmailChange || this.emailUnlinkIntent || this.envelope.nativeEmailUnlink || !this.snapshot.emailLinkAvailable || this.attachIntent || this.detachIntent || this.emailLinkIntent || this.envelope.nativeEmailLink) return;
    this.emailLinkIntent={epoch:this.epoch,actorId:this.snapshot.me.id,sessionId:this.snapshot.me.session.id};
    this.show({emailLink:{status:'address',challenge:null,command:null,code:''}});
  };
  private async runEmailLink(operation:NativeEmailCommand['operation'],value?:string) {
    const intent=this.emailLinkIntent;
    if(!intent || !this.emailLinkCurrent(intent) || !this.authMethodsView || !this.writable || ['sending','idle','done'].includes(this.snapshot.emailLink.status)) return;
    const wasUnknown=this.snapshot.emailLink.status==='unknown';
    if(intent.command && (intent.command.operation!==operation || !wasUnknown)) return;
    if(!intent.command && (operation==='issue'?this.snapshot.emailLink.status!=='address':!(intent.challenge??intent.retryTarget))) return;
    if(operation==='issue' && (!value?.trim() || value.trim().length>254)) {this.show({emailLink:{...this.snapshot.emailLink,code:'EMAIL_REQUEST_INVALID'}});return;}
    if(operation==='verify' && !/^\d{8}$/.test(value??'')) {this.show({emailLink:{...this.snapshot.emailLink,code:'EMAIL_CODE_FORMAT'}});return;}
    const command=intent.command??{actorId:intent.actorId,sessionId:intent.sessionId,key:this.deps.random(),operation,
      ...(operation==='issue'?{}:{challengeId:(intent.challenge??intent.retryTarget)!.challengeId,expectedGeneration:(intent.challenge??intent.retryTarget)!.generation})};
    intent.command=command;
    const view=this.emailLinkView,attempt=++this.emailLinkDispatch;
    const current=()=>this.emailLinkCurrent(intent) && this.authMethodsView && view===this.emailLinkView && attempt===this.emailLinkDispatch;
    this.show({emailLink:{status:'sending',challenge:intent.challenge??null,command:operation,code:''}});
    try {
      const envelope={...this.envelope!,nativeEmailLink:command};this.envelope=envelope;
      await this.persist(envelope,intent.epoch);if(!current())return;
      const access=await this.token(intent.epoch);if(!current())return;
      intent.dispatched=true;
      // Inputs are transient. Durable UNKNOWN contains only owner/key/challenge/generation.
      const raw=operation==='issue'?await this.deps.api.emailLinkIssue(access,{email:value!.trim()},command.key)
        :operation==='resend'?await this.deps.api.emailLinkResend(access,command.challengeId!,{expectedGeneration:command.expectedGeneration!},command.key)
        :await this.deps.api.emailLinkVerify(access,command.challengeId!,{expectedGeneration:command.expectedGeneration!,code:value!},command.key);
      if(!current())return;
      const challenge=operation==='verify'?(parseNativeEmailReceipt(raw,command),null):parseNativeEmailChallenge(raw,command);
      const cleared={...this.envelope!};delete cleared.nativeEmailLink;
      await this.persist(cleared,intent.epoch);if(!current())return;
      this.envelope=cleared;intent.command=undefined;intent.dispatched=false;
      if(operation==='verify') {
        this.emailLinkIntent=null;this.show({emailLink:{status:'done',challenge:null,command:null,code:''}});
        await this.loadAuthMethods();await this.loadAttachMethods();
      } else {
        intent.challenge=challenge!;this.show({emailLink:{status:'code',challenge:challenge!,command:null,code:''}});
      }
    } catch(error) {
      if(!current())return;
      if(error instanceof NativeAuthError && error.kind==='authority') {await this.fail(intent.epoch,error);return;}
      const terminal=error instanceof NativeEmailTerminalError ? parseNativeEmailTerminalReceipt(error.receipt,error.code,error.status,command) : undefined;
      if((!wasUnknown || terminal) && error instanceof NativeReauthError && error.kind==='refused') {
        const cleared={...this.envelope!};delete cleared.nativeEmailLink;
        try {await this.persist(cleared,intent.epoch);if(!current())return;this.envelope=cleared;}catch {this.show({emailLink:{status:'unknown',challenge:intent.challenge??null,command:operation,code:''}});return;}
        intent.command=undefined;intent.dispatched=false;
        intent.retryTarget=terminal?.recovery==='code'?{challengeId:command.challengeId!,generation:command.expectedGeneration!}:undefined;
        if(terminal?.recovery==='restart')intent.challenge=undefined;
        this.show({emailLink:{status:(intent.challenge??intent.retryTarget)?'code':'address',challenge:intent.challenge??null,command:null,code:error.code}});
      } else if(intent.dispatched || wasUnknown) {
        this.show({emailLink:{status:'unknown',challenge:intent.challenge??null,command:operation,code:error instanceof NativeReauthError?error.code:''}});
      } else {
        await this.cancelEmailLink();
        if(intent.epoch===this.epoch)this.show({emailLink:{status:'idle',challenge:null,command:null,code:'EMAIL_STORAGE_FAILED'}});
      }
    }
  }
  issueEmailLink = (email:string) => this.runEmailLink('issue',email);
  resendEmailLink = () => this.runEmailLink('resend');
  verifyEmailLink = (code:string) => this.runEmailLink('verify',code);
  refreshEmailLink = async () => {
    const intent=this.emailLinkIntent,id=intent?.challenge?.challengeId??intent?.retryTarget?.challengeId??intent?.command?.challengeId,view=this.emailLinkView;
    if(!intent || !id || !this.emailLinkCurrent(intent) || !this.authMethodsView)return;
    try {
      const access=await this.token(intent.epoch);if(!this.emailLinkCurrent(intent)||view!==this.emailLinkView||!this.authMethodsView)return;
      const challenge=parseNativeEmailChallenge(await this.deps.api.emailLinkStatus(access,id));
      if(challenge.challengeId!==id)throw new NativeAuthError('invalid');
      if(!this.emailLinkCurrent(intent)||view!==this.emailLinkView||!this.authMethodsView)return;
      // Status/consumed inventory never settles a command receipt or triggers verification.
      intent.challenge=challenge;this.show({emailLink:{...this.snapshot.emailLink,challenge}});
    } catch(error) {
      if(!this.emailLinkCurrent(intent)||view!==this.emailLinkView)return;
      if(error instanceof NativeAuthError && error.kind==='authority')await this.fail(intent.epoch,error);
      else this.show({emailLink:{...this.snapshot.emailLink,code:error instanceof NativeReauthError?error.code:'EMAIL_STATUS_UNAVAILABLE'}});
    }
  };
  cancelEmailLink = async () => {
    ++this.emailLinkView;
    const intent=this.emailLinkIntent;if(!intent)return;
    if(intent.dispatched || this.snapshot.emailLink.status==='unknown') {
      this.show({emailLink:{status:'unknown',challenge:intent.challenge??null,command:intent.command?.operation??null,code:this.snapshot.emailLink.code}});return;
    }
    this.emailLinkIntent=null;
    if(this.envelope?.nativeEmailLink) {
      const cleared={...this.envelope};delete cleared.nativeEmailLink;this.envelope=cleared;
      try{await this.persist(cleared,intent.epoch);}catch { /* Secure writer remains failed closed; no command was dispatched. */ }
    }
    if(intent.epoch===this.epoch && !this.emailLinkIntent)this.show({emailLink:{status:'idle',challenge:null,command:null,code:''}});
  };
  /** Profile view lifetime is distinct from the authentication epoch; closing retires late reads too. */
  retireAuthMethods = () => {
    ++this.authMethodsRead; this.authMethodsView = false;
    void this.cancelEmailUnlink();
    void this.cancelEmailChange();
    ++this.attachRead; this.show({attachProviders:[],emailLinkAvailable:false,emailChangeAvailable:false});
    if (this.snapshot.authMethods.status !== 'idle' || this.snapshot.authMethods.items.length) {
      this.show({ authMethods: { status: 'idle', items: [] } });
    }
  };
  loadAttachMethods = async () => {
    const actor=this.snapshot.me,epoch=this.epoch,read=++this.attachRead;
    this.show({attachProviders:[],emailLinkAvailable:false,emailChangeAvailable:false});
    if(!actor || this.snapshot.status!=='authenticated' || !this.authMethodsView) return;
    try {
      const methods=await this.deps.api.methods();
      if(read!==this.attachRead || epoch!==this.epoch || !this.authMethodsView || this.snapshot.status!=='authenticated' || this.snapshot.me?.id!==actor.id || this.snapshot.me.session.id!==actor.session.id || this.snapshot.authMethods.status!=='ready') return;
      this.show({emailChangeAvailable:methods.some(item=>item.method==='email'&&item.available)&&this.snapshot.authMethods.items.some(item=>item.type==='email_code'),emailLinkAvailable:methods.some(item=>item.method==='email' && item.available) && !this.snapshot.authMethods.items.some(item=>item.type==='email_code'),attachProviders:methods.filter(item=>item.available && (item.method==='vk' || item.method==='yandex') && !this.snapshot.authMethods.items.some(linked=>linked.type==='oauth' && linked.method===item.method)).map(item=>item.method as 'vk'|'yandex')});
    } catch { /* Missing discovery never invents an available provider or changes the valid login. */ }
  };
  loadAuthMethods = async () => {
    const actor = this.snapshot.me;
    if (this.snapshot.status !== 'authenticated' || !actor || !this.envelope?.session) {
      this.retireAuthMethods(); return;
    }
    const epoch = this.epoch, read = ++this.authMethodsRead;
    this.authMethodsView = true;
    const current = () => this.authMethodsView && read === this.authMethodsRead && epoch === this.epoch
      && this.snapshot.status === 'authenticated' && this.snapshot.me?.id === actor.id
      && this.snapshot.me.session.id === actor.session.id && this.envelope?.session?.actorId === actor.id
      && this.envelope.session.sessionId === actor.session.id;
    this.show({ authMethods: { status: 'loading', items: [] } });
    try {
      const access = await this.token(epoch);
      if (!current()) return;
      const items = parseOwnAuthMethods(await this.deps.api.ownAuthMethods(access));
      if (current()) this.show({ authMethods: { status: 'ready', items } });
    } catch (error) {
      if (!current()) return;
      if (error instanceof NativeAuthError && ['authority', 'expired'].includes(error.kind)) await this.fail(epoch, error);
      else this.show({ authMethods: { status: 'error', items: [] } });
    }
  };
  loadSessions = async () => {
    const epoch = this.epoch;
    try {
      const access = await this.token(epoch), rows = parseSessions(await this.deps.api.sessions(access)); this.check(epoch);
      if (!this.envelope?.session) throw new NativeAuthError('authority');
      this.show({ sessions: rows, notice: null });
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (error instanceof NativeAuthError && error.kind === 'authority') await this.fail(epoch, error);
      else this.show({ sessions: [], notice: 'network' });
    }
  };
  revokeSession = async (id: string | null) => {
    const epoch = this.epoch;
    const current = id !== null && id === this.envelope?.session?.sessionId;
    try {
      const access = await this.token(epoch), key = this.deps.random(); this.check(epoch);
      // No mutation replay, even on ambiguous response; caller can reread actual owned sessions.
      if (id === null) await this.deps.api.revokeOthers(access, key);
      else await this.deps.api.revoke(access, id, key);
      this.check(epoch);
      if (current) await this.logout(false); else await this.loadSessions();
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (current || (error instanceof NativeAuthError && error.kind === 'authority')) await this.fail(epoch, error);
      else this.show({ sessions: [], notice: 'remote-unconfirmed' });
    }
  };
  logout = async (report = true, forgetCreation = true) => {
    const refresh = this.envelope?.session?.refreshToken, access = this.access?.token;
    const epoch = ++this.epoch;
    this.rotation = null; this.exchange = null; this.validation = null; this.access = null;
    if (!forgetCreation) this.clearWarmPublicGoals();
    const envelope = this.empty(); this.envelope = envelope;
    if (forgetCreation) this.gameManagement.forgetCreation();
    if (forgetCreation) this.profile.forget();
    if (forgetCreation) this.avatar.forget();
    if (forgetCreation) this.cover.forget();
    if (forgetCreation) this.trainer.forget();
    if (forgetCreation) this.notificationPreferences.forget();
    if (forgetCreation) this.gameContactPreference.forget();
    if (forgetCreation) this.gameCourtBooking.forget();
    if (forgetCreation) this.gameChatEntry.forget();
    if (forgetCreation) this.gameCover.forget();
    if (forgetCreation) this.privateGameVenueContacts.forget();
    if (forgetCreation) this.invitationAuthoring.forget();
    if (forgetCreation) this.newVenue.forget();
    if (forgetCreation) this.venuePhotoCandidate.forget();
    if (forgetCreation) this.gameRecommendations.forget();
    if (forgetCreation) this.myGameRecommendations.forget();
    if (forgetCreation) this.contact.forget();
    if (forgetCreation) this.safety.forget();
    if (forgetCreation) this.postgame.forget();
    if (forgetCreation) this.friendshipsLifecycle?.forget();
    this.show({ status: 'guest', me: null, sessions: [], notice: null });
    // Queue the local clear immediately. Remote revocation is bounded by the API timeout and never persisted/retried.
    const clear = this.persist(envelope, epoch).catch(() => {
      if (epoch === this.epoch) { this.writable = false; this.show({ status: 'unverifiable', notice: 'storage' }); }
    });
    const revoke = refresh || access ? this.deps.api.logout(refresh, access).catch(() => {
      if (report && epoch === this.epoch) this.show({ notice: 'remote-unconfirmed' });
    }) : Promise.resolve();
    await clear;
    // Account-switch caller can continue after local clear; snapshot credentials remain private to this one bounded revoke.
    void revoke;
  };
}
