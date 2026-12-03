import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentRef } from 'react';
import { Image, Pressable, View } from 'react-native';
import { API_ORIGIN, PublicApiError, publicApi } from '../public-api.ts';
import { nativeAuth } from '../auth-runtime.ts';
import { CommunityPhotoViewer, acceptsPhotoPage, readPhotoDetail, viewerScopeKey, type ViewerScope } from '../community-photo-viewer.ts';
import type { CommunityPhoto } from '../venue-community.ts';
import { useVenueCommunity } from '../venue-community-runtime.tsx';
import { colors } from '../theme.ts';
import { DiscoverySheet, Label, OutlineButton, styles } from './ui.tsx';

type Phase = 'loading' | 'ready' | 'error' | 'restart';
class PageContinuityError extends Error {}
function sameLiveActor(scope: ViewerScope): boolean {
  const auth = nativeAuth.getSnapshot();
  if (!scope.actor) return auth.status === 'guest';
  const actor = nativeAuth.participation.getSnapshot().actor;
  return auth.status === 'authenticated' && auth.me?.id === scope.actor.actorId && auth.me.session.id === scope.actor.sessionId && !!actor && actor.actorId === scope.actor.actorId && actor.sessionId === scope.actor.sessionId && actor.generation === scope.actor.generation;
}
/** Public page membership and actor-bound detail are separate authorities. */
export function VenueCommunityPhotosSection({ venueId }: { venueId: string }) {
  const {state:community} = useVenueCommunity();
  const auth = useSyncExternalStore(nativeAuth.subscribe,nativeAuth.getSnapshot,nativeAuth.getSnapshot);
  const currentActor = nativeAuth.participation.getSnapshot().actor;
  const actor = auth.status === 'authenticated' && community.actor && currentActor && auth.me &&
    community.actor.actorId === auth.me.id && community.actor.sessionId === auth.me.session.id &&
    community.actor.actorId === currentActor.actorId && community.actor.sessionId === currentActor.sessionId &&
    community.actor.generation === currentActor.generation ? community.actor : null;
  const authorisedContext = auth.status === 'guest' || auth.status === 'authenticated' && !!actor;
  const actorKey = JSON.stringify([auth.status,actor?.actorId,actor?.sessionId,actor?.generation]);
  const [phase,setPhase] = useState<Phase>('loading');
  const [items,setItems] = useState<CommunityPhoto[]>([]);
  const [canonical,setCanonical] = useState<string | null>(null);
  const [hasMore,setHasMore] = useState(false);
  const cursorRef = useRef<string | null>(null), canonicalRef = useRef<string | null>(null);
  const itemsRef = useRef<CommunityPhoto[]>([]), usedCursors = useRef(new Set<string>());
  const epoch = useRef(0), busy = useRef(false), activePage = useRef<AbortController | null>(null);
  const origin = useRef<ComponentRef<typeof Pressable> | null>(null);
  const [viewer] = useState(() => new CommunityPhotoViewer((photo,scope,signal) => readPhotoDetail(photo,scope,signal,{signed:nativeAuth.communityDetail,guest:publicApi.communityDetail})));
  const shown = useSyncExternalStore(viewer.subscribe,viewer.snapshot,viewer.snapshot);
  const [failedUrl,setFailedUrl] = useState<string | null>(null);
  const scope: ViewerScope | null = canonical && authorisedContext ? {venueId,canonicalVenueId:canonical,actor} : null;
  const scopeKey = scope ? viewerScopeKey(scope) : null;
  const currentContext = useRef({actorKey,venueId});currentContext.current={actorKey,venueId};
  const visible = !!scopeKey && shown.scopeKey === scopeKey && shown.photo !== null;
  const load = useCallback((reset: boolean, signal?: AbortSignal, advance?: { snapshot: ReturnType<CommunityPhotoViewer['snapshot']>; scope: ViewerScope; actorKey: string }) => {
    if (busy.current) return;
    const cursor = reset ? undefined : cursorRef.current ?? undefined;
    if (!reset && (cursor === undefined || usedCursors.current.has(cursor))) return;
    const request = ++epoch.current;busy.current=true;setPhase('loading');
    const controller = new AbortController();activePage.current=controller;
    if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', () => controller.abort(), {once:true});
    const current = () => request === epoch.current && currentContext.current.actorKey === actorKey && currentContext.current.venueId === venueId && sameLiveActor({venueId,canonicalVenueId:'',actor});
    if (reset) {viewer.close();origin.current=null;itemsRef.current=[];setItems([]);canonicalRef.current=null;setCanonical(null);cursorRef.current=null;usedCursors.current.clear();setHasMore(false);}
    void publicApi.communityPhotos(venueId,cursor,controller.signal).then(page => {
      if (!current()) return;
      if (!acceptsPhotoPage(page,itemsRef.current,canonicalRef.current,cursor,usedCursors.current)) throw new PageContinuityError();
      if (cursor) usedCursors.current.add(cursor);
      canonicalRef.current=page.venueId;setCanonical(page.venueId);
      itemsRef.current=reset ? [...page.items] : [...itemsRef.current,...page.items];setItems(itemsRef.current);
      cursorRef.current=page.nextCursor;setHasMore(page.nextCursor !== null);busy.current=false;setPhase('ready');
      if (advance && page.items.length && viewer.snapshot() === advance.snapshot && currentContext.current.actorKey === advance.actorKey && currentContext.current.venueId === advance.scope.venueId && sameLiveActor(advance.scope)) {
        setFailedUrl(null);void viewer.open(page.items[0]!,advance.scope);
      }
    }).catch(error => {
      if (!current())return;busy.current=false;
      if (error instanceof PageContinuityError || error instanceof PublicApiError && error.status === 409) {
        viewer.close();origin.current=null;itemsRef.current=[];setItems([]);canonicalRef.current=null;setCanonical(null);cursorRef.current=null;usedCursors.current.clear();setHasMore(false);setFailedUrl(null);setPhase('restart');
      } else setPhase('error');
    });
  },[venueId,viewer,actorKey]);
  useEffect(() => {
    const controller = new AbortController();load(true,controller.signal);
    return () => {controller.abort();activePage.current?.abort();activePage.current=null;epoch.current++;busy.current=false;viewer.close();origin.current=null;};
  },[load,community.photoRevision]);
  useLayoutEffect(() => {viewer.close();origin.current=null;},[actorKey,venueId,viewer]);
  const close = () => {if (busy.current) {activePage.current?.abort();activePage.current=null;epoch.current++;busy.current=false;setPhase('ready');} viewer.close();setFailedUrl(null);};
  const open = (photo: CommunityPhoto, node: ComponentRef<typeof Pressable> | null) => {
    if (!scope)return;origin.current=node;setFailedUrl(null);void viewer.open(photo,scope);
  };
  const index = shown.photo ? items.findIndex(item => item.id === shown.photo?.id && item.url === shown.photo?.url) : -1;
  const move = (delta: number) => {
    if (!scope || index < 0 || viewer.snapshot() !== shown)return;
    const next = items[index+delta];
    if (next) {setFailedUrl(null);void viewer.open(next,scope);}
    else if (delta > 0 && hasMore && phase !== 'loading') load(false,undefined,{snapshot:viewer.snapshot(),scope,actorKey});
  };
  return <View style={styles.card} accessibilityLabel="Фотографии сообщества">
    <Label accessibilityRole="header" style={styles.subtitle}>Фотографии сообщества</Label>
    <Label style={{color:colors.secondary}}>Фотографии из публикаций об этой площадке</Label>
    {items.length > 0 && <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {items.map((photo,index) => <CommunityPhotoThumb key={photo.id} photo={photo} index={index} disabled={!scope} open={open} />)}
    </View>}
    {phase === 'loading' && <Label accessibilityLiveRegion="polite">Загружаем фотографии…</Label>}
    {phase === 'ready' && items.length === 0 && <Label>Пока нет фотографий сообщества.</Label>}
    {phase === 'restart' && <><Label accessibilityRole="alert">Фотографии обновились. Загрузите их заново.</Label><View style={{maxWidth:'100%',alignSelf:'flex-start'}}><OutlineButton title="Обновить фотографии" onPress={() => load(true)} /></View></>}
    {phase === 'error' && <><Label accessibilityRole="alert">Не удалось загрузить фотографии.</Label><OutlineButton title="Повторить" onPress={() => load(items.length === 0)} /></>}
    {hasMore && phase !== 'error' && <OutlineButton title="Ещё фотографии" disabled={phase === 'loading'} onPress={() => load(false)} />}
    <DiscoverySheet visible={visible} title="Фотографии сообщества" onClose={close} returnFocusRef={origin}>
      {visible && shown.photo && <>
        <Label accessibilityLiveRegion="polite">Фото {index+1}{hasMore ? '' : ` из ${items.length}`}</Label>
        {shown.phase === 'loading' && <Label accessibilityLiveRegion="polite">Загружаем…</Label>}
        {(shown.phase === 'unavailable' || failedUrl === shown.photo.url) && <><Label accessibilityRole="alert">Фото недоступно. Оно могло быть удалено или доступ изменился.</Label><View style={{maxWidth:'100%',alignSelf:'flex-start'}}><OutlineButton title="Обновить фотографии" onPress={() => load(true)} /></View></>}
        {shown.phase === 'ready' && failedUrl !== shown.photo.url && <>
          <Image source={{uri:`${API_ORIGIN}${shown.photo.url}`}} accessibilityLabel={`Фото ${index+1}`} resizeMode="contain" onError={() => setFailedUrl(shown.photo!.url)} style={{width:'100%',height:300,backgroundColor:colors.paper}} />
          <Label>{shown.comment?.author?.displayName ? `Фото: ${shown.comment.author.displayName}` : 'Источник: публикация сообщества'}</Label>
          <View style={{maxWidth:'100%',alignSelf:'flex-start'}}><OutlineButton title="К публикации" onPress={() => {if (scope) void viewer.source(scope);}} /></View>
          {shown.sourceOpen && shown.comment && <View accessibilityLabel="Исходная публикация"><Label accessibilityRole="header">{shown.comment.parentCommentId ? 'Ответ в обсуждении площадки' : 'Публикация в обсуждении площадки'}</Label><Label>{shown.comment.author?.displayName ?? 'Игрок'}</Label><Label>{shown.comment.body ?? ''}</Label></View>}
        </>}
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
          <Pressable accessibilityRole="button" accessibilityLabel="Предыдущее фото" accessibilityState={{disabled:index<=0 || shown.phase==='loading'}} disabled={index<=0 || shown.phase==='loading'} onPress={() => move(-1)} style={{minWidth:48,minHeight:48,alignItems:'center',justifyContent:'center',borderWidth:1,borderRadius:12,borderColor:colors.lineDark,opacity:index<=0 || shown.phase==='loading' ? 0.5 : 1}}><Label>‹</Label></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={phase==='error' ? 'Повторить загрузку' : 'Следующее фото'} accessibilityState={{disabled:shown.phase==='loading' || phase==='loading' || index<0 || index===items.length-1 && !hasMore}} disabled={shown.phase==='loading' || phase==='loading' || index<0 || index===items.length-1 && !hasMore} onPress={() => move(1)} style={{minWidth:48,minHeight:48,alignItems:'center',justifyContent:'center',borderWidth:1,borderRadius:12,borderColor:colors.lineDark,opacity:shown.phase==='loading' || phase==='loading' || index<0 || index===items.length-1 && !hasMore ? 0.5 : 1}}><Label>{phase==='error' ? '↻' : '›'}</Label></Pressable>
        </View>
      </>}
    </DiscoverySheet>
  </View>;
}
function CommunityPhotoThumb({photo,index,disabled,open}:{photo:CommunityPhoto;index:number;disabled:boolean;open:(photo:CommunityPhoto,node:ComponentRef<typeof Pressable>|null)=>void}) {
  const [failed,setFailed] = useState(false);const ref=useRef<ComponentRef<typeof Pressable>>(null);
  return <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={`Открыть фото ${index+1}`} disabled={disabled} onPress={() => open(photo,ref.current)}
    style={{width:'47%',aspectRatio:1,borderRadius:12,overflow:'hidden',backgroundColor:colors.paper}}>
    {failed ? <View style={{flex:1,alignItems:'center',justifyContent:'center',padding:8}}><Label style={{fontSize:12,lineHeight:16,textAlign:'center'}}>Фото недоступно</Label></View>
      : <Image source={{uri:`${API_ORIGIN}${photo.url}`}} accessibilityLabel={`Фото сообщества ${index+1}`} resizeMode="cover" onError={() => setFailed(true)} style={{width:'100%',height:'100%'}} />}
  </Pressable>;
}
