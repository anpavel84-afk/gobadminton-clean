"use client";

import "../../../styles/radar-geographic.css";
import "../../../styles/radar.css";
import "../../../styles/player-browse.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { listCities, listPlayers } from "../../../lib/api-client";
import type { City, PublicPlayer } from "../../../lib/consumer-types";
import { readSelectedLocation } from "../../../lib/location-context";
import { isSocialDirectoryDisabled } from "../../../lib/player-presentation";
import { parseBrowseView, PLAYER_BROWSE_DESKTOP_MQ, writeBrowseViewSearch, type PlayerBrowseView } from "../../../lib/player-browse";
import { confirmedDirectoryActivation, type RadarController } from "../../../lib/radar-controller";
import { RadarSwitchControl, RadarStatusControls } from "../radar/RadarControls";
import { Button } from "../Button";
import { ConsumerShell } from "../ConsumerShell";
import { UnifiedPlayerCard } from "../radar/UnifiedPlayerCard";
import { UnifiedPlayerPreview } from "../radar/UnifiedPlayerPreview";
import { useUnifiedDirectory, useRadarConfig } from "../radar/RadarSessionProvider";
import type { UnifiedFilters } from "@gobadminton/contracts";
import { MOSCOW_BUNDLE } from "../../../lib/radar-map-assets";
import { mergeRadarCatalog, scopedCatalogCursor, unifiedDirectoryAvailable, type ScopedCatalogCursor, type UnifiedDirectoryController, type DirectoryQueryObserver } from "../../../lib/unified-directory";
import { useRadarSession, useDirectoryFilters, type DirectoryFilters } from "../radar/RadarSessionProvider";
import { PlayerCard, ProfileState } from "../players/ProfileComposition";
import { PlayerBrowseDeck } from "../players/PlayerBrowseDeck";
import { PlayerBrowseOfferOpHost, PlayerBrowseOfferStatus } from "../players/PlayerBrowseOffers";
import { PlayerBrowseMatch, PlayerBrowseMatchDialog, matchTab, usePlayerBrowseMatch, type BrowseMatchConfirmation } from "../players/PlayerBrowseMatch";
import { usePlayerBrowseOffers } from "../players/usePlayerBrowseOffers";
import { PlayersDirectoryToolbar } from "../players/PlayersDirectoryToolbar";
import { GamesViewAction } from "../games/GamesViewAction";

/**
 * Unified Radar notices (distance, transient, stale, auth) live in the header affordance.
 * Ordinary catalog errors keep ProfileState — do not mirror Radar notices in either layout.
 */
function directoryInFlowNotice(_notice: string): string | null {
  return null;
}

type SearchDisplay = "loading" | "slow" | "error" | "zero";
/** Page-owned presentation. Source subscriptions catch even synchronously batched phases. */
export function useRadarSearchEpisode(controller: RadarController | null, unified: UnifiedDirectoryController | null, filterKey: string) {
  type Episode = {
    actor: NonNullable<ReturnType<RadarController["snapshot"]>["me"]>;
    activationKey: string | null; token: number | null; attempted: boolean;
    display: SearchDisplay | null; timer?: ReturnType<typeof setTimeout>;
  };
  const episode = useRef<Episode | null>(null);
  const [display, setDisplay] = useState<SearchDisplay | null>(null);
  useLayoutEffect(() => {
    if (!controller || !unified) return;
    // Historical starts (including an in-flight activation) are never page-entry intent.
    let baseline = controller.snapshot().admittedStartSequence ?? 0;
    const clearTimer = (current: Episode) => { if (current.timer !== undefined) clearTimeout(current.timer); current.timer = undefined; };
    const discard = () => {
      if (episode.current) clearTimer(episode.current);
      episode.current = null; setDisplay(null);
    };
    const sync = () => {
      const view = controller.snapshot();
      const sequence = view.admittedStartSequence ?? 0;
      if (sequence !== baseline) {
        baseline = sequence; discard();
        if (view.me) episode.current = { actor: view.me, activationKey: null, token: null, attempted: false, display: null };
      }
      const current = episode.current;
      if (!current) return;
      if (!view.me || view.me.id !== current.actor.id || view.me.csrfToken !== current.actor.csrfToken || view.pendingStop ||
          !["permission", "locating", "activating", "active", "error"].includes(view.phase)) { discard(); return; }
      if (view.phase === "error") {
        clearTimer(current);
        // Activation failures belong to Radar controls until ON has been confirmed.
        if (current.activationKey) { current.display = "error"; setDisplay("error"); }
        return;
      }
      if (view.phase === "active") {
        const id = confirmedDirectoryActivation(view);
        const key = id && view.status && "version" in view.status ? `${id}:${view.status.version}` : null;
        if (!key || (current.activationKey && current.activationKey !== key)) { discard(); return; }
        current.activationKey = key;
      }
      if (view.phase === "active" && current.activationKey && current.display === null) {
        current.display = "loading"; setDisplay("loading");
        current.timer = setTimeout(() => {
          if (episode.current !== current) return;
          current.timer = undefined; current.display = "slow"; setDisplay("slow");
        }, 15000);
      }
    };
    const unsubscribe = controller.subscribe(sync);
    const unsubscribeDirectory = unified.subscribe(() => {
      const current = episode.current;
      if (current?.display === "zero" && (!unified.renderable(JSON.parse(filterKey) as UnifiedFilters, current.activationKey) || unified.view.snapshot?.totals.radarTotal !== 0)) discard();
    });
    return () => { unsubscribe(); unsubscribeDirectory(); discard(); };
  }, [controller, unified, filterKey]);
  const observeFirstRead = useCallback((): DirectoryQueryObserver | undefined => {
    const current = episode.current;
    if (!current || !controller || !unified || !current.activationKey || current.attempted) return;
    const key = current.activationKey;
    return event => {
      if (episode.current !== current || event.scope.filterKey !== filterKey || event.scope.activationKey !== key) return;
      const view = controller.snapshot();
      const id = confirmedDirectoryActivation(view);
      if (!view.me || view.me.id !== current.actor.id || view.me.csrfToken !== current.actor.csrfToken ||
          !id || !view.status || !("version" in view.status) || `${id}:${view.status.version}` !== key) return;
      const stopTimer = () => { if (current.timer !== undefined) clearTimeout(current.timer); current.timer = undefined; };
      if (event.type === "dispatched") { current.attempted = true; current.token = event.token; return; }
      if (event.type === "skipped") {
        current.attempted = true; stopTimer(); current.display = "error"; setDisplay("error"); return;
      }
      if (event.token !== current.token) return;
      stopTimer();
      if (event.outcome === "obsolete") { episode.current = null; setDisplay(null); return; }
      if (event.outcome === "success" && unified.renderable(JSON.parse(filterKey) as UnifiedFilters, key)) {
        // Only this fresh, controller-accepted read can clear a late watchdog fallback.
        if (unified.view.snapshot?.totals.radarTotal === 0) { current.display = "zero"; setDisplay("zero"); }
        else { episode.current = null; setDisplay(null); }
      } else { current.display = "error"; setDisplay("error"); }
    };
  }, [controller, unified, filterKey]);
  return { display, observeFirstRead };
}

