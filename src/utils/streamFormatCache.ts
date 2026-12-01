import type { Channel } from '../types/iptv';

type ResolvedStreamFormat = Exclude<Channel['format'], 'unknown'>;

interface CacheEntry {
  format: ResolvedStreamFormat;
  isMpegTsVerified: boolean;
  ts: number;
}

const URL_CACHE_TTL_MS = 10 * 60 * 1000;
const HOST_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_URL_ENTRIES = 400;

const urlCache = new Map<string, CacheEntry>();
const hostPatternCache = new Map<string, CacheEntry>();

function buildHostPatternKey(url: string, sourceId?: string): string | null {
  try {
    const parsed = new URL(url.trim());
    const cleanPath = parsed.pathname.toLowerCase();
    const extMatch = cleanPath.match(/\.(m3u8|ts|mpd|mp4|mkv)$/);
    const ext = extMatch ? extMatch[1] : 'noext';
    return `${sourceId || 'global'}|${parsed.origin}|${ext}`;
  } catch {
    return null;
  }
}

export function getCachedStreamFormat(
  url: string,
  sourceId?: string,
): { format: ResolvedStreamFormat; isMpegTsVerified: boolean } | null {
  const now = Date.now();
  const cleanUrl = url.trim();
  const exact = urlCache.get(cleanUrl);
  if (exact) {
    if (now - exact.ts <= URL_CACHE_TTL_MS) {
      return { format: exact.format, isMpegTsVerified: exact.isMpegTsVerified };
    }
    urlCache.delete(cleanUrl);
  }

  const patternKey = buildHostPatternKey(cleanUrl, sourceId);
  if (patternKey) {
    const byHost = hostPatternCache.get(patternKey);
    if (byHost) {
      if (now - byHost.ts <= HOST_CACHE_TTL_MS) {
        return { format: byHost.format, isMpegTsVerified: byHost.isMpegTsVerified };
      }
      hostPatternCache.delete(patternKey);
    }
  }
  return null;
}

export function setCachedStreamFormat(
  url: string,
  format: Channel['format'],
  isMpegTsVerified: boolean,
  sourceId?: string,
): void {
  if (!url || format === 'unknown') return;
  const cleanUrl = url.trim();
  const entry: CacheEntry = {
    format,
    isMpegTsVerified,
    ts: Date.now(),
  };

  if (urlCache.size >= MAX_URL_ENTRIES) {
    const oldestKey = urlCache.keys().next().value;
    if (oldestKey) urlCache.delete(oldestKey);
  }
  urlCache.set(cleanUrl, entry);

  const patternKey = buildHostPatternKey(cleanUrl, sourceId);
  if (patternKey) {
    hostPatternCache.set(patternKey, entry);
  }
}

export function invalidateCachedStreamFormat(url: string, sourceId?: string): void {
  const cleanUrl = url.trim();
  urlCache.delete(cleanUrl);
  const patternKey = buildHostPatternKey(cleanUrl, sourceId);
  if (patternKey) {
    hostPatternCache.delete(patternKey);
  }
}
