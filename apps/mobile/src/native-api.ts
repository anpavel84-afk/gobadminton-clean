import { parseNotificationPreferences, parseNotificationReceipt, notificationWire, type NotificationPacket } from './notification-preferences.ts';
import { parseNativeEmailChangeTerminalReceipt, NativeEmailChangeTerminalError } from './native-auth-protocol.ts';
import type { NativeEmailChangePhase, NativeEmailChangeIssueRequest } from '@gobadminton/contracts/native-auth';
import { CommunityError, communityWire, commentsPath, id as communityId } from './venue-community.ts';
import type { Packet as CommunityPacket, Query as CommunityQuery } from './venue-community.ts';
import { gameCommentWire, gameCommentsPath } from './game-comments.ts';
import type { GameCommentPacket, GameCommentQuery } from './game-comments.ts';
import {
  COMMENT_PHOTO_MAX_BYTES, PHOTO_RIGHTS, isCommentPhotoMime, isPhotoReceipt,
} from './venue-comment-photos.ts';
import type { VenueCommentPhotoReceipt } from './venue-comment-photos.ts';
import { PostgameError, postgameId, cursor as postgameCursor, resultsQuery, historyQuery, wire as postgameWire, parseResults, parseOwnResults, parseReminders, parseAttendanceDispute, parseAttendanceHistory, parsePersonalNote, parseMeReviewsPage, reviewsQuery } from './postgame.ts';
import type { Packet as PostgamePacket, ResultsQuery } from './postgame.ts';
import { parseConsentPreview, parseOwnEligibility, parseOwnPublicRoleReviewsPage } from './public-role-reviews.ts';
import type { ConsentPreview } from './public-role-reviews.ts';
import {
  parseOwnVenueEligibility,
  parseOwnVenueReviewsPage,
  parseSelectedOwnVenueReview,
  parseVenueConsentPreview,
  type OwnVenueEligibility,
  type OwnVenueReviewsPage,
  type SelectedOwnVenueReview,
  type VenueConsentPreview,
  type VenueReviewTopic,
} from './venue-reviews.ts';
import { isVenueId } from './venues.ts';
import {
  actorAwareRoleReputationPath,
  parseActorAwareRoleReputationSummary,
} from './role-reputation.ts';
import type { ActorAwareRoleReputationSummary, RoleKind } from './role-reputation.ts';
import { interestWire, statesPath, parsePlayInterestReceipt, PlayInterestError } from './play-interests.ts';
import type { PlayInterestPacket } from './play-interests.ts';
import {
  FriendshipError, friendshipWire, friendshipStatesPath, friendshipsListPath,
  parseFriendshipList, parseFriendshipReceipt, parseFriendshipStates, parseSocialCapabilities,
} from './friendships.ts';
import type { FriendshipPacket, FriendsTab } from './friendships.ts';
import {
  GameRecommendationError, listGameRecommendationsPath, parseGameRecommendationDecisionReceipt,
  parseGameRecommendationList, parseGameRecommendationReceipt, recommendationDecisionWire,
  recommendationWire, sendGameRecommendationPath,
} from './game-recommendations.ts';
import type {
  GameRecommendationDecisionPacket, GameRecommendationPacket,
} from './game-recommendations.ts';
import { RadarError, RADAR_WIRE, resultProof } from './radar.ts';
import type { RadarRead, RadarCommand } from './radar.ts';
import { SafetyError, parseSafetyReceipt, safetyWire } from './safety.ts';
import type { SafetyPacket } from './safety.ts';
import { parseContactState, parseContactResult } from './contact.ts';
import type { ContactPacket } from './contact.ts';
import { ProfileError, parseCoverReceipt, parseLookingIntent, parseOwnAvatar, parseOwnProfile, profileWireBody, visibilityWireBody } from './profile.ts';
import type { AvatarReceipt, CoverReceipt, LookingPacket, ProfileMutationPacket, VisibilityPacket } from './profile.ts';
import { lookingDeleteWire, lookingPutWire } from './looking-for-game.ts';
import type { AvatarPacket } from './profile-avatar.ts';
import type { CoverPacket } from './profile-cover.ts';
import { parseCreatorProfile, parsePreferences, parseOwnTrainer } from './game-management.ts';
import type { ManagementPacket } from './game-management.ts';
import { gameContactPreferenceWire } from './game-contact-preference.ts';
import { courtBookingWire, parseGameCourtBooking, type CourtBookingPacket } from './game-court-booking.ts';
import { admitGameCoverUpload, parseGameCoverReceipt, type GameCoverPacket } from './game-cover.ts';
import { parsePrivateGameVenueContacts } from './private-game-venue-contacts.ts';
import { invitationCreateWire, type InvitationCreatePacket } from './invitation-authoring.ts';
import {
  NewVenueError, newVenueWire, parseCreatedVenue, parseDuplicateCandidates,
  type NewVenuePacket,
} from './new-venue.ts';
import {
  VenuePhotoCandidateError, admitCandidateUpload, candidateEvidenceHeaders,
  parseVenuePhotoCandidate, type VenuePhotoCandidatePacket,
} from './venue-photo-candidate.ts';
import type { GameContactPacket } from './game-contact-preference.ts';
import {
  parseTrainerProfile, trainerDeactivateWire, trainerUpsertWire,
} from './trainer-profile.ts';
import type { TrainerPacket } from './trainer-profile.ts';
import { MessagesError, messageId, parseMessageMutation, parseInbox, parseCounts, parseConversation, parseChat, parseMembers, parseMessage, parseMessagePage, parseInvitation, parseInvitationPage, parseOwnMessageIdentity, resourcePath, mutationPath } from './messages.ts';
import type { InboxFilter, MessageResource, MessageAction, MessageBody } from './messages.ts';
import { PlayersError, parsePlayer, parsePlayerPage, playerQuery } from './players.ts';
import type { PlayerFilters } from './players.ts';
import { ParticipationError, parseCursorPage, parseAuthenticatedGame, parseManagedGame, parseParticipation } from './participation.ts';
import { NATIVE_CLIENT_ID, NATIVE_ORIGIN, NativeAuthError, NativeReauthError, NativeEmailTerminalError, NativeEmailUnlinkTerminalError, parseNativeEmailUnlinkTerminalReceipt, parseNativeEmailTerminalReceipt, parseMethods } from './native-auth-protocol.ts';
import type { NativeExchangeRequest, NativeTransactionRequest, NativeReauthTransactionRequest, NativeReauthExchangeRequest, NativeDetachRequest, NativeAttachTransactionRequest, NativeAttachExchangeRequest, NativeAttachRequest } from '@gobadminton/contracts/native-auth';