/** Only explicit, debounced searches may clear a visible status/dock intersection. */
export function usePlayerSearchStatusClearance(
  mobile: boolean, scope: string, state: string,
  list: RefObject<HTMLElement | null>, dock: RefObject<HTMLDivElement | null>,
) {
  type Episode = { scope: string; started: boolean; loading: boolean; empty: boolean };
  const episode = useRef<Episode | null>(null);
  const current = useRef({ mobile, scope, state });
  const ownScroll = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const cancel = useCallback(() => {
    episode.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const reveal = useCallback((phase: "loading" | "empty") => {
    const active = episode.current;
    if (!active || active[phase]) return;
    active[phase] = true;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (episode.current !== active || !current.current.mobile || current.current.scope !== active.scope || current.current.state !== phase) return;
      const panel = list.current?.querySelector<HTMLElement>(`.profile-state[data-state="${phase}"]`);
      const zone = dock.current?.getBoundingClientRect();
      if (!panel || !zone || zone.height <= 0) return;
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const text = Array.from(panel.querySelectorAll<HTMLElement>("h2, p")).map(node => node.getBoundingClientRect());
      // Do not pull a wholly offscreen result (or Radar rows) into view.
      if (!text.some(rect => rect.height > 0 && rect.top < bottom && rect.bottom > top && rect.left < zone.right && rect.right > zone.left && rect.top < zone.bottom && rect.bottom > zone.top)) return;
      const delta = Math.ceil(Math.max(...text.map(rect => rect.bottom)) - zone.top + 8);
      if (delta <= 0) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused.matches("input, textarea, select, [contenteditable=true]") && list.current?.closest(".gb-player-browse")?.contains(focused)) {
        const chrome = document.querySelector<HTMLElement>(".gb-topbar")?.getBoundingClientRect();
        const edge = Math.max(top, chrome?.bottom ?? top) + 8;
        const input = focused.getBoundingClientRect();
        // Keep the caret/keyboard and the entire focused input in the usable viewport.
        if (input.top - delta < edge || input.bottom - delta > bottom || input.top < top || input.bottom > bottom) return;
      }
      ownScroll.current = window.scrollY + delta;
      window.scrollBy({ top: delta, behavior: "auto" });
    });
  }, [dock, list]);
  useLayoutEffect(() => {
    current.current = { mobile, scope, state };
    const active = episode.current;
    if (!mobile || (active && active.scope !== scope)) { cancel(); return; }
    if (active?.started && state === "empty") reveal("empty");
    if (active?.started && state !== "loading" && state !== "empty") cancel();
  }, [mobile, scope, state, cancel, reveal]);
  useEffect(() => {
    const scroll = () => {
      if (ownScroll.current !== null && Math.abs(window.scrollY - ownScroll.current) < 1) { ownScroll.current = null; return; }
      ownScroll.current = null; cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key) && !(event.target instanceof HTMLElement && event.target.matches("input, textarea, select, [contenteditable=true]"))) cancel();
    };
    const navigation = (event: MouseEvent) => { if (event.target instanceof Element && event.target.closest("a[href]")) cancel(); };
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("touchmove", cancel, { passive: true });
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("keydown", key);
    window.addEventListener("popstate", cancel);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("click", navigation, true);
    return () => {
      cancel(); window.removeEventListener("wheel", cancel); window.removeEventListener("touchmove", cancel);
      window.removeEventListener("scroll", scroll); window.removeEventListener("keydown", key);
      window.removeEventListener("popstate", cancel); window.removeEventListener("pagehide", cancel);
      document.removeEventListener("click", navigation, true);
    };
  }, [cancel]);
  const arm = useCallback((nextScope: string) => {
    cancel(); ownScroll.current = null;
    if (current.current.mobile) episode.current = { scope: nextScope, started: false, loading: false, empty: false };
  }, [cancel]);
  const start = useCallback((requestScope: string) => {
    if (episode.current?.scope !== requestScope) return;
    episode.current.started = true; reveal("loading");
  }, [reveal]);
  return { cancel, arm, start };
}
function directorySearchScope({ name, areaKey, cityId, lookingOnly, trainerOnly }: DirectoryFilters) {
  return JSON.stringify({ cityId, areaKey: areaKey.trim(), name: name.trim().length >= 2 ? name.trim() : "", lookingOnly, trainerOnly });
}

