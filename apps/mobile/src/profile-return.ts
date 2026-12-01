import { messageId } from './messages.ts';

const PLAYERS_FALLBACK = '/players';
const DIRECT_RETURN = /^\/messages\/direct\/([A-Za-z0-9_-]{1,128})$/;

/**
 * Accept only the canonical native direct-conversation route as a public-profile return target.
 * No query, hash, encoding tricks, game/invitation routes, or external URLs.
 */
export function safeProfileReturnPath(raw: string | null | undefined, fallback = PLAYERS_FALLBACK): string {
  if (!raw || typeof raw !== 'string' || raw.length > 512 || raw.includes('#') || raw.includes('\\') || raw.includes('?')) {
    return fallback;
  }
  const match = raw.match(DIRECT_RETURN);
  if (!match || match[0] !== raw) return fallback;
  try {
    const id = messageId(match[1]);
    return `/messages/direct/${id}`;
  } catch {
    return fallback;
  }
}

/** Build a native public-profile destination that carries a strict DM return target. */
export function profileFromConversationPath(
  playerId: string,
  conversationId: string,
): Readonly<{ pathname: '/players/[publicPlayerId]'; params: Readonly<{ publicPlayerId: string; returnTo: string }> }> | null {
  let peer: string;
  let conversation: string;
  try {
    peer = messageId(playerId);
    conversation = messageId(conversationId);
  } catch {
    return null;
  }
  if (peer === 'browse') return null;
  const returnTo = safeProfileReturnPath(`/messages/direct/${conversation}`);
  if (returnTo === PLAYERS_FALLBACK) return null;
  return Object.freeze({
    pathname: '/players/[publicPlayerId]' as const,
    params: Object.freeze({ publicPlayerId: peer, returnTo }),
  });
}

/** Expo may deliver search params as string | string[]. */
export function profileReturnParam(raw: string | string[] | undefined): string | undefined {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return undefined;
}

export function profileReturnBackTitle(returnPath: string): string {
  return safeProfileReturnPath(returnPath) === PLAYERS_FALLBACK ? '← Все игроки' : '← К переписке';
}
