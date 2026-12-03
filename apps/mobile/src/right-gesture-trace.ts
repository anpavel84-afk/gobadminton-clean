/** Temporary DEV fixture diagnostic. Fixed records only; no player or request data. */
const records = new Set([
  'ready', 'release:request', 'release:skip', 'release:vertical', 'release:none', 'release:stale', 'release:terminate',
  'reason:axis', 'reason:reverse', 'reason:travel', 'reason:velocity', 'reason:projection', 'reason:cancelled',
  'action:stale', 'action:blocked', 'action:flying', 'action:no_card', 'action:no_actor', 'action:unknown', 'action:sending',
  'action:no_self', 'action:reading', 'action:no_view', 'action:unavailable', 'action:eligible',
  'reserve:actor', 'reserve:inactive', 'reserve:background', 'reserve:command', 'reserve:match', 'reserve:episode',
  'reserve:selection', 'reserve:peer', 'reserve:view', 'reserve:self', 'reserve:quarantine', 'reserve:wire', 'reserve:reserved',
  'terminal:outgoing', 'terminal:mutual', 'terminal:refused', 'terminal:unknown', 'terminal:retired',
] as const);
type TraceRecord = typeof records extends Set<infer T> ? T : never;
type TraceConfig = { enabled: boolean; platform: string; origin: string; packageName: unknown; slug: unknown };
let active = false;
export function rightTrace(record: TraceRecord) {
  if (!active || !records.has(record)) return;
  try {
    const hook = (globalThis as typeof globalThis & {nativeLoggingHook?: (message: string, level: number) => void}).nativeLoggingHook;
    if (typeof hook === 'function') hook(`GB_RIGHT_TRACE|${record}`,1);
  } catch { /* Diagnostics must never affect gestures or requests. */ }
}
export function startRightTrace(config: TraceConfig) {
  active = config.enabled === true && config.platform === 'android' && config.origin === 'https://dev.gobadminton.ru' &&
    config.packageName === 'ru.gobadminton.mobile.dev' && config.slug === 'gobadminton-mobile-dev';
  rightTrace('ready');
  return () => {active = false;};
}
