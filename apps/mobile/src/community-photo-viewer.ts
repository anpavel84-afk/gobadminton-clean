import { parseComment, type Comment, type CommunityPhoto, type CommunityPhotoPage } from './venue-community.ts';
import type { Actor } from './participation.ts';

export type ViewerScope = Readonly<{ venueId: string; canonicalVenueId: string; actor: Actor | null }>;
export type PhotoViewerState = Readonly<{ photo: CommunityPhoto | null; scopeKey: string | null; phase: 'closed' | 'loading' | 'ready' | 'unavailable'; comment: Comment | null; sourceOpen: boolean }>;
export function viewerScopeKey(scope: ViewerScope): string {
  return JSON.stringify([scope.venueId,scope.canonicalVenueId,scope.actor?.actorId ?? null,scope.actor?.sessionId ?? null,scope.actor?.generation ?? null]);
}
/** Gallery membership has already been proved by the accepted canonical page; entityId may be an older merged alias. */
export function currentPhotoSource(raw: unknown, photo: CommunityPhoto): Comment | null {
  try {
    const row = parseComment(raw);
    if (row.id !== photo.source.commentId || row.parentCommentId !== photo.source.parentCommentId || row.version !== photo.source.resourceVersion || row.deleted) return null;
    if (!row.photos.some(p => p.id === photo.id && p.url === photo.url && p.width === photo.width && p.height === photo.height)) return null;
    return row;
  } catch { return null; }
}
export function acceptsPhotoPage(page: CommunityPhotoPage, existing: readonly CommunityPhoto[], canonical: string | null, cursor: string | undefined, used: ReadonlySet<string>): boolean {
  return !(canonical !== null && page.venueId !== canonical) &&
    !(page.nextCursor !== null && (page.nextCursor === cursor || used.has(page.nextCursor))) &&
    !page.items.some(item => existing.some(previous => previous.id === item.id));
}
export function readPhotoDetail(photo: CommunityPhoto, scope: ViewerScope, signal: AbortSignal, ports: {
  guest: (id: string, signal: AbortSignal) => Promise<unknown>;
  signed: (id: string, actor: Actor) => Promise<unknown>;
}): Promise<unknown> {
  return scope.actor ? ports.signed(photo.source.commentId,scope.actor) : ports.guest(photo.source.commentId,signal);
}
/** Selection epoch fences even transports which complete after cancellation. */
export class CommunityPhotoViewer {
  private epoch = 0;
  private controller: AbortController | null = null;
  private state: PhotoViewerState = {photo:null,scopeKey:null,phase:'closed',comment:null,sourceOpen:false};
  private listeners = new Set<() => void>();
  private readonly read: (photo: CommunityPhoto, scope: ViewerScope, signal: AbortSignal) => Promise<unknown>;
  constructor(read: (photo: CommunityPhoto, scope: ViewerScope, signal: AbortSignal) => Promise<unknown>) { this.read=read; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = () => this.state;
  private show(state: PhotoViewerState) { this.state = state; this.listeners.forEach(listener => listener()); }
  close = () => { this.epoch++; this.controller?.abort(); this.controller = null; this.show({photo:null,scopeKey:null,phase:'closed',comment:null,sourceOpen:false}); };
  open = (photo: CommunityPhoto, scope: ViewerScope) => this.readExact(photo,scope,false);
  source = (scope: ViewerScope) => {
    const {photo,scopeKey,phase} = this.state;
    if (!photo || phase !== 'ready' || scopeKey !== viewerScopeKey(scope)) return;
    return this.readExact(photo,scope,true);
  };
  private async readExact(photo: CommunityPhoto, scope: ViewerScope, sourceOpen: boolean) {
    const request = ++this.epoch; this.controller?.abort(); const controller = new AbortController(); this.controller=controller;
    const frozenPhoto = { ...photo, source: {...photo.source} };
    const frozenScope = {...scope,actor:scope.actor ? {...scope.actor} : null};
    const scopeKey = viewerScopeKey(frozenScope);
    this.show({photo:frozenPhoto,scopeKey,phase:'loading',comment:null,sourceOpen:false});
    try {
      const raw = await this.read(frozenPhoto,frozenScope,controller.signal);
      if (request !== this.epoch || controller.signal.aborted) return;
      const comment = currentPhotoSource(raw,frozenPhoto);
      this.show({photo:frozenPhoto,scopeKey,phase:comment ? 'ready' : 'unavailable',comment,sourceOpen:!!comment && sourceOpen});
    } catch {
      if (request !== this.epoch || controller.signal.aborted) return;
      this.show({photo:frozenPhoto,scopeKey,phase:'unavailable',comment:null,sourceOpen:false});
    }
  }
}
