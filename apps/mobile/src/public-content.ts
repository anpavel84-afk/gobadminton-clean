import {
  ABOUT_PAGE,
  documents,
  HELP_PAGE,
  isLegalDocumentSlug,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_SLUGS,
  LEGAL_PAGE,
  PUBLIC_CONTENT_UPDATE_LIMITS,
  type LegalDocumentSlug,
} from '@gobadminton/contracts/public-content';
import { NATIVE_ORIGIN } from './native-auth-protocol.ts';

export {
  ABOUT_PAGE,
  documents,
  HELP_PAGE,
  isLegalDocumentSlug,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_SLUGS,
  LEGAL_PAGE,
  PUBLIC_CONTENT_UPDATE_LIMITS,
};
export type { LegalDocumentSlug };

/** Resolve a route/param slug to a known legal document, or null for unknown. */
export function resolveLegalDocumentSlug(value: string | string[] | undefined): LegalDocumentSlug | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !isLegalDocumentSlug(raw)) return null;
  return raw;
}

/** Ordinary-browser DEV URL for the same public path (not PROD; does not replace native screens). */
export function publicDevContentUrl(path: '/help' | '/about' | '/legal' | `/legal/${LegalDocumentSlug}`): string {
  return `${NATIVE_ORIGIN}${path}`;
}

export type PublicContentBackTarget = '/profile' | '/help' | '/legal' | '/games';

export function publicContentBack(
  canGoBack: boolean,
  back: () => void,
  fallback: PublicContentBackTarget,
  replace: (path: PublicContentBackTarget) => void,
): void {
  if (canGoBack) back();
  else replace(fallback);
}