export function createNativeApi(fetcher: typeof fetch = fetch) {
  // Deliberately closed route surface: never forward caller URLs, cookies, Origin or browser bridge commands.
  async function request(path: string, method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT', body?: unknown, access?: string, key?: string, participation = false, players = false, messages = false, profile = false, safety = false, radarActivation?: string, reauth = false, emailLink = false): Promise<unknown> {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method, credentials: 'omit', redirect: 'error', signal: controller.signal,
        ...(path === '/me/auth-methods' || path === '/me/push' || reauth ? { cache: 'no-store' as const } : {}),
        headers: { Accept: 'application/json', ...(emailLink ? { 'X-GB-Email-Auth': '1' } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(access ? { Authorization: `Bearer ${access}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...(radarActivation ? { 'X-Radar-Activation-Id': radarActivation } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (reauth && !response.ok) {
        let code='',terminal,unlinkTerminal,changeTerminal;
        try {const row=await response.json();if(typeof row?.code==='string' && /^[A-Z_]{1,80}$/.test(row.code)) code=row.code;
          if(emailLink && method==='POST' && /^\/me\/auth-methods\/email\/link\/challenges\/[0-9a-f-]{36}\/verify$/i.test(path)) terminal=parseNativeEmailTerminalReceipt(row?.nativeEmailReceipt,code,response.status);
          if(emailLink && method==='DELETE' && path==='/me/auth-methods/email') unlinkTerminal=parseNativeEmailUnlinkTerminalReceipt(row?.nativeEmailUnlinkReceipt,code,response.status);
          if(emailLink && method==='POST' && /^\/me\/auth-methods\/email\/change(?:\/current)?\/challenges(?:\/[0-9a-f-]{36}\/(?:resend|verify))?$/i.test(path)) changeTerminal=parseNativeEmailChangeTerminalReceipt(row?.nativeEmailChangeReceipt,code,response.status);
        }catch { /* No private errors retained. */ }
        if (response.status===401) {
          // This exact exchange refusal expires the handoff, not the original native session.
          if (method==='POST' && (path==='/auth/native/reauth/exchange' || path==='/auth/native/attach/exchange') && code==='INVALID_NATIVE_GRANT') throw new NativeReauthError('refused',code);
          throw new NativeAuthError('authority');
        }
        if(changeTerminal)throw new NativeEmailChangeTerminalError(code,response.status,changeTerminal);
        if(unlinkTerminal)throw new NativeEmailUnlinkTerminalError(code,response.status,unlinkTerminal);
        if(terminal)throw new NativeEmailTerminalError(code,response.status,terminal);
        throw new NativeReauthError([400,403,404,409,422,429].includes(response.status) && code!=='COMMAND_IN_PROGRESS'?'refused':'network',code);
      }
      if (safety && !response.ok) {
        let code = 'UNKNOWN';
        try { const problem = await response.json(); if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code; } catch { /* No private response text retained. */ }
        throw new SafetyError(response.status === 401 ? 'authority' : response.status < 500 && [400,403,404,409,422,429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'business' : 'network', response.status, code);
      }
      if (profile && !response.ok) {
        let code = 'UNKNOWN';
        try { const problem = await response.json(); if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code; } catch { /* No raw text retained. */ }
        const moderationStatus: Record<string, number> = { PUBLIC_TEXT_CONTENT_REJECTED: 422, MODERATION_TEMPORARILY_UNAVAILABLE: 503, MODERATION_POLICY_MISMATCH: 503, MODERATION_RATE_LIMITED: 429 };
        throw new ProfileError(response.status >= 500 ? 'network' : response.status === 401 ? 'authority'
          : code !== 'COMMAND_IN_PROGRESS' && (moderationStatus[code] === response.status || [400,403,404,409,422,429].includes(response.status)) ? 'business' : 'network', response.status, code);
      }
      if (messages && !response.ok) {
        let code = 'UNKNOWN';
        try { const problem = await response.json(); if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code; } catch { /* no response text retained */ }
        throw new MessagesError([401,403,404].includes(response.status) ? 'private'
          : [400,409,422,429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'business' : 'network', response.status, code);
      }
      if (participation && !response.ok) {
        let code = 'UNKNOWN';
        try {
          const problem = await response.json();
          const candidate = problem?.code;
          if (typeof candidate === 'string' && ['FORM_INVALID', 'TRAINER_PROFILE_INACTIVE', 'GAME_PREFERENCES_VERSION_CONFLICT', 'GAME_PREFERENCES_INVALID', 'HOST_PUBLIC_CONTACT_INVALID', 'COMMAND_IN_PROGRESS', 'VERSION_CONFLICT', 'GAME_FULL', 'APPLICATION_CLOSED', 'GAME_ALREADY_STARTED', 'GAME_NOT_PUBLISHED', 'EXPECTED_GAME_VERSION_INVALID', 'EXPECTED_VERSION_INVALID', 'PARTICIPATION_NOT_FOUND', 'CAPABILITY_RESTRICTED', 'PARTICIPATION_STATUS_CONFLICT', 'KEY_REUSED'].includes(candidate)) code = candidate;
        } catch { /* Do not expose raw responses. */ }
        throw new ParticipationError(response.status === 401 ? 'authority'
          : [400, 403, 404, 409, 422].includes(response.status) ? 'business' : 'network', response.status, code);
      }
      if (response.status === 401 || response.status === 403) throw new NativeAuthError('authority');
      if (players && !response.ok) throw new PlayersError(response.status === 404 ? 'unavailable' : 'server', response.status);
      if (response.status === 404 || response.status === 503) throw new NativeAuthError('unavailable');
      if (!response.ok) throw new NativeAuthError('invalid');
      return response.status === 204 ? undefined : await response.json();
    } catch (error) {
      if (error instanceof NativeReauthError || error instanceof SafetyError || error instanceof NativeAuthError || error instanceof ParticipationError || error instanceof PlayersError || error instanceof MessagesError || error instanceof ProfileError || error instanceof NewVenueError) throw error;
      if (reauth) throw new NativeReauthError('network');
      if (safety) throw new SafetyError(error instanceof SyntaxError ? 'invalid' : 'network');
      if (profile) throw new ProfileError(error instanceof SyntaxError ? 'invalid' : 'network');
      if (messages) throw new MessagesError(error instanceof SyntaxError ? 'invalid' : 'network');
      if (participation) throw new ParticipationError(error instanceof SyntaxError ? 'invalid' : 'network');
      // Never forward server errors, response text, fetch URLs or credentials.
      throw new NativeAuthError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timeout); }
  }
  const emailLinkPath = (id:string,suffix='') => {
    if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new NativeAuthError('invalid');
    return `/me/auth-methods/email/link/challenges/${id}${suffix}`;
  };
  const emailLinkRequest = (path:string,access:string,body?:unknown,key?:string) => request(path,body===undefined?'GET':'POST',body,access,key,false,false,false,false,false,undefined,true,true);
  const emailChangePath=(phase:NativeEmailChangePhase,id?:string,suffix='')=>{
    if(!['email_change_current','email_change'].includes(phase) || (id!==undefined&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)))throw new NativeAuthError('invalid');
    return `/me/auth-methods/email/change${phase==='email_change_current'?'/current':''}/challenges${id?'/'+id+suffix:''}`;
  };
  const reauthRequest = (path:string,access:string,body:unknown,key?:string) => request(path,'POST',body,access,key,false,false,false,false,false,undefined,true);
  const privateMessage = (path: string, access: string, body?: MessageBody, key?: string) => request(path, body === undefined ? 'GET' : 'POST', body, access, key, false, false, true);
  const radarRequest = async (path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', access: string, body?: unknown, key?: string, activationId?: string) => {
    try { return await request(path, method, body, access, key, false, false, true, false, false, activationId); }
    catch (error) {
      if (error instanceof MessagesError && error.status === 401) throw new NativeAuthError('authority');
      if (error instanceof MessagesError) throw new RadarError(error.status >= 400 && error.status < 500 && error.code !== 'COMMAND_IN_PROGRESS' ? 'business' : error.kind === 'invalid' ? 'invalid' : 'network', error.status, error.code);
      throw error;
    }
  };
  async function interestRequest(path: string, access: string, packet?: PlayInterestPacket) {
    const wire = packet ? interestWire(packet) : null;
    if (wire && wire.path !== path) throw new PlayInterestError('invalid');
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method: packet ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
          ...(packet ? {'Content-Type':'application/json','Idempotency-Key':packet.key} : {}) },
        ...(wire ? {body:JSON.stringify(wire.body)} : {}),
      });
      if (response.status === 401) throw new NativeAuthError('authority');
      if (!response.ok) {
        let code = '';
        try { const row = await response.json(); if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code=row.code; } catch { /* No raw response retained. */ }
        throw new PlayInterestError([400,403,404,409,422,429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'refused' : 'network',response.status,code);
      }
      return await response.json();
    } catch (error) {
      if(error instanceof NativeAuthError || error instanceof PlayInterestError) throw error;
      throw new PlayInterestError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timeout); }
  }
  async function friendshipRequest(path: string, access: string, packet?: FriendshipPacket) {
    const wire = packet ? friendshipWire(packet) : null;
    if (wire && wire.path !== path) throw new FriendshipError('invalid');
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method: packet ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
          ...(packet ? { 'Content-Type': 'application/json', 'Idempotency-Key': packet.key } : {}) },
        ...(wire ? { body: JSON.stringify(wire.body) } : {}),
      });
      if (response.status === 401) throw new NativeAuthError('authority');
      if (!response.ok) {
        let code = '';
        try {
          const row = await response.json();
          if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code = row.code;
        } catch { /* No raw response retained. */ }
        throw new FriendshipError(
          [400, 403, 404, 409, 422, 429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'refused' : 'network',
          response.status, code,
        );
      }
      return await response.json();
    } catch (error) {
      if (error instanceof NativeAuthError || error instanceof FriendshipError) throw error;
      throw new FriendshipError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timeout); }
  }
  async function recommendationRequest(
    path: string,
    access: string,
    packet?: GameRecommendationPacket | GameRecommendationDecisionPacket,
  ) {
    const wire = packet
      ? ('action' in packet ? recommendationDecisionWire(packet) : recommendationWire(packet))
      : null;
    if (wire && wire.path !== path) throw new GameRecommendationError('invalid');
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method: packet ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
          ...(packet ? { 'Content-Type': 'application/json', 'Idempotency-Key': packet.key } : {}) },
        ...(wire ? { body: JSON.stringify(wire.body) } : {}),
      });
      if (response.status === 401) throw new NativeAuthError('authority');
      if (!response.ok) {
        let code = '';
        try {
          const row = await response.json();
          if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code = row.code;
        } catch { /* No raw response retained. */ }
        throw new GameRecommendationError(
          [400, 403, 404, 409, 422, 429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'refused' : 'network',
          response.status, code,
        );
      }
      return await response.json();
    } catch (error) {
      if (error instanceof NativeAuthError || error instanceof GameRecommendationError) throw error;
      throw new GameRecommendationError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timeout); }
  }
  async function postgameRequest(path: string, access: string, packet?: PostgamePacket): Promise<unknown> {
    const operation = packet ? postgameWire(packet) : null;
    if (operation && (operation.path !== path || packet?.path !== path || packet.method !== operation.method || !packet.key)) throw new PostgameError('invalid');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method: operation?.method ?? 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
          ...(packet ? { 'Content-Type': 'application/json', 'Idempotency-Key': packet.key } : {}) },
        ...(operation ? {body: JSON.stringify(operation.body)} : {}),
      });
      if (response.status === 401) throw new NativeAuthError('authority');
      if (!response.ok) {
        let code = '';
        try { const row = await response.json(); if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code=row.code; } catch { /* No private response text retained. */ }
        throw new PostgameError(response.status >= 500 || code === 'COMMAND_IN_PROGRESS' ? 'network'
          : [403,404].includes(response.status) ? 'private' : [400,409,422,429].includes(response.status) ? 'business' : 'network',response.status,code);
      }
      if (![200, 201].includes(response.status)) throw new PostgameError('invalid');
      return await response.json();
    } catch(error) {
      if(error instanceof NativeAuthError || error instanceof PostgameError) throw error;
      throw new PostgameError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timer); }
  }
  async function communityRequest(
    path: string,
    access: string,
    packet?: Readonly<{ method: string; key: string; body: Readonly<Record<string, unknown>> }>,
  ): Promise<unknown> {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`${NATIVE_ORIGIN}/v1${path}`, {
        method: packet?.method ?? 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${access}`,
          ...(packet ? {'Content-Type':'application/json', 'Idempotency-Key':packet.key} : {}) },
        ...(packet ? {body: JSON.stringify(packet.body)} : {}),
      });
      if (response.status === 401) throw new NativeAuthError('authority');
      if (!response.ok) {
        let code = '';
        try { const row = await response.json(); if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code = row.code; } catch { /* Never retain private error/detail. */ }
        const moderationFailure = ['MODERATION_TEMPORARILY_UNAVAILABLE','MODERATION_POLICY_MISMATCH'].includes(code);
        throw new CommunityError(moderationFailure ? 'refused' : [403,404].includes(response.status) ? 'private'
          : [400,409,422,429].includes(response.status) && code !== 'COMMAND_IN_PROGRESS' ? 'refused' : 'network', response.status, code);
      }
      if (![200,201].includes(response.status)) throw new CommunityError('invalid');
      return await response.json();
    } catch (error) {
      if (error instanceof CommunityError || error instanceof NativeAuthError) throw error;
      throw new CommunityError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally { clearTimeout(timer); }
  }
  return {
    communityOwn: (access: string, venueId: string) => communityRequest(`/venues/${communityId(venueId)}/community-rating/me`, access),
    communityComments: (access: string, query: CommunityQuery) => communityRequest(commentsPath(query), access),
    communityDetail: (access: string, commentId: string) => communityRequest(`/comments/${communityId(commentId)}`, access),
    communityMutation: (access: string, packet: CommunityPacket) => { const wire = communityWire(packet); return communityRequest(wire.path, access, packet); },
    gameComments: (access: string, query: GameCommentQuery) => communityRequest(gameCommentsPath(query), access),
    gameCommentMutation: (access: string, packet: GameCommentPacket) => {
      const wire = gameCommentWire(packet);
      return communityRequest(wire.path, access, { key: packet.key, method: wire.method, body: wire.body });
    },
    /** Closed RAW BINARY comment-photo upload — image bytes only; never CSRF or cookie auth. */
    uploadCommentPhoto: async (
      access: string,
      input: Readonly<{ venueId: string; key: string; mime: string; bytes: Uint8Array }>,
    ): Promise<VenueCommentPhotoReceipt> => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const venueId = communityId(input.venueId);
        communityId(input.key);
        if (!isCommentPhotoMime(input.mime) || !input.bytes.byteLength || input.bytes.byteLength > COMMENT_PHOTO_MAX_BYTES) {
          throw new CommunityError('invalid');
        }
        const body = new Uint8Array(input.bytes.byteLength);
        body.set(input.bytes);
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/venues/${encodeURIComponent(venueId)}/comment-photos`, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Content-Type': input.mime,
            'Idempotency-Key': input.key,
            'X-Photo-Rights': PHOTO_RIGHTS,
          },
          body,
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = '';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new CommunityError(
            [403, 404].includes(response.status) ? 'private'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 409, 413, 415, 422, 429].includes(response.status) ? 'refused'
                : 'network',
            response.status,
            code,
          );
        }
        if (response.status !== 201) throw new CommunityError('invalid');
        const raw = await response.json();
        if (!isPhotoReceipt(raw, venueId, 'ready')) throw new CommunityError('invalid');
        return raw;
      } catch (error) {
        if (error instanceof CommunityError || error instanceof NativeAuthError) throw error;
        throw new CommunityError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    commentPhotoStatus: async (
      access: string,
      input: Readonly<{ id: string; venueId: string }>,
    ): Promise<VenueCommentPhotoReceipt> => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const photoId = communityId(input.id);
        const venueId = communityId(input.venueId);
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/venue-photo-submissions/${encodeURIComponent(photoId)}`, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
          },
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = '';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new CommunityError(
            [403, 404].includes(response.status) ? 'private'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 409, 422, 429].includes(response.status) ? 'refused'
                : 'network',
            response.status,
            code,
          );
        }
        const raw = await response.json();
        if (!isPhotoReceipt(raw, venueId, 'ready', photoId)) throw new CommunityError('invalid');
        return raw;
      } catch (error) {
        if (error instanceof CommunityError || error instanceof NativeAuthError) throw error;
        throw new CommunityError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    withdrawCommentPhoto: async (
      access: string,
      input: Readonly<{ id: string; key: string; venueId: string }>,
    ): Promise<VenueCommentPhotoReceipt> => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const photoId = communityId(input.id);
        const venueId = communityId(input.venueId);
        communityId(input.key);
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/venue-photo-submissions/${encodeURIComponent(photoId)}`, {
          method: 'DELETE',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': input.key,
            'X-Photo-Version': '1',
          },
          body: JSON.stringify({ expectedVersion: 1 }),
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = '';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new CommunityError(
            [403, 404].includes(response.status) ? 'private'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 409, 422, 429].includes(response.status) ? 'refused'
                : 'network',
            response.status,
            code,
          );
        }
        const raw = await response.json();
        if (!isPhotoReceipt(raw, venueId, 'withdrawn', photoId)) throw new CommunityError('invalid');
        return raw;
      } catch (error) {
        if (error instanceof CommunityError || error instanceof NativeAuthError) throw error;
        throw new CommunityError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    postgameOwn: async (access: string, cursor?: string) => parseOwnResults(await postgameRequest(`/me/game-results?limit=20${cursor ? `&cursor=${encodeURIComponent(postgameCursor(cursor))}` : ''}`,access)),
    postgameResults: async (access: string, gameId: string, query?: ResultsQuery) => parseResults(await postgameRequest(`/games/${postgameId(gameId)}/results${resultsQuery(query)}`,access)),
    postgameReminders: async (access: string) => parseReminders(await postgameRequest('/me/postgame-reminders?limit=20',access)),
    postgameDispute: async (access: string, disputeId: string) => parseAttendanceDispute(await postgameRequest(`/attendance-disputes/${postgameId(disputeId)}`,access)),
    postgameHistory: async (access: string, gameId: string, contextId: string, limit?: number) => parseAttendanceHistory(await postgameRequest(`/games/${postgameId(gameId)}/attendance/${postgameId(contextId)}/history${historyQuery(limit)}`,access)),
    postgameNote: async (access: string, gameId: string, contextId: string) => parsePersonalNote(await postgameRequest(`/games/${postgameId(gameId)}/notes/${postgameId(contextId)}`, access)),
    postgameReviews: async (access: string, direction: 'sent' | 'received', cursor?: string) => parseMeReviewsPage(await postgameRequest(`/me/reviews${reviewsQuery({ direction, limit: 20, ...(cursor ? { cursor } : {}) })}`, access)),
    postgameMutation: (access: string, packet: PostgamePacket) => postgameRequest(postgameWire(packet).path,access,packet),
    publicRoleEligibility: async (access: string, roleHandle: string) => {
      if (!/^[0-9a-f]{32}$/i.test(roleHandle)) throw new PostgameError('invalid');
      const handle = roleHandle.toLowerCase();
      return parseOwnEligibility(
        await postgameRequest(`/me/role-reviews/eligibility?roleHandle=${encodeURIComponent(handle)}`, access),
        handle,
      );
    },
    publicRoleOwn: async (access: string) => parseOwnPublicRoleReviewsPage(await postgameRequest('/me/role-reviews', access)),
    /** Actor-aware by-handle GET — signed-in sheet only; never falls back to anonymous PublicApi. */
    publicRoleByHandle: async (
      access: string,
      roleHandle: string,
      query: { gameId?: string; cursor?: string; limit?: number } = {},
      expected?: { roleHandle?: string; role?: RoleKind },
    ): Promise<ActorAwareRoleReputationSummary> => {
      const path = actorAwareRoleReputationPath(roleHandle, query);
      return parseActorAwareRoleReputationSummary(await postgameRequest(path, access), expected);
    },
    publicRoleConsentPreview: async (access: string, body:
      | { role: 'organization' | 'training'; subjectRoleHandle: string; text: string; topics: string[] }
      | { targetKind: 'reply'; reviewHandle: string; text: string }
    ): Promise<ConsentPreview> => {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/role-reviews/consent-preview`, {
          method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
          headers: {
            Accept: 'application/json', Authorization: `Bearer ${access}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = '';
          try {
            const row = await response.json();
            if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code = row.code;
          } catch { /* No private response text retained. */ }
          throw new PostgameError(
            response.status >= 500 || code === 'COMMAND_IN_PROGRESS' ? 'network'
              : [403, 404].includes(response.status) ? 'private'
                : [400, 409, 422, 429].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseConsentPreview(await response.json());
      } catch (error) {
        if (error instanceof NativeAuthError || error instanceof PostgameError) throw error;
        throw new PostgameError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally { clearTimeout(timer); }
    },
    venueExperienceEligibility: async (access: string, venueId: string): Promise<OwnVenueEligibility> => {
      if (!isVenueId(venueId)) throw new PostgameError('invalid');
      return parseOwnVenueEligibility(
        await postgameRequest(`/me/venue-reviews/eligibility?venueId=${encodeURIComponent(venueId)}`, access),
      );
    },
    venueExperienceOwnList: async (access: string): Promise<OwnVenueReviewsPage> => (
      parseOwnVenueReviewsPage(await postgameRequest('/me/venue-reviews', access))
    ),
    venueExperienceOwnDetail: async (access: string, id: string): Promise<SelectedOwnVenueReview> => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new PostgameError('invalid');
      }
      const requested = id.toLowerCase();
      const selected = parseSelectedOwnVenueReview(
        await postgameRequest(`/me/venue-reviews/${requested}`, access),
      );
      // Bind response id to the requested own row — a valid different row fails closed.
      if (selected.id !== requested) throw new PostgameError('invalid');
      return selected;
    },
    venueExperienceConsentPreview: async (
      access: string,
      body: { venueId: string; text: string; topics: VenueReviewTopic[] },
    ): Promise<VenueConsentPreview> => {
      if (!isVenueId(body.venueId)) throw new PostgameError('invalid');
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/venue-reviews/consent-preview`, {
          method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
          headers: {
            Accept: 'application/json', Authorization: `Bearer ${access}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = '';
          try {
            const row = await response.json();
            if (typeof row?.code === 'string' && /^[A-Z_]{1,80}$/.test(row.code)) code = row.code;
          } catch { /* No private response text retained. */ }
          throw new PostgameError(
            response.status >= 500 || code === 'COMMAND_IN_PROGRESS' ? 'network'
              : [403, 404].includes(response.status) ? 'private'
                : [400, 409, 422, 429].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseVenueConsentPreview(await response.json());
      } catch (error) {
        if (error instanceof NativeAuthError || error instanceof PostgameError) throw error;
        throw new PostgameError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally { clearTimeout(timer); }
    },
    playInterestStates: (access: string, ids: readonly string[]) => interestRequest(statesPath([...ids]), access),
    playInterestMutation: async (access: string, packet: PlayInterestPacket) => {
      const wire = interestWire(packet);
      return parsePlayInterestReceipt(await interestRequest(wire.path,access,packet),packet.kind);
    },
    socialCapabilities: async (access: string) =>
      parseSocialCapabilities(await friendshipRequest('/me/social-capabilities', access)),
    listFriendships: async (access: string, tab: FriendsTab, cursor: string | null) =>
      parseFriendshipList(await friendshipRequest(friendshipsListPath(tab, cursor), access)),
    friendshipStates: async (access: string, peerId: string) =>
      parseFriendshipStates(await friendshipRequest(friendshipStatesPath(peerId), access), peerId),
    friendshipMutation: async (access: string, packet: FriendshipPacket) => {
      const wire = friendshipWire(packet);
      return parseFriendshipReceipt(await friendshipRequest(wire.path, access, packet), packet.action);
    },
    listGameRecommendations: async (access: string, view: 'sent' | 'received', cursor: string | null) =>
      parseGameRecommendationList(await recommendationRequest(listGameRecommendationsPath(view, cursor), access)),
    sendGameRecommendation: async (access: string, packet: GameRecommendationPacket) => {
      const wire = recommendationWire(packet);
      if (wire.path !== sendGameRecommendationPath(packet.gameId)) throw new GameRecommendationError('invalid');
      return parseGameRecommendationReceipt(await recommendationRequest(wire.path, access, packet));
    },
    decideGameRecommendation: async (access: string, packet: GameRecommendationDecisionPacket) => {
      const wire = recommendationDecisionWire(packet);
      return parseGameRecommendationDecisionReceipt(
        await recommendationRequest(wire.path, access, packet),
        packet.action,
      );
    },
    radarRead: async (access: string, operation: RadarRead, previewKey: string) => {
      if (operation.kind === 'config') return radarRequest('/radar/config', 'GET', access);
      if (operation.kind === 'status') return radarRequest('/me/radar/activations/current', 'GET', access);
      if (operation.kind !== 'preview' && operation.kind !== 'map' && operation.kind !== 'query') throw new RadarError('invalid');
      if (operation.kind === 'preview') return radarRequest('/radar/results/preview', 'POST', access, { resultRef: resultProof(operation.resultRef) }, previewKey);
      const input = operation.body;
      if (input.contractVersion !== RADAR_WIRE) throw new RadarError('invalid');
      if (operation.kind === 'map') return radarRequest('/players/query/map', 'POST', access, { contractVersion: RADAR_WIRE, queryRef: operation.body.queryRef, limit: 100,
        ...(operation.body.mapCursor ? { mapCursor: operation.body.mapCursor } : {}) });
      const b = operation.body;
      const body = 'queryRef' in b ? { contractVersion: RADAR_WIRE, queryRef: b.queryRef, cursor: b.cursor, limit: 50 }
        : { contractVersion: RADAR_WIRE, filters: { cityId: b.filters.cityId, name: b.filters.name, areaKey: b.filters.areaKey, looking: b.filters.looking, trainer: b.filters.trainer },
          origin: b.origin.kind === 'current_activation' ? { kind: b.origin.kind, activationId: b.origin.activationId } : b.origin.kind === 'none' ? { kind: 'none' } : (() => { throw new RadarError('invalid'); })(), limit: 50 };
      return radarRequest('/players/query', 'POST', access, body);
    },
    radarCommand: async (access: string, packet: RadarCommand) => {
      const current = '/me/radar/activations/current';
      if (packet.kind === 'stop') return radarRequest(current, 'DELETE', access, undefined, packet.key, packet.activationId);
      const b = packet.body;
      if (b.contractVersion !== RADAR_WIRE) throw new RadarError('invalid');
      const common = { contractVersion: RADAR_WIRE, consentPolicyVersion: b.consentPolicyVersion };
      const fix = (location: {latitude:number;longitude:number;accuracyMeters:number;capturedAt:string}) => ({ latitude: location.latitude, longitude: location.longitude, accuracyMeters: location.accuracyMeters, capturedAt: location.capturedAt });
      let body: unknown;
      if (packet.kind === 'start' || packet.kind === 'takeover') {
        const start = packet.body;
        body = { ...common, consent: { disclosureId: start.consent.disclosureId, disclosureHash: start.consent.disclosureHash, accepted: start.consent.accepted }, location: fix(start.location),
          ...(start.ttlMinutes !== undefined ? { ttlMinutes: start.ttlMinutes } : {}), ...(start.radiusBucketKm !== undefined ? { radiusBucketKm: start.radiusBucketKm } : {}),
          ...(packet.kind === 'takeover' ? { activationId: packet.body.activationId, expectedVersion: packet.body.expectedVersion, confirm: packet.body.confirm } : {}) };
      } else if (packet.kind === 'heartbeat') body = { ...common, activationId: packet.body.activationId };
      else body = { ...common, activationId: packet.body.activationId, expectedVersion: packet.body.expectedVersion,
        ...(packet.body.location ? { location: fix(packet.body.location) } : {}), ...(packet.body.radiusBucketKm !== undefined ? { radiusBucketKm: packet.body.radiusBucketKm } : {}),
        ...(packet.kind === 'renew' && packet.body.extendMinutes !== undefined ? { extendMinutes: packet.body.extendMinutes } : {}) };
      return radarRequest(packet.kind === 'start' ? '/me/radar/activations' : packet.kind === 'update' ? current : `${current}/${packet.kind}`, packet.kind === 'update' ? 'PATCH' : 'POST', access, body, packet.key);
    },
    safetyMutation: async (access: string, packet: SafetyPacket) => {
      const wire = safetyWire(packet);
      return parseSafetyReceipt(packet, await request(wire.path, wire.method, wire.body, access, packet.key, false, false, false, false, true));
    },
    contactState: async (access: string, target: string) => parseContactState(await privateMessage(`/me/contact-state?targetPublicPlayerId=${encodeURIComponent(messageId(target))}`, access), target),
    createContact: async (access: string, packet: ContactPacket) => parseContactResult(await request('/conversations/requests', 'POST', {
      targetPublicPlayerId: packet.body.targetPublicPlayerId, text: packet.body.text, clientMessageId: packet.body.clientMessageId,
      ...(packet.kind === 'radar' ? (() => {
        if (!packet.context.valid() || packet.context.target !== packet.body.targetPublicPlayerId || packet.context.resultRef !== packet.body.discoveryProof || packet.actor.actorId !== packet.context.actor.actorId || packet.actor.sessionId !== packet.context.actor.sessionId) throw new MessagesError('private');
        return { discoveryProof: resultProof(packet.body.discoveryProof) };
      })() : {}),
    }, access, packet.key, false, false, true), packet.body.targetPublicPlayerId),
    ownProfile: async (access: string) => parseOwnProfile(await request('/me/social-profile', 'GET', undefined, access, undefined, false, false, false, true)),
    saveOwnProfile: async (access: string, packet: ProfileMutationPacket) => parseOwnProfile(await request('/me/social-profile', 'PATCH',
      profileWireBody(packet.body), access, packet.key, false, false, false, true)),
    /** Closed looking PUT/DELETE — explicit 60|180 TTL on PUT; empty {} on DELETE; never GPS/consent fields. */
    mutateOwnLooking: async (access: string, packet: LookingPacket) => {
      if (packet.kind === 'lookingPut') {
        return parseLookingIntent(await request('/me/looking-for-game', 'PUT',
          lookingPutWire(packet.body), access, packet.key, false, false, false, true));
      }
      return parseLookingIntent(await request('/me/looking-for-game', 'DELETE',
        lookingDeleteWire(), access, packet.key, false, false, false, true));
    },
    /** Closed visibility PUT — never routed through profileWireBody/PATCH; consent only when ON+present. */
    mutateOwnVisibility: async (access: string, packet: VisibilityPacket) => parseOwnProfile(await request(
      '/me/social-profile/visibility', 'PUT', visibilityWireBody(packet.body), access, packet.key, false, false, false, true)),
    /** Closed RAW BINARY avatar port — PUT/DELETE /me/avatar only; never JSON.stringify binary/multipart/base64. */
    mutateOwnAvatar: async (access: string, packet: AvatarPacket): Promise<AvatarReceipt> => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const replace = packet.action === 'replace';
        if (replace && (!packet.derivative || !packet.derivative.bytes.byteLength)) throw new ProfileError('invalid');
        if (!replace && packet.derivative) throw new ProfileError('invalid');
        // Owned ArrayBuffer-backed bytes for fetch BodyInit; packet wire copy stays immutable for retry.
        let body: Uint8Array<ArrayBuffer> | undefined;
        if (replace) {
          const src = packet.derivative!.bytes;
          body = new Uint8Array(src.byteLength);
          body.set(src);
        }
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/avatar`, {
          method: replace ? 'PUT' : 'DELETE',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Idempotency-Key': packet.key,
            'X-Profile-Version': String(packet.profileVersion),
            ...(replace ? { 'Content-Type': packet.derivative!.mime } : {}),
          },
          ...(body ? { body } : {}),
        });
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new ProfileError(
            response.status >= 500 ? 'network' : response.status === 401 ? 'authority'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 403, 404, 409, 413, 415, 422, 429].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        const raw = await response.json();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProfileError('invalid');
        const row = raw as Record<string, unknown>;
        if (!Number.isSafeInteger(row.version) || Number(row.version) < 0) throw new ProfileError('invalid');
        return { version: row.version as number, avatar: parseOwnAvatar(row.avatar) };
      } catch (error) {
        if (error instanceof ProfileError) throw error;
        throw new ProfileError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    /** Closed RAW BINARY cover port — PUT binary / DELETE JSON CAS command; never multipart/base64 image encoding. */
    mutateOwnCover: async (access: string, packet: CoverPacket): Promise<CoverReceipt> => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const replace = packet.action === 'replace';
        if (replace && (!packet.derivative || !packet.derivative.bytes.byteLength)) throw new ProfileError('invalid');
        if (!replace && packet.derivative) throw new ProfileError('invalid');
        let body: Uint8Array<ArrayBuffer> | string | undefined;
        if (replace) {
          const src = packet.derivative!.bytes;
          const bytes = new Uint8Array(src.byteLength);
          bytes.set(src);
          body = bytes;
        } else {
          // Cover DELETE remains a JSON CAS command (coverDeleteVersion); image uploads stay raw binary.
          body = JSON.stringify({ expectedVersion: packet.profileVersion });
        }
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/me/cover`, {
          method: replace ? 'PUT' : 'DELETE',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Idempotency-Key': packet.key,
            'X-Profile-Version': String(packet.profileVersion),
            ...(replace
              ? { 'Content-Type': packet.derivative!.mime }
              : { 'Content-Type': 'application/json' }),
          },
          ...(body !== undefined ? { body } : {}),
        });
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new ProfileError(
            response.status >= 500 ? 'network' : response.status === 401 ? 'authority'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 403, 404, 409, 413, 415, 422, 429].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseCoverReceipt(await response.json());
      } catch (error) {
        if (error instanceof ProfileError) throw error;
        throw new ProfileError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    ownCover: async (access: string): Promise<CoverReceipt> =>
      parseCoverReceipt(await request('/me/cover', 'GET', undefined, access, undefined, false, false, false, true)),

    /** Closed GET managed game cover — NativeBearer via requirePrincipal; hasCover is own-slot presence. */
    gameCover: async (access: string, gameId: string) =>
      parseGameCoverReceipt(await request(`/games/${encodeURIComponent(gameId)}/cover`, 'GET', undefined, access, undefined, false, false, false, true)),
    /** Closed RAW BINARY game-cover port — PUT binary / DELETE JSON CAS; X-Game-Version; never multipart. */
    mutateGameCover: async (access: string, packet: GameCoverPacket) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const replace = packet.action === 'replace';
        // Enforce 0 < bytes ≤ 512KiB and accepted MIME before any mutation fetch (profile 5MiB unchanged).
        if (replace) admitGameCoverUpload(packet.derivative);
        else if (packet.derivative) throw new ProfileError('invalid');
        let body: Uint8Array<ArrayBuffer> | string | undefined;
        if (replace) {
          const src = packet.derivative!.bytes;
          const bytes = new Uint8Array(src.byteLength);
          bytes.set(src);
          body = bytes;
        } else {
          body = JSON.stringify({ expectedVersion: packet.gameVersion });
        }
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/games/${encodeURIComponent(packet.gameId)}/cover`, {
          method: replace ? 'PUT' : 'DELETE',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Idempotency-Key': packet.key,
            'X-Game-Version': String(packet.gameVersion),
            ...(replace
              ? { 'Content-Type': packet.derivative!.mime }
              : { 'Content-Type': 'application/json' }),
          },
          ...(body !== undefined ? { body } : {}),
        });
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new ProfileError(
            response.status >= 500 ? 'network' : response.status === 401 ? 'authority'
              : code !== 'COMMAND_IN_PROGRESS' && [400, 403, 404, 409, 413, 415, 422, 429].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseGameCoverReceipt(await response.json());
      } catch (error) {
        if (error instanceof ProfileError) throw error;
        throw new ProfileError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },

    creatorProfile: async (access: string) => parseCreatorProfile(await request('/me/social-profile', 'GET', undefined, access, undefined, true)),
    gamePreferences: async (access: string) => parsePreferences(await request('/me/game-preferences', 'GET', undefined, access, undefined, true)),
    /** Closed PATCH own game-contact preference — Idempotency-Key + expectedVersion CAS; cookie CSRF stays on requirePrincipalMutation. */
    mutateGamePreferences: async (access: string, packet: GameContactPacket) =>
      parsePreferences(await request('/me/game-preferences', 'PATCH', gameContactPreferenceWire(packet.body), access, packet.key, true)),
    /** Closed GET organizer-declared court booking — NativeBearer via requirePrincipal; private 404 when ineligible. */
    gameCourtBooking: async (access: string, gameId: string) =>
      parseGameCourtBooking(await request(`/games/${encodeURIComponent(gameId)}/court-booking`, 'GET', undefined, access, undefined, true), gameId),
    /** Closed PUT court booking — Idempotency-Key + court-record expectedVersion CAS; cookie Origin/CSRF on requirePrincipalMutation. */
    mutateGameCourtBooking: async (access: string, packet: CourtBookingPacket) =>
      parseGameCourtBooking(
        await request(
          `/games/${encodeURIComponent(packet.gameId)}/court-booking`,
          'PUT',
          courtBookingWire(packet.body),
          access,
          packet.key,
          true,
        ),
        packet.gameId,
      ),
    ownTrainer: async (access: string) => parseOwnTrainer(await request('/me/trainer-profile', 'GET', undefined, access, undefined, true)),
    /** Full own TrainerProfile DTO for editor CAS — genuine 404 → null; other failures stay errors. */
    ownTrainerProfile: async (access: string) => {
      try {
        return parseTrainerProfile(await request('/me/trainer-profile', 'GET', undefined, access, undefined, false, false, false, true));
      } catch (error) {
        if (error instanceof ProfileError && error.status === 404) return null;
        throw error;
      }
    },
    mutateOwnTrainer: async (access: string, packet: TrainerPacket) => {
      if (packet.kind === 'upsert') {
        return parseTrainerProfile(await request('/me/trainer-profile', 'PUT',
          trainerUpsertWire(packet.body), access, packet.key, false, false, false, true));
      }
      return parseTrainerProfile(await request('/me/trainer-profile/deactivate', 'POST',
        trainerDeactivateWire(packet.body.expectedVersion), access, packet.key, false, false, false, true));
    },
    gameParticipants: async (access: string, id: string, cursor?: string) => parseCursorPage(await request(`/games/${encodeURIComponent(id)}/participations?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', undefined, access, undefined, true), parseParticipation),
    managementMutation: async (access: string, packet: ManagementPacket) => {
      const path = packet.kind === 'create' ? '/games' : packet.kind === 'publish' ? `/games/${encodeURIComponent(packet.gameId)}/publish`
        : `/participations/${encodeURIComponent(packet.participationId)}/${packet.kind}`;
      const value = await request(path, 'POST', packet.body, access, packet.key, true);
      return packet.kind === 'create' || packet.kind === 'publish' ? parseAuthenticatedGame(value) : parseParticipation(value);
    },
    inbox: async (access: string, filter: InboxFilter, cursor?: string) => parseInbox(await privateMessage(`/me/inbox?limit=50&filter=${filter}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, access)),
    inboxCounts: async (access: string) => parseCounts(await privateMessage('/me/inbox/counts', access)),
    messageIdentity: async (access: string) => parseOwnMessageIdentity(await privateMessage('/me/social-profile', access)),
    conversation: async (access: string, id: string) => parseConversation(await privateMessage(resourcePath({ kind: 'direct', id }), access)),
    gameChat: async (access: string, id: string) => parseChat(await privateMessage(resourcePath({ kind: 'game', id }), access)),
    chatMembers: async (access: string, id: string) => parseMembers(await privateMessage(`/games/${messageId(id)}/chat/members`, access)),
    invitation: async (access: string, id: string) => parseInvitation(await privateMessage(resourcePath({ kind: 'invitation', id }), access)),
    myInvitations: async (access: string, cursor?: string) => parseInvitationPage(await privateMessage(`/me/invitations?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, access)),
    /** Closed POST create invitation — NativeBearer opt-in via requirePrincipalMutation; cookie Origin/CSRF preserved. */
    createInvitation: async (access: string, packet: InvitationCreatePacket) =>
      parseInvitation(await request(
        `/games/${encodeURIComponent(packet.gameId)}/invitations`,
        'POST',
        invitationCreateWire(packet.body),
        access,
        packet.key,
        true,
      )),
    /**
     * Closed POST /venues create — NativeBearer via requirePrincipalMutation; cookie Origin/CSRF retained.
     * 200 reuse / 201 created; 409 VENUE_POSSIBLE_DUPLICATE surfaces candidates (no confirm-distinct).
     */
    createVenue: async (access: string, packet: NewVenuePacket) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetcher(`${NATIVE_ORIGIN}/v1/venues`, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${access}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': packet.key,
          },
          body: JSON.stringify(newVenueWire(packet.body)),
        });
        if (response.status === 401) throw new NativeAuthError('authority');
        if (response.status === 403) throw new NewVenueError('authority', 403);
        if (response.status === 409) {
          let body: unknown = null;
          try { body = await response.json(); } catch { throw new NewVenueError('invalid', 409, 'VENUE_POSSIBLE_DUPLICATE'); }
          const candidates = parseDuplicateCandidates(body, packet.body.cityId);
          throw new NewVenueError('duplicate', 409, 'VENUE_POSSIBLE_DUPLICATE', candidates);
        }
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new NewVenueError(
            code !== 'COMMAND_IN_PROGRESS' && [400, 422, 429, 503].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        if (response.status !== 200 && response.status !== 201) throw new NewVenueError('invalid', response.status);
        return parseCreatedVenue(await response.json(), packet.body.cityId, response.status);
      } catch (error) {
        if (error instanceof NewVenueError || error instanceof NativeAuthError) throw error;
        throw new NewVenueError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    /**
     * Closed POST venue photo-candidate — NativeBearer via requirePrincipalMutation; cookie Origin/CSRF retained.
     * Binary body + gallery evidence headers; never multipart. Ownership is server-side only.
     */
    uploadVenuePhotoCandidate: async (access: string, packet: VenuePhotoCandidatePacket) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 45_000);
      try {
        const derivative = admitCandidateUpload(packet.derivative);
        const bytes = new Uint8Array(derivative.bytes.byteLength);
        bytes.set(derivative.bytes);
        const response = await fetcher(
          `${NATIVE_ORIGIN}/v1/venues/${encodeURIComponent(packet.venueId)}/photo-candidates`,
          {
            method: 'POST',
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${access}`,
              'Content-Type': derivative.mime,
              'Idempotency-Key': packet.key,
              ...candidateEvidenceHeaders(packet.evidence),
            },
            body: bytes,
          },
        );
        if (response.status === 401) throw new NativeAuthError('authority');
        if (response.status === 403) throw new VenuePhotoCandidateError('authority', 403);
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new VenuePhotoCandidateError(
            code !== 'COMMAND_IN_PROGRESS' && [400, 404, 413, 415, 422, 429, 503].includes(response.status)
              ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseVenuePhotoCandidate(await response.json(), packet.venueId);
      } catch (error) {
        if (error instanceof VenuePhotoCandidateError || error instanceof NativeAuthError) throw error;
        throw new VenuePhotoCandidateError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    /** Closed GET owned candidate status — NativeBearer via requirePrincipal. */
    venuePhotoCandidateStatus: async (access: string, id: string, venueId: string) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetcher(
          `${NATIVE_ORIGIN}/v1/me/venue-photo-candidates/${encodeURIComponent(id)}`,
          {
            method: 'GET',
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            cache: 'no-store',
            headers: { Accept: 'application/json', Authorization: `Bearer ${access}` },
          },
        );
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new VenuePhotoCandidateError(
            [400, 403, 404].includes(response.status) ? 'business' : 'network',
            response.status,
            code,
          );
        }
        return parseVenuePhotoCandidate(await response.json(), venueId, id);
      } catch (error) {
        if (error instanceof VenuePhotoCandidateError || error instanceof NativeAuthError) throw error;
        throw new VenuePhotoCandidateError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    /** Closed private PNG preview — never attaches bearer to foreign image hosts. */
    venuePhotoCandidateContent: async (access: string, id: string) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await fetcher(
          `${NATIVE_ORIGIN}/v1/me/venue-photo-candidates/${encodeURIComponent(id)}/content`,
          {
            method: 'GET',
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            cache: 'no-store',
            headers: {
              Accept: 'image/png',
              Authorization: `Bearer ${access}`,
            },
          },
        );
        if (response.status === 401) throw new NativeAuthError('authority');
        if (!response.ok) {
          throw new VenuePhotoCandidateError(
            response.status === 404 || response.status === 403 ? 'business' : 'network',
            response.status,
          );
        }
        const mime = response.headers.get('Content-Type')?.split(';')[0];
        if (mime !== 'image/png') throw new VenuePhotoCandidateError('invalid');
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (!buffer.byteLength || buffer.byteLength > 5 * 1024 * 1024) {
          throw new VenuePhotoCandidateError('invalid');
        }
        return buffer;
      } catch (error) {
        if (error instanceof VenuePhotoCandidateError || error instanceof NativeAuthError) throw error;
        throw new VenuePhotoCandidateError('network');
      } finally {
        clearTimeout(timeout);
      }
    },
    /** Closed DELETE pending candidate — NativeBearer via requirePrincipalMutation; exact key + expectedVersion 1. */
    withdrawVenuePhotoCandidate: async (access: string, id: string, key: string) => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await fetcher(
          `${NATIVE_ORIGIN}/v1/me/venue-photo-candidates/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${access}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': key,
              'X-Photo-Version': '1',
            },
            body: JSON.stringify({ expectedVersion: 1 }),
          },
        );
        if (response.status === 401) throw new NativeAuthError('authority');
        if (response.status === 403) throw new VenuePhotoCandidateError('authority', 403);
        if (!response.ok) {
          let code = 'UNKNOWN';
          try {
            const problem = await response.json();
            if (typeof problem?.code === 'string' && /^[A-Z_]{1,80}$/.test(problem.code)) code = problem.code;
          } catch { /* No raw text retained. */ }
          throw new VenuePhotoCandidateError(
            code !== 'COMMAND_IN_PROGRESS' && [400, 404, 409, 422].includes(response.status)
              ? 'business' : 'network',
            response.status,
            code,
          );
        }
        const body = await response.json() as { venueId?: string };
        if (typeof body?.venueId !== 'string') throw new VenuePhotoCandidateError('invalid');
        return parseVenuePhotoCandidate(body, body.venueId, id);
      } catch (error) {
        if (error instanceof VenuePhotoCandidateError || error instanceof NativeAuthError) throw error;
        throw new VenuePhotoCandidateError(error instanceof SyntaxError ? 'invalid' : 'network');
      } finally {
        clearTimeout(timeout);
      }
    },
    messageHistory: async (access: string, r: MessageResource, before?: string, after?: string) => {
      if (r.kind === 'invitation') throw new MessagesError('invalid');
      return parseMessagePage(await privateMessage(`${resourcePath(r)}/messages?limit=50${before ? `&beforeSeq=${encodeURIComponent(before)}` : ''}${after ? `&afterSeq=${encodeURIComponent(after)}` : ''}`, access), parseMessage);
    },
    messageMutation: async (access: string, r: MessageResource, action: MessageAction, body: MessageBody, key: string) => parseMessageMutation(r,action,await privateMessage(mutationPath(r, action), access, body, key)),
    players: async (access: string, filters: PlayerFilters, cursor?: string) => parsePlayerPage(await request(`/players?${playerQuery(filters, cursor)}`, 'GET', undefined, access, undefined, false, true)),
    player: async (access: string, id: string) => parsePlayer(await request(`/players/${encodeURIComponent(id)}`, 'GET', undefined, access, undefined, false, true)),
    gameDetail: async (access: string, gameId: string) => parseAuthenticatedGame(await request(`/games/${encodeURIComponent(gameId)}`, 'GET', undefined, access, undefined, true)),
    /**
     * Closed GET existing /games/:id for private venue contacts only — same bearer helper as gameDetail,
     * but returns the isolated private projection parser (never the stripped shared Game DTO).
     */
    privateGameVenueContacts: async (access: string, gameId: string, venueId: string) =>
      parsePrivateGameVenueContacts(
        await request(`/games/${encodeURIComponent(gameId)}`, 'GET', undefined, access, undefined, true),
        gameId,
        venueId,
      ),
    ownParticipations: async (access: string, cursor?: string) => parseCursorPage(await request(`/me/participations?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', undefined, access, undefined, true), parseParticipation),
    managedGames: async (access: string, cursor?: string) => parseCursorPage(await request(`/me/games?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', undefined, access, undefined, true), parseManagedGame),
    requestParticipation: async (access: string, gameId: string, body: Readonly<{ expectedGameVersion: number }>, key: string) =>
      parseParticipation(await request(`/games/${encodeURIComponent(gameId)}/participations`, 'POST', body, access, key, true)),
    withdrawParticipation: async (access: string, id: string, body: Readonly<{ expectedVersion: number }>, key: string) =>
      parseParticipation(await request(`/participations/${encodeURIComponent(id)}/withdraw`, 'POST', body, access, key, true)),
    notificationPreferences: async (access: string) => parseNotificationPreferences(await request('/me/push', 'GET', undefined, access, undefined, false, false, false, true)),
    saveNotificationPreferences: async (access: string, packet: NotificationPacket) => parseNotificationReceipt(await request('/me/push/preference', 'PUT', notificationWire(packet.body), access, packet.key, false, false, false, true)),
    methods: async () => parseMethods(await request('/auth/methods', 'GET')),
    transaction: (body: NativeTransactionRequest) => request('/auth/native/transactions', 'POST', body),
    exchange: (body: NativeExchangeRequest) => request('/auth/native/exchange', 'POST', body),
    refresh: (refreshToken: string) => request('/auth/native/refresh', 'POST', { clientId: NATIVE_CLIENT_ID, refreshToken }),
    logout: (refreshToken?: string, access?: string) => request('/auth/native/logout', 'POST', { clientId: NATIVE_CLIENT_ID, ...(refreshToken ? { refreshToken } : {}) }, access),
    me: (access: string) => request('/me', 'GET', undefined, access),
    sessions: (access: string) => request('/me/sessions', 'GET', undefined, access),
    ownAuthMethods: (access: string) => request('/me/auth-methods', 'GET', undefined, access),
    emailUnlink:(access:string,body:{expectedMethodId:string},key:string)=>request('/me/auth-methods/email','DELETE',body,access,key,false,false,false,false,false,undefined,true,true),
    emailChangeIssue:(access:string,phase:NativeEmailChangePhase,body:NativeEmailChangeIssueRequest,key:string)=>emailLinkRequest(emailChangePath(phase),access,body,key),
    emailChangeStatus:(access:string,phase:NativeEmailChangePhase,id:string)=>emailLinkRequest(emailChangePath(phase,id),access),
    emailChangeResend:(access:string,phase:NativeEmailChangePhase,id:string,body:{expectedGeneration:number},key:string)=>emailLinkRequest(emailChangePath(phase,id,'/resend'),access,body,key),
    emailChangeVerify:(access:string,phase:NativeEmailChangePhase,id:string,body:{expectedGeneration:number;code:string},key:string)=>emailLinkRequest(emailChangePath(phase,id,'/verify'),access,body,key),
    emailLinkIssue: (access:string,body:{email:string},key:string) => emailLinkRequest('/me/auth-methods/email/link/challenges',access,body,key),
    emailLinkStatus: (access:string,id:string) => emailLinkRequest(emailLinkPath(id),access),
    emailLinkResend: (access:string,id:string,body:{expectedGeneration:number},key:string) => emailLinkRequest(emailLinkPath(id,'/resend'),access,body,key),
    emailLinkVerify: (access:string,id:string,body:{expectedGeneration:number;code:string},key:string) => emailLinkRequest(emailLinkPath(id,'/verify'),access,body,key),
    attachTransaction: (access:string,body:NativeAttachTransactionRequest) => reauthRequest('/auth/native/attach/transactions',access,body),
    attachExchange: (access:string,body:NativeAttachExchangeRequest) => reauthRequest('/auth/native/attach/exchange',access,body),
    attachAuthMethod: (access:string,body:NativeAttachRequest,key:string) => reauthRequest('/auth/native/attach/commit',access,body,key),
    cancelAttach: (access:string,transactionId:string) => reauthRequest('/auth/native/attach/cancel',access,{transactionId}),
    reauthTransaction: (access:string,body:NativeReauthTransactionRequest) => reauthRequest('/auth/native/reauth/transactions',access,body),
    reauthExchange: (access:string,body:NativeReauthExchangeRequest) => reauthRequest('/auth/native/reauth/exchange',access,body),
    detachAuthMethod: (access:string,body:NativeDetachRequest,key:string) => reauthRequest('/auth/native/reauth/detach',access,body,key),
    cancelReauth: (access:string,transactionId:string) => reauthRequest('/auth/native/reauth/cancel',access,{transactionId}),
    revoke: (access: string, id: string, key: string) => request(`/me/sessions/${encodeURIComponent(id)}`, 'DELETE', undefined, access, key),
    revokeOthers: (access: string, key: string) => request('/me/sessions/revoke-others', 'POST', {}, access, key),
  };
}
export type NativeApi = ReturnType<typeof createNativeApi>;
