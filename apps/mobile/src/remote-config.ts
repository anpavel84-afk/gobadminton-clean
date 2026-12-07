/** Public finite tuning only. Never an identity, URL, code or permission cache. */
export type InboxCountsPollMs = 15000 | 30000;
export type NativeConfig = { version: 1; messages: { inboxCountsPollMs: InboxCountsPollMs } };
export const DEFAULT_INBOX_COUNTS_POLL_MS = 15000;
export const NATIVE_CONFIG_CACHE_KEY = 'gobadminton.mobile.native-config.v1';
export const NATIVE_CONFIG_CACHE_TTL_MS = 3600000;
function row(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function parseNativeConfig(value: unknown): NativeConfig | null {
  const config = row(value), messages = row(config?.messages), interval = messages?.inboxCountsPollMs;
  return config?.version === 1 && (interval === 15000 || interval === 30000)
    ? { version: 1, messages: { inboxCountsPollMs: interval } } : null;
}
type PublicStore = { getItem: (key: string) => Promise<string | null>; setItem: (key: string, value: string) => Promise<void> };
/** Called once by the first authenticated inbox focus. Does not gate mount, auth or inbox reads. */
export async function readNativeConfig(args: {
  store: PublicStore; meta: () => Promise<{ nativeConfig?: NativeConfig }>; now: () => number;
  current: () => boolean; apply: (interval: InboxCountsPollMs) => void;
}): Promise<void> {
  let cachedUntil = 0;
  try {
    const raw = await args.store.getItem(NATIVE_CONFIG_CACHE_KEY);
    if (!args.current()) return;
    if (raw) {
      const cached = row(JSON.parse(raw)), config = parseNativeConfig(cached?.config), saved = cached?.savedAt;
      if (cached?.version === 1 && config && typeof saved === 'number' && Number.isSafeInteger(saved)
        && saved >= 0 && saved <= args.now() && args.now() - saved < NATIVE_CONFIG_CACHE_TTL_MS) {
        cachedUntil = saved + NATIVE_CONFIG_CACHE_TTL_MS;
        args.apply(config.messages.inboxCountsPollMs);
      }
    }
  } catch { /* Broken or unavailable public storage cannot delay inbox or auth. */ }
  if (!args.current()) return;
  if (!cachedUntil) args.apply(DEFAULT_INBOX_COUNTS_POLL_MS);
  try {
    const config = parseNativeConfig((await args.meta()).nativeConfig);
    if (!args.current()) return;
    if (!config) {
      if (args.now() >= cachedUntil) args.apply(DEFAULT_INBOX_COUNTS_POLL_MS);
      return;
    }
    args.apply(config.messages.inboxCountsPollMs);
    // Persist only the validated allowlist, never the meta response or unknown fields.
    await args.store.setItem(NATIVE_CONFIG_CACHE_KEY, JSON.stringify({ version: 1, savedAt: args.now(), config }));
  } catch {
    if (args.current() && args.now() >= cachedUntil) args.apply(DEFAULT_INBOX_COUNTS_POLL_MS);
  }
}