/** Desktop MQ + readiness; gate mobile fullscreen until MQ is known (no desktop flash). */
function usePlayersDirectoryDesktop(): { desktop: boolean; mqReady: boolean } {
  const [desktop, setDesktop] = useState(false);
  const [mqReady, setMqReady] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      setMqReady(true);
      return;
    }
    const media = window.matchMedia(PLAYER_BROWSE_DESKTOP_MQ);
    const sync = () => setDesktop(media.matches);
    sync();
    setMqReady(true);
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", sync);
      return () => media.removeEventListener("change", sync);
    }
    if (typeof media.addListener === "function") {
      media.addListener(sync);
      return () => media.removeListener(sync);
    }
  }, []);
  return { desktop, mqReady };
}

export function PlayersDirectoryPage({
  initialBrowseView = "list",
}: {
  /** Server-parsed from searchParams so first paint matches URL (stable header geometry). */
  initialBrowseView?: PlayerBrowseView;
} = {}) {
  const [players, setPlayers] = useState<PublicPlayer[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [state, setState] = useState("loading");
  // Server passes URL view; client keeps it through hydration (no list→cards header flash).
  const [browseView, setBrowseView] = useState<PlayerBrowseView>(initialBrowseView);
  const [viewReady, setViewReady] = useState(true);
  const [portalReady, setPortalReady] = useState(false);
  const { desktop, mqReady } = usePlayersDirectoryDesktop();
  const cardsHistoryPushed = useRef(false);
  const listScrollY = useRef(0);
  const cardsTrigger = useRef<HTMLElement | null>(null);
  /** Set true on cards→list close so layout can focus the remounted finder CTA. */
  const pendingFinderFocus = useRef(false);
  const mobileFsDialogRef = useRef<HTMLDialogElement | null>(null);
  const closingFsRef = useRef(false);
  const mobileCtaZoneRef = useRef<HTMLDivElement | null>(null);
  const listStatusRef = useRef<HTMLElement | null>(null);
  const { controller, view } = useRadarSession();
  const { filters, update } = useDirectoryFilters();
  const { name, areaKey, cityId, lookingOnly, trainerOnly } = filters;
  const setName = (value: string) => update({ name: value });
  const setAreaKey = (value: string) => update({ areaKey: value });
  const setCityId = (value: string) => update({ cityId: value });
  const setLookingOnly = (value: boolean) => update({ lookingOnly: value });
  const setTrainerOnly = (value: boolean) => update({ trainerOnly: value });
  const directory = useUnifiedDirectory();
  const config = useRadarConfig();
  const activationId = confirmedDirectoryActivation(view);
  // Radar query geography must never change the ordinary catalog selection.
  const queryCity = cityId || config?.cities.find(c => c.cityId === MOSCOW_BUNDLE.cityId)?.cityId || "";
  const queryFilters: UnifiedFilters = { cityId: queryCity, ...(areaKey.trim() ? { areaKey: areaKey.trim() } : {}), ...(name.trim().length >= 2 ? { name: name.trim() } : {}), ...(lookingOnly ? { looking: true } : {}), ...(trainerOnly ? { trainer: true } : {}) };
  const unifiedAvailable = unifiedDirectoryAvailable(config, directory.view);
  const eligibleCity = unifiedAvailable && config?.cities.some(c => c.cityId === queryCity) === true;
  const filterKey = JSON.stringify(queryFilters);

  const { display: radarSearch, observeFirstRead } = useRadarSearchEpisode(controller, directory.controller, filterKey);
  const activationKey = activationId && view.status && "version" in view.status ? `${activationId}:${view.status.version}` : null;
  useEffect(() => {
    const unified = directory.controller;
    if (!unified) return;
    if (!activationId || view.pendingStop || !eligibleCity || !unifiedAvailable) { unified.ordinary(); return; }
    let cancelled = false;
    let arming = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (cancelled || arming) return;
      arming = true;
      try {
        if (timer !== undefined) clearTimeout(timer);
        if (!controller || confirmedDirectoryActivation(controller.snapshot()) !== activationId) { unified.ordinary(); return; }
        // Soft refresh stays !busy while pending; rely on matches + controller pending/cooldown gates.
        if (!unified.matches(queryFilters, activationKey)) {
          void unified.query(queryFilters, { kind: "current_activation", activationId }, activationKey, observeFirstRead());
        }
        // Schedule from controller refresh/cooldown/Retry-After (not a fixed 30s interval).
        const delay = Math.max(500, unified.nextRefreshAt() - Date.now());
        timer = setTimeout(arm, delay);
      } finally { arming = false; }
    };
    arm();
    // Re-arm on settlement so 429 Retry-After / 409/410 recover when allowed without hammering.
    const unsubscribe = unified.subscribe(arm);
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer); unsubscribe(); };
  }, [controller, directory.controller, activationId, activationKey, view.pendingStop, eligibleCity, unifiedAvailable, filterKey, observeFirstRead]);
  const [reload, setReload] = useState(0);
  // Radar toggles do not change the ordinary query or its pagination.
  const ordinaryScope = JSON.stringify({ city: cityId, areaKey, name, lookingOnly, trainerOnly });
  const searchScope = directorySearchScope(filters);
  const composingFilter = useRef(false);
  const statusClearance = usePlayerSearchStatusClearance(!desktop && viewReady && browseView === "list", searchScope, state, listStatusRef, mobileCtaZoneRef);
  const startStatusClearance = statusClearance.start;
  function editFilters(patch: Partial<DirectoryFilters>) {
    const next = directorySearchScope({ ...filters, ...patch });
    if (!composingFilter.current && next !== searchScope) statusClearance.arm(next);
    else statusClearance.cancel();
    update(patch); setCursor(null);
  }
  function retryCatalog() { statusClearance.arm(searchScope); setReload(n => n + 1); }
  const [cursor, setCursor] = useState<ScopedCatalogCursor | null>(null);
  const [nextCursor, setNextCursor] = useState<ScopedCatalogCursor | null>(null);
  const pageCursor = scopedCatalogCursor(cursor, ordinaryScope);
  const availableNextCursor = scopedCatalogCursor(nextCursor, ordinaryScope);
  const [moreBusy, setMoreBusy] = useState(false);
  // Scope A -> B -> A must NEVER resurrect A's old page-2 token. Clear saved
  // pagination in addition to checking the current token's scope.
  useEffect(() => {
    setCursor(null);
    setNextCursor(null);
    setPlayers([]);
    setMoreBusy(false);
  }, [ordinaryScope]);
  useEffect(() => {
    if (!controller) return;
    if (controller.listScrollY) requestAnimationFrame(() => window.scrollTo(0, controller.listScrollY));
    return () => { controller.listScrollY = window.scrollY; };
  }, [controller]);
  useEffect(() => { if (controller?.listScrollY && state === "ready") requestAnimationFrame(() => window.scrollTo(0, controller.listScrollY)); }, [controller, state]);
  const filtered = Boolean(name.trim().length >= 2 || areaKey.trim() || cityId || lookingOnly || trainerOnly);
  // Read session city after mount so SSR/client first paint stay aligned (hydration).
  useEffect(() => {
    const selected = readSelectedLocation()?.cityId ?? "";
    if (selected && !cityId) setCityId(selected);
  }, []);
  useEffect(() => { setPortalReady(true); }, []);
  useEffect(() => {
    const restoreListChromeOnPop = () => {
      const trigger = cardsTrigger.current;
      cardsTrigger.current = null;
      cardsHistoryPushed.current = false;
      pendingFinderFocus.current = true;
      requestAnimationFrame(() => {
        window.scrollTo(0, listScrollY.current);
        if (trigger?.isConnected) {
          pendingFinderFocus.current = false;
          trigger.focus({ preventScroll: true });
        }
      });
    };
    const readView = () => {
      const next = parseBrowseView(window.location.search);
      setBrowseView(prev => {
        if (prev === "cards" && next === "list") restoreListChromeOnPop();
        return next;
      });
      setViewReady(true);
    };
    readView();
    window.addEventListener("popstate", readView);
    return () => window.removeEventListener("popstate", readView);
  }, []);
  useEffect(() => { let live = true; void listCities().then(r => { if (live && r.ok) setCities(r.data.items); }); return () => { live = false; }; }, []);
  useEffect(() => {
    let live = true;
    if (!pageCursor) { setPlayers([]); setNextCursor(null); setMoreBusy(false); setState("loading"); } else setMoreBusy(true);
    const timer = setTimeout(() => { if (!pageCursor) startStatusClearance(searchScope); void listPlayers({ cityId: cityId || undefined, areaKey: areaKey.trim() || undefined, name: name.trim().length >= 2 ? name.trim() : undefined, looking: lookingOnly || undefined, trainer: trainerOnly || undefined, cursor: pageCursor ?? undefined, limit: 50 }).then(result => {
      if (!live) return;
      setMoreBusy(false);
      if (!result.ok) { setState(isSocialDirectoryDisabled(result) ? "unavailable" : "error"); return; }
      setPlayers(previous => pageCursor ? [...previous, ...result.data.items.filter(p => !previous.some(old => old.publicPlayerId === p.publicPlayerId))] : result.data.items);
      setNextCursor(result.data.nextCursor ? { scope: ordinaryScope, value: result.data.nextCursor } : null); setState(result.data.items.length || pageCursor ? "ready" : "empty");
    }); }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [ordinaryScope, pageCursor, reload, searchScope, startStatusClearance]);
  function reset() { editFilters({ name: "", areaKey: "", cityId: "", lookingOnly: false, trainerOnly: false }); }
  function restoreListChrome() {
    const trigger = cardsTrigger.current;
    cardsTrigger.current = null;
    cardsHistoryPushed.current = false;
    // Focus after list/CTA remount (X / Escape / replaceState close). Do not steal focus from late receipts.
    pendingFinderFocus.current = true;
    requestAnimationFrame(() => {
      window.scrollTo(0, listScrollY.current);
      if (trigger?.isConnected) {
        pendingFinderFocus.current = false;
        trigger.focus({ preventScroll: true });
      }
    });
  }
  function closeMobileCards() {
    if (browseView !== "cards") return;
    if (closingFsRef.current) return;
    closingFsRef.current = true;
    matchResult.suspend();
    // Close native dialog without relying on unmount cancel → history push.
    const dialog = mobileFsDialogRef.current;
    if (dialog?.open) {
      try { dialog.close(); } catch { /* ignore */ }
    }
    if (cardsHistoryPushed.current) {
      // Browser Back / popstate clears view — do not push another list entry (no growth loop).
      cardsHistoryPushed.current = false;
      window.history.back();
      closingFsRef.current = false;
      return;
    }
    const url = new URL(window.location.href);
    url.search = writeBrowseViewSearch(url.search, "list");
    window.history.replaceState(window.history.state, "", url);
    setBrowseView("list");
    restoreListChrome();
    closingFsRef.current = false;
  }
  function changeBrowseView(next: PlayerBrowseView) {
    statusClearance.cancel();
    if (next === browseView) return;
    if (next === "cards") {
      listScrollY.current = window.scrollY;
      cardsTrigger.current = document.activeElement as HTMLElement | null;
      const url = new URL(window.location.href);
      url.search = writeBrowseViewSearch(url.search, "cards");
      window.history.pushState(window.history.state, "", url);
      cardsHistoryPushed.current = true;
      setBrowseView("cards");
      return;
    }
    matchResult.suspend();
    if (!desktop) {
      closeMobileCards();
      return;
    }
    const url = new URL(window.location.href);
    url.search = writeBrowseViewSearch(url.search, next);
    window.history.pushState(window.history.state, "", url);
    setBrowseView(next);
  }
  // Renderable authorized window (45s TTL), not refresh-due matches (30s): soft refresh must keep rows.
  const liveRadar = Boolean(activationId && eligibleCity && directory.controller?.renderable(queryFilters, activationKey));
  const catalog = mergeRadarCatalog(players, directory.view, liveRadar);
  const cityName = cities.find(c => c.id === cityId)?.nameRu;
  const placeLabel = [cityName || (cityId ? "Город" : "Все города"), areaKey.trim() || "Все районы"].join(" · ");
  const showCards = viewReady && browseView === "cards";
  // Wait for MQ before mobile portal — avoids fullscreen flash when desktop ≥1024 hydrates.
  const mobileCards = showCards && mqReady && !desktop;
  // After cards→list remount, focus current finder CTA when the captured trigger was detached (X/Escape/Back).
  useLayoutEffect(() => {
    if (showCards || !pendingFinderFocus.current) return;
    pendingFinderFocus.current = false;
    window.scrollTo(0, listScrollY.current);
    const cta = mobileCtaZoneRef.current?.querySelector<HTMLElement>(".pb-finder-cta") ?? null;
    if (cta && typeof cta.focus === "function") {
      cta.focus({ preventScroll: true });
    }
  }, [showCards]);
  const loadMore = () => { if (availableNextCursor) setCursor({ scope: ordinaryScope, value: availableNextCursor }); };
  // Finder eligibility reads the full public ordinary page — never mergeRadarCatalog.ordinary,
  // which presentation-dedupes peers already shown as Radar rows (would drop them while Radar ON).
  // List display below still uses catalog.radar + catalog.ordinary (deduped full set).
  const matchReceiver = useRef<((value: BrowseMatchConfirmation) => void) | null>(null);
  const offers = usePlayerBrowseOffers({
    onMatchConfirmed: value => matchReceiver.current?.(value),
    finderActive: showCards,
    ordinaryScope,
    catalogPlayers: players,
    catalogState: state,
    hasMore: Boolean(availableNextCursor),
    moreBusy,
    onLoadMore: loadMore,
  });
  const matchResult = usePlayerBrowseMatch(offers.me, showCards && mqReady);
  matchReceiver.current = matchResult.receive;
  const dismissMatch = useCallback(() => {
    matchResult.dismiss();
    requestAnimationFrame(() => {
      const root = mobileCards ? mobileFsDialogRef.current : document.querySelector(".players-browse-deck");
      root?.querySelector<HTMLElement>("button:not(:disabled),a[href]")?.focus({ preventScroll: true });
    });
  }, [matchResult.dismiss, mobileCards]);
  const matchContent = matchResult.match && offers.me ? <PlayerBrowseMatch
    key={matchResult.match.token} match={matchResult.match} me={offers.me} onDismiss={dismissMatch} /> : null;
  const authCardsReady = showCards && offers.authState === "ready";
  // Guest desktop keeps public preview; loading/error cards avoid flashing already-sent peers.
  const deckPlayers = authCardsReady
    ? offers.eligibility.players
    : showCards && offers.authState !== "guest"
      ? []
      : players;
  // Readonly eligibility gate for desktop auth cards — do not pass mobile operation host.
  const desktopFinderEligibility = showCards && desktop && offers.authState !== "guest"
    ? offers.eligibility
    : null;
  // Shared mobile overlay zone (finder + optional Radar map) — GamesViewAction nav measure pattern.
  useLayoutEffect(() => {
    if (desktop || showCards) return;
    const element = mobileCtaZoneRef.current;
    const nav = element?.closest(".gb-app-shell")?.querySelector(".gb-bottom-nav");
    if (!element || !nav) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const navDisplayed = window.getComputedStyle(nav).display !== "none";
      if (!navDisplayed) {
        element.style.bottom = "";
        return;
      }
      const bottom = Math.min(
        nav.getBoundingClientRect().top,
        (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
      );
      element.style.bottom = `${Math.max(0, window.innerHeight - bottom)}px`;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    observer.observe(element);
    measure();
    window.addEventListener("resize", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      element.style.bottom = "";
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [desktop, showCards, activationId]);
  // Mobile cards: native <dialog>.showModal for focus containment; body scroll lock; desktop resize tears down.
  useEffect(() => {
    if (!mobileCards || !portalReady) return;
    const previousOverflow = document.body.style.overflow;
    const previousScrollY = window.scrollY;
    document.body.style.overflow = "hidden";
    const dialog = mobileFsDialogRef.current;
    if (dialog && typeof dialog.showModal === "function" && !dialog.open) {
      try { dialog.showModal(); } catch { /* already open / unsupported */ }
    }
    return () => {
      document.body.style.overflow = previousOverflow;
      // Tear down without invoking closeMobileCards (avoids history push during unmount / desktop resize).
      closingFsRef.current = true;
      if (dialog?.open) {
        try { dialog.close(); } catch { /* ignore */ }
      }
      closingFsRef.current = false;
      if (parseBrowseView(window.location.search) === "list") {
        window.scrollTo(0, listScrollY.current || previousScrollY);
      }
    };
  }, [mobileCards, portalReady]);
  const inFlowNotice = directoryInFlowNotice(directory.view.notice);
  // Mobile list: compact directory-desktop switch only — no giant «Игроки рядом» card / status paragraphs.
  // Header owns Radar notices; directory-compact status stays empty so filters do not shift on/off.
  const radarBand = (
    <section className="players-radar-band players-radar-band--compact" aria-label="Radar">
      <div className="players-radar-band__switch">
        <RadarSwitchControl presentation="directory-desktop" />
      </div>
      <RadarStatusControls presentation="directory-compact" />
    </section>
  );
  // Desktop floating map CTA — unchanged GamesViewAction. Mobile map shares finder overlay zone.
  const playersMapCta = activationId ? (
    <GamesViewAction
      view="list"
      href="/players/radar"
      labelFull="Игроки на карте"
      labelShort="На карте"
      className="gb-players-map-cta"
      aria-label="Игроки на карте"
    />
  ) : null;
  const mobileFinderZone = !desktop && !showCards ? (
    <div ref={mobileCtaZoneRef} className="pb-mobile-finder-zone" data-radar={activationId ? "on" : "off"}>
      <Button
        variant="dark"
        className="pb-finder-cta"
        aria-label="Свайп"
        onClick={() => changeBrowseView("cards")}
      >
        <span className="pb-finder-cta__label">Свайп</span>
      </Button>
      {activationId ? (
        <div className="pb-finder-map-group" role="group" aria-label="Игроки на карте">
          <GamesViewAction
            view="list"
            href="/players/radar"
            labelFull="Игроки на карте"
            labelShort="На карте"
            className="pb-finder-map-secondary"
            aria-label="Игроки на карте"
          />
        </div>
      ) : null}
    </div>
  ) : null;
  const catalogFilters = (
    <>
      {inFlowNotice && <section className="radar-notice"><span role="status"><strong>{inFlowNotice}</strong></span></section>}
      <section className="player-controls" role="search" aria-label="Фильтры каталога">
        <label className="player-location"><span>Город</span><select aria-label="Город" value={cityId} onChange={e => editFilters({ cityId: e.target.value })}><option value="">Все города</option>{cities.map(c => <option value={c.id} key={c.id}>{c.nameRu}</option>)}</select></label>
        <label className="player-search"><img className="profile-icon" src="/canonical/search.svg" alt="" /><input aria-label="Найти игрока" type="search" onCompositionStart={() => { composingFilter.current = true; statusClearance.cancel(); }} onCompositionEnd={() => { composingFilter.current = false; }} placeholder="Найти игрока" value={name} onChange={e => editFilters({ name: e.target.value })} /></label>
        <label className="player-search area-filter"><input aria-label="Район / метро" onCompositionStart={() => { composingFilter.current = true; statusClearance.cancel(); }} onCompositionEnd={() => { composingFilter.current = false; }} placeholder="Район / метро" value={areaKey} maxLength={64} onChange={e => editFilters({ areaKey: e.target.value })} /></label>
      </section>
      <div className="players-filter-chips" role="group" aria-label="Быстрые фильтры">
        <button className={`chip ${!lookingOnly && !trainerOnly ? "chip--active" : ""}`} aria-pressed={!lookingOnly && !trainerOnly} onClick={() => editFilters({ lookingOnly: false, trainerOnly: false })}>Все</button>
        <button className={`chip ${lookingOnly ? "chip--active" : ""}`} aria-pressed={lookingOnly} onClick={() => editFilters({ lookingOnly: !lookingOnly })}>Ищу игру</button>
        <button className={`chip ${trainerOnly ? "chip--active" : ""}`} aria-pressed={trainerOnly} onClick={() => editFilters({ trainerOnly: !trainerOnly })}>Тренер</button>
      </div>
    </>
  );
  const desktopToolbar = (
    <PlayersDirectoryToolbar
      cities={cities}
      cityId={cityId}
      name={name}
      areaKey={areaKey}
      lookingOnly={lookingOnly}
      trainerOnly={trainerOnly}
      onCityId={setCityId}
      onName={setName}
      onAreaKey={setAreaKey}
      onLookingOnly={setLookingOnly}
      onTrainerOnly={setTrainerOnly}
      onReset={reset}
      onFilterCommit={() => setCursor(null)}
      notice={inFlowNotice}
    />
  );
  const deck = (
    <PlayerBrowseDeck
      onMatchConfirmed={matchResult.receive}
      players={deckPlayers}
      cities={cities}
      ordinaryScope={ordinaryScope}
      catalogState={authCardsReady && offers.eligibility.kind === "checking" ? "loading" : state}
      moreBusy={moreBusy}
      hasMore={Boolean(availableNextCursor)}
      onLoadMore={loadMore}
      placeLabel={placeLabel}
      desktop={desktop}
      mobileFullscreen={mobileCards}
      onCloseFullscreen={closeMobileCards}
      mobileOffers={mobileCards ? offers : null}
      finderEligibility={desktopFinderEligibility}
      onContinueFinder={desktopFinderEligibility ? () => offers.continueSearch() : undefined}
      onRetryFinder={desktopFinderEligibility ? () => offers.retryEligibility() : undefined}
    />
  );
  return <ConsumerShell active="players" title="Игроки" hideHeading><div className="fr3 players-page gb-player-browse" data-surface="players-directory" data-state={state} data-browse-view={showCards ? "cards" : "list"} data-directory-desktop={desktop ? "true" : "false"} inert={mobileCards || matchResult.match ? true : undefined}>
    <section className={`players-hero${showCards ? " pb-hero--compact" : ""}`}>
      <div>
        <h1>Игроки</h1>
        {/* Always in DOM; CSS media + data-browse-view keep geometry stable (no JS subtitle flash). */}
        <p className="players-hero__subtitle">Найдите партнёров для хорошей игры.</p>
      </div>
      {/* Desktop ≥1024 keeps segmented list/cards. Mobile uses floating «Свайп» only. */}
      <div
        className="pb-view-switch"
        role="group"
        aria-label="Вид каталога"
        hidden={mqReady && !desktop ? true : undefined}
        aria-hidden={mqReady && !desktop ? true : undefined}
      >
        <button type="button" aria-pressed={!showCards} tabIndex={mqReady && !desktop ? -1 : undefined} onClick={() => changeBrowseView("list")}>
          <span aria-hidden="true">☰</span>
          <span className="pb-view-switch__label">Списком</span>
        </button>
        <button type="button" aria-pressed={showCards} tabIndex={mqReady && !desktop ? -1 : undefined} onClick={() => changeBrowseView("cards")}>
          <span aria-hidden="true">▣</span>
          <span className="pb-view-switch__label">По одному</span>
        </button>
      </div>
    </section>
    {desktop ? desktopToolbar : showCards ? null : (
      <>
        {radarBand}
        {catalogFilters}
      </>
    )}
    {/* Desktop: existing map CTA. Mobile list: shared finder+map zone (never inside fullscreen). */}
    {desktop && playersMapCta}
    {mobileFinderZone}
    {/* Keyed OpHost outside conditional dialog — survives X / next-card / portal teardown. */}
    {offers.activeOperation && (
      <PlayerBrowseOfferOpHost
        key={offers.activeOperation.token}
        operation={offers.activeOperation}
        onConfirmed={offers.onOperationConfirmed}
        onFailed={offers.onOperationFailed}
        onUnknown={offers.onOperationUnknown}
      />
    )}
    {!mobileCards && (
      <PlayerBrowseOfferStatus
        status={offers.status}
        onCheckStatus={() => offers.checkStatusReadonly()}
        unresolved={offers.unresolved}
        onCheckUnresolved={(peerId) => offers.checkStatusReadonly(peerId)}
        className="pb-offer-status--list"
        presentation={desktop ? "default" : "quietRoutine"}
      />
    )}
    {showCards && desktop ? (
      <section className="players-browse-deck" aria-label="Игроки по одному">
        {liveRadar && catalog.radar.length > 0 && (
          <p className="pb-radar-elsewhere" role="note">
            Участники Radar — в{" "}
            <button type="button" className="pb-radar-elsewhere__link" onClick={() => changeBrowseView("list")}>списке</button>
            . Карточки ниже — обычный каталог.
          </p>
        )}
        {deck}
      </section>
    ) : mobileCards && portalReady ? createPortal(
      <dialog
        ref={mobileFsDialogRef}
        className={`gb-player-browse pb-mobile-fs${matchResult.match ? " pb-mobile-fs--match" : ""}`}
        aria-label={matchResult.match ? "Дружеский матч" : "Свайп"}
        aria-labelledby={matchResult.match ? "pb-match-title" : undefined}
        aria-describedby={matchResult.match ? "pb-match-lead" : undefined}
        onKeyDown={matchResult.match ? event => {
          if (event.key === "Escape") {
            event.preventDefault(); event.stopPropagation(); dismissMatch();
          } else matchTab(event);
        } : undefined}
        data-surface="player-browse-mobile-fs"
        onCancel={(event) => {
          // Escape: same close path as X (replace/back). Nested auth <dialog> is a separate top layer.
          event.preventDefault();
          if (matchResult.match) dismissMatch();
          else if (!closingFsRef.current) closeMobileCards();
        }}
      >
        <div className="pb-match-deck" hidden={Boolean(matchResult.match)} inert={matchResult.match ? true : undefined}>{deck}</div>
        {matchContent}
      </dialog>,
      document.body,
    ) : showCards ? null : (
      <section ref={listStatusRef} className="players-list pb-list--finder-pad">
        {!desktop && (
          <div className="players-list__heading"><span><small>{filtered ? "Подходят по фильтрам" : "Игровое сообщество"}</small><h2>{cityName ? `Игроки · ${cityName}` : "Все игроки"}</h2></span><button onClick={reset}>Сбросить фильтры</button></div>
        )}
        {radarSearch && <div className="radar-search-episode">
          <p role="status" aria-live="polite" aria-atomic="true">{radarSearch === "loading" ? "Ищем ближайших игроков…" : radarSearch === "slow" ? "Поиск занимает больше времени." : radarSearch === "zero" ? "Участников Radar пока нет." : "Не удалось проверить Radar."}</p>
          {(radarSearch === "slow" || radarSearch === "error") && <button type="button" onClick={() => {
            // Open the existing header recovery owner; never start/replay a request here.
            const trigger = document.querySelector<HTMLButtonElement>(".gb-topbar .gb-radar-indicator__link");
            trigger?.focus();
            if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
          }}>Статус Radar</button>}
        </div>}
        <div className="players-catalog-grid" aria-label="Каталог игроков">
          {catalog.radar.map(row => <UnifiedPlayerCard key={row.publicPlayerId} row={row} city={cities.find(c => c.id === row.player.cityId)?.nameRu} onSelect={() => void directory.controller?.select(row)} />)}
          {catalog.moreRadar && <Button variant="outline" disabled={directory.view.busy} onClick={() => void directory.controller?.more()}>Ещё участники Radar</Button>}
          {catalog.ordinary.map(player => <PlayerCard key={player.publicPlayerId} player={player} city={cities.find(c => c.id === player.cityId)?.nameRu} />)}
        </div>
        {state === "loading" && <ProfileState title="Ищем игроков…" state="loading" />}
        {state === "unavailable" && <ProfileState title="Каталог игроков сейчас недоступен" state="unavailable">Попробуйте вернуться позже.</ProfileState>}
        {state === "error" && <ProfileState title="Не удалось загрузить каталог" state="error" retry={retryCatalog}>Проверьте соединение и попробуйте снова.</ProfileState>}
        {state === "empty" && !catalog.radar.length && <ProfileState title={filtered ? "Никого не нашли" : "Игроков пока нет"} state="empty">{filtered ? "Попробуйте изменить или сбросить фильтры." : "Вернитесь немного позже."}</ProfileState>}
        {availableNextCursor && <Button variant="outline" disabled={moreBusy} onClick={() => setCursor({ scope: ordinaryScope, value: availableNextCursor })}>{moreBusy ? "Загрузка…" : "Показать ещё"}</Button>}
      </section>
    )}
    {desktop && portalReady && matchContent && createPortal(
      <PlayerBrowseMatchDialog onClose={dismissMatch}>{matchContent}</PlayerBrowseMatchDialog>, document.body,
    )}
    {liveRadar && directory.view.selected && <UnifiedPlayerPreview dialog onClose={() => directory.controller?.close()} />}
  </div></ConsumerShell>;
}
