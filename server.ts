import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createServer as createViteServer } from 'vite';
import { runSmartEpg, type SmartEpgChannelInput } from './src/server/smartEpg.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MAX_TEXT_BYTES = 45 * 1024 * 1024; // 45 MB cap for compressed/plain M3U/XMLTV
const MAX_DECOMPRESSED_BYTES = 120 * 1024 * 1024; // 120 MB cap after gunzip

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe80:')) return true;
    if (normalized.startsWith('::ffff:')) {
      return isPrivateIp(normalized.slice(7));
    }
    return false;
  }
  return true;
}

const DNS_CACHE_TTL_MS = 60_000;
const dnsCache = new Map<string, { expiresAt: number }>();

async function assertSafeExternalUrl(rawUrl: string, allowRtsp = false): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Neispravan format URL adrese.');
  }

  const allowedProtocols = allowRtsp
    ? ['http:', 'https:', 'rtsp:', 'rtsps:']
    : ['http:', 'https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      allowRtsp
        ? 'Dozvoljeni su samo http://, https://, rtsp:// i rtsps:// protokoli.'
        : 'Dozvoljeni su samo http:// i https:// protokoli.',
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Pristup lokalnim ili internim adresama nije dozvoljen.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Privatne ili loopback IP adrese nisu dozvoljene.');
    }
    return parsed;
  }

  const cachedDns = dnsCache.get(host);
  if (cachedDns && cachedDns.expiresAt > Date.now()) {
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Domena nije pronađena putem DNS-a.');
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error('Ciljana domena pokazuje na privatnu IP adresu.');
    }
  }
  if (dnsCache.size > 500) dnsCache.clear();
  dnsCache.set(host, { expiresAt: Date.now() + DNS_CACHE_TTL_MS });
  return parsed;
}

async function safeFetchWithMeta(
  targetUrl: string,
  init: RequestInit = {},
  maxRedirects = 3,
  timeoutMs = 15000,
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    const safeUrl = await assertSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(safeUrl.toString(), {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { response, finalUrl: safeUrl.toString() };
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }
      return { response, finalUrl: safeUrl.toString() };
    } finally {
      clearTimeout(timeoutId);
    }
  }
  throw new Error('Previše preusmjeravanja prilikom spajanja na poslužitelj.');
}

async function safeFetch(
  targetUrl: string,
  init: RequestInit = {},
  maxRedirects = 3,
  timeoutMs = 15000,
): Promise<Response> {
  const { response } = await safeFetchWithMeta(targetUrl, init, maxRedirects, timeoutMs);
  return response;
}

async function readTextWithLimit(response: Response, bodyTimeoutMs = 25000): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_TEXT_BYTES) {
    throw new Error('Odgovor poslužitelja prelazi ograničenje od 45 MB.');
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let arrayBuf: ArrayBuffer;
  try {
    arrayBuf = await Promise.race([
      response.arrayBuffer(),
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          try {
            void response.body?.cancel();
          } catch {
            // ignore cancel failure
          }
          reject(new Error('Prekoračeno vrijeme preuzimanja sadržaja s poslužitelja.'));
        }, bodyTimeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  const rawBuffer = Buffer.from(arrayBuf);
  if (rawBuffer.byteLength > MAX_TEXT_BYTES) {
    throw new Error('Odgovor poslužitelja prelazi ograničenje od 45 MB.');
  }
  const isGzip = rawBuffer.byteLength >= 2 && rawBuffer[0] === 0x1f && rawBuffer[1] === 0x8b;
  if (isGzip) {
    try {
      const unzipped = gunzipSync(rawBuffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
      return unzipped.toString('utf-8');
    } catch {
      throw new Error(
        'Raspakiravanje .xml.gz datoteke nije uspjelo ili raspakirani sadržaj prelazi 120 MB.',
      );
    }
  }
  return rawBuffer.toString('utf-8');
}

function detectFormat(
  url: string,
): 'm3u8' | 'ts' | 'dash' | 'rtsp' | 'mp4' | 'mkv' | 'unknown' {
  const lower = url.toLowerCase().trim();
  const clean = lower.split('?')[0];
  if (lower.startsWith('rtsp://') || lower.startsWith('rtsps://')) {
    return 'rtsp';
  }
  if (clean.endsWith('.mpd') || /[?&](?:type|output|format)=(?:mpd|dash)(?:&|$)/i.test(lower)) {
    return 'dash';
  }
  if (clean.endsWith('.m3u8') || /[?&](?:type|output|format)=m3u8(?:&|$)/i.test(lower)) {
    return 'm3u8';
  }
  if (clean.endsWith('.ts') || /[?&](?:type|output|format)=(?:ts|mpegts)(?:&|$)/i.test(lower)) {
    return 'ts';
  }
  if (clean.endsWith('.mp4')) return 'mp4';
  if (clean.endsWith('.mkv')) return 'mkv';
  return 'unknown';
}

function isSeriesStream(rawGroup: string | undefined, url?: string, channelName?: string): boolean {
  const grp = (rawGroup || '').trim();
  const name = (channelName || '').trim();
  const cleanUrl = (url || '').split('?')[0].toLowerCase();
  if (/\/series\//i.test(cleanUrl)) return true;
  if (/\b(serij|series|tv\s*shows?|axn|fox|star channel|sci-fi|syfy)\b/i.test(grp)) return true;
  if (/\bs\d{1,2}\s*e\d{1,2}\b/i.test(name)) return true;
  if (/\b(serij|series)\b/i.test(name)) return true;
  return false;
}

function isVodStream(rawGroup: string | undefined, url?: string, channelName?: string): boolean {
  if (isSeriesStream(rawGroup, url, channelName)) return false;
  const grp = (rawGroup || '').trim();
  const hay = `${grp} ${channelName || ''}`.toLowerCase();
  const cleanUrl = (url || '').split('?')[0].toLowerCase();
  if (/\b(vod|videoteka|filmoteka|on\s*demand)\b/i.test(grp)) return true;
  if (/\/(movie|movies|vod)\//i.test(cleanUrl)) return true;
  if (/\.(mp4|mkv|avi|mov)$/i.test(cleanUrl)) return true;
  if (/\bvod\b/i.test(hay) && !/\bvod\s*tv\b/i.test(hay)) return true;
  return false;
}

function detectContentType(
  rawGroup: string | undefined,
  url?: string,
  channelName?: string,
): 'live' | 'vod' | 'series' {
  if (isSeriesStream(rawGroup, url, channelName)) return 'series';
  if (isVodStream(rawGroup, url, channelName)) return 'vod';
  return 'live';
}

function normalizeChannelCategory(
  rawGroup: string | undefined,
  channelName: string,
  url?: string,
  forceVod = false,
  forceSeries = false,
): string {
  const grp = (rawGroup || '').trim();
  const hay = `${grp} ${channelName}`.toLowerCase();
  const series = forceSeries || isSeriesStream(grp, url, channelName);
  const vod = !series && (forceVod || isVodStream(grp, url, channelName));

  if (series) {
    if (/^(serij|vod\s*serij)/i.test(grp) && grp.length > 6) {
      return grp;
    }
    if (/\bvod\b/i.test(hay)) return 'VOD Serije';
    const genericSeries = new Set(['', 'serije', 'series', 'općenito', 'general', 'all']);
    if (grp && !genericSeries.has(grp.toLowerCase())) {
      return `Serije · ${grp}`;
    }
    return 'SERIJE';
  }

  if (vod) {
    if (/^vod\b/i.test(grp) && grp.length > 3) {
      return grp.replace(/^vod\b/i, 'VOD');
    }
    if (/\b(hrvatsk|doma[cć]|croat|ex-?yu|balkan)\b/i.test(hay)) return 'VOD Domaći';
    if (/\b(dokument|docu|nat geo|discovery|history)\b/i.test(hay)) return 'VOD Dokumentarni';
    if (/\b(djec|kids|crtani|animir|disney|pixar)\b/i.test(hay)) return 'VOD Djeca';
    const genericVod = new Set(['', 'vod', 'movies', 'movie', 'filmovi', 'općenito', 'general', 'all']);
    if (grp && !genericVod.has(grp.toLowerCase())) {
      return `VOD · ${grp}`;
    }
    return 'VOD Filmovi';
  }

  if (/\b(sport|arena|sportklub|sk\s*\d|eurosport|maxsport|dazn|espn|nba|nfl|ufc|f1|nogomet|football|tenis|fight|motorsport)\b/i.test(hay)) {
    return 'SPORT';
  }
  if (/\b(film|movie|cinema|kino|hbo|cinestar|cinemax|filmbox|pickbox|action|thriller|komedija|horor)\b/i.test(hay)) {
    return 'FILM';
  }
  if (
    /\b(hrvatska|croatia|hrt|nova tv|doma tv|rtl|n1 hr|cmc|sportska tv|sptv|kockica|klasik tv|z1|osjecka|jabuka)\b/i.test(hay) ||
    /(^|\s|\|)hr(\s|\||:|$)/i.test(grp)
  ) {
    return 'Hrvatska';
  }
  if (/\b(dokument|docu|discovery|nat geo|national geographic|history|viasat|animal planet|science|travel|tlc)\b/i.test(hay)) {
    return 'DOKUMENTARNI';
  }
  if (/\b(vijesti|news|info|cnn|bbc|euronews|al jazeera|bloomberg|cnbc)\b/i.test(hay)) {
    return 'VIJESTI';
  }
  if (/\b(djeca|kids|cartoon|nickelodeon|nick jr|minimax|disney|boomerang|baby|crtani)\b/i.test(hay)) {
    return 'DJECA';
  }
  if (/\b(glazba|music|mtv|vh1|mezzo|folk|hit)\b/i.test(hay)) {
    return 'GLAZBA';
  }

  const generic = new Set(['', 'općenito', 'general', 'undefined', 'uncategorized', 'all', 'live', 'tv', 'xtream uživo', 'stalker portal']);
  if (grp && !generic.has(grp.toLowerCase())) {
    return grp;
  }
  return 'Ostalo';
}

function parseM3uServer(rawText: string, sourceId: string) {
  const cleanText = rawText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);
  let detectedEpgUrl = '';
  const channels: Array<{
    id: string;
    sourceId: string;
    name: string;
    url: string;
    logo?: string;
    group: string;
    contentType: 'live' | 'vod' | 'series';
    tvgId?: string;
    tvgName?: string;
    format: 'm3u8' | 'ts' | 'dash' | 'rtsp' | 'mp4' | 'mkv' | 'unknown';
  }> = [];

  let currentMeta: {
    name?: string;
    logo?: string;
    group?: string;
    tvgId?: string;
    tvgName?: string;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTM3U')) {
      const epgMatch = line.match(/(?:url-tvg|x-tvg-url)=["']([^"']+)["']/i);
      if (epgMatch && epgMatch[1]) {
        const candidates = epgMatch[1]
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean);
        detectedEpgUrl =
          candidates.find((u) => /^https?:\/\//i.test(u)) || candidates[0] || '';
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const tvgIdMatch = line.match(/tvg-id=["']([^"']*)["']/i);
      const tvgNameMatch = line.match(/tvg-name=["']([^"']*)["']/i);
      const logoMatch = line.match(/tvg-logo=["']([^"']*)["']/i);
      const groupMatch = line.match(/group-title=["']([^"']*)["']/i);
      const commaIndex = line.lastIndexOf(',');
      const displayName = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : 'Nepoznat kanal';

      currentMeta = {
        name: displayName || tvgNameMatch?.[1] || 'Kanal',
        tvgId: tvgIdMatch?.[1]?.trim() || undefined,
        tvgName: tvgNameMatch?.[1]?.trim() || undefined,
        logo: logoMatch?.[1]?.trim() || undefined,
        group: groupMatch?.[1]?.trim() || 'Općenito',
      };
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (
      line.startsWith('http://') ||
      line.startsWith('https://') ||
      line.startsWith('rtsp://') ||
      line.startsWith('rtsps://')
    ) {
      const meta = currentMeta || { name: `Kanal ${channels.length + 1}`, group: 'Općenito' };
      const chName = meta.name || `Kanal ${channels.length + 1}`;
      const contentType = detectContentType(meta.group, line, chName);
      channels.push({
        id: `${sourceId}_ch_${channels.length + 1}`,
        sourceId,
        name: chName,
        url: line,
        logo: meta.logo,
        group: normalizeChannelCategory(
          meta.group,
          chName,
          line,
          contentType === 'vod',
          contentType === 'series',
        ),
        contentType,
        tvgId: meta.tvgId,
        tvgName: meta.tvgName,
        format: detectFormat(line),
      });
      currentMeta = null;
    }
  }

  return { channels, detectedEpgUrl };
}

function parseXmltvDate(raw: string): number {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}:?\d{2}|Z|UTC|GMT)?/i,
  );
  if (match) {
    const [, y, m, d, hh, mm, ss = '00', rawTz] = match;
    const isoBase = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    if (!rawTz || /^(Z|UTC|GMT)$/i.test(rawTz)) {
      return Date.parse(`${isoBase}Z`);
    }
    const cleanTz = rawTz.includes(':') ? rawTz : `${rawTz.slice(0, 3)}:${rawTz.slice(3)}`;
    return Date.parse(`${isoBase}${cleanTz}`);
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? NaN : parsed;
}

function decodeXmlEntities(text: string): string {
  const unwrapped = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return unwrapped
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function normalizeEpgHintKey(raw: string): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\.(hr|rs|srb|ba|bih|si|slo|mk|me|tv|com|net|org|eu|info)$/i, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(
      /^(?:hr|cro|hrvatska|srb|rs|bih|ba|slo|si|mk|mne|ex-yu|exyu|yu|eu|de|uk|us|it|vip|fhd|hd|uhd|4k)\s*[:|\-]+\s*/i,
      '',
    )
    .replace(/(\d)(?:f?hd|uhd|4k|8k|sd|hevc)\b/gi, '$1')
    .replace(/\b(?:hd|fhd|uhd|4k|8k|sd|hevc|h265|h264|vip|raw|50fps|60fps|backup|alt)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

function parseXmltvServer(xml: string, channelHints?: string[]) {
  const hintExact = new Set<string>();
  const hintNorm = new Set<string>();
  if (Array.isArray(channelHints)) {
    for (const h of channelHints) {
      if (typeof h !== 'string') continue;
      const lower = h.trim().toLowerCase();
      if (!lower) continue;
      hintExact.add(lower);
      const norm = normalizeEpgHintKey(lower);
      if (norm.length >= 2) hintNorm.add(norm);
    }
  }
  const hasHints = hintExact.size > 0 || hintNorm.size > 0;

  const channelNames = new Map<string, string>();
  const channelIcons = new Map<string, string>();
  const preferredChannelKeys = new Set<string>();
  const channelRegex = /<channel\s+[^>]*id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/channel>/gi;
  let chMatch: RegExpExecArray | null;
  while ((chMatch = channelRegex.exec(xml)) !== null) {
    const id = decodeXmlEntities(chMatch[1]);
    const idLower = id.toLowerCase();
    const dnRegex = /<display-name[^>]*>([\s\S]*?)<\/display-name>/gi;
    let dnMatch: RegExpExecArray | null;
    let firstDn = '';
    let matchedHint =
      hasHints && (hintExact.has(idLower) || hintNorm.has(normalizeEpgHintKey(idLower)));

    while ((dnMatch = dnRegex.exec(chMatch[2])) !== null) {
      const dn = decodeXmlEntities(dnMatch[1]);
      if (!dn) continue;
      if (!firstDn) firstDn = dn;
      if (hasHints && !matchedHint) {
        const dnLower = dn.toLowerCase();
        if (hintExact.has(dnLower) || hintNorm.has(normalizeEpgHintKey(dnLower))) {
          matchedHint = true;
        }
      }
    }
    if (firstDn && !channelNames.has(idLower)) {
      channelNames.set(idLower, firstDn);
    }
    const iconMatch = chMatch[2].match(/<icon[^>]*\bsrc=["']([^"']+)["'][^>]*>/i);
    if (iconMatch && iconMatch[1]) {
      const iconUrl = decodeXmlEntities(iconMatch[1]);
      if (/^https?:\/\//i.test(iconUrl) && !channelIcons.has(idLower)) {
        channelIcons.set(idLower, iconUrl);
      }
    }
    if (matchedHint) {
      preferredChannelKeys.add(idLower);
    }
  }

  type ParsedProg = {
    id: string;
    channelId: string;
    channelName?: string;
    channelIcon?: string;
    title: string;
    description?: string;
    category?: string;
    startMs: number;
    stopMs: number;
  };

  const matchedPrograms: ParsedProg[] = [];
  const fallbackPrograms: ParsedProg[] = [];

  const progRegex = /<programme\s+([^>]*)>([\s\S]*?)<\/programme>/gi;
  const now = Date.now();
  const staleCutoff = now - 4 * 60 * 60 * 1000;
  const futureCutoff = now + 48 * 60 * 60 * 1000;
  const fallbackFutureCutoff = now + 18 * 60 * 60 * 1000;
  const matchedPerChannel = new Map<string, number>();
  const fallbackPerChannel = new Map<string, number>();
  const MAX_MATCHED_PER_CHANNEL = 24;
  const MAX_MATCHED_TOTAL = 18000;
  const MAX_FALLBACK_PER_CHANNEL = hasHints ? 4 : 8;
  const MAX_FALLBACK_TOTAL = hasHints ? 3000 : 18000;

  let pMatch: RegExpExecArray | null;
  while ((pMatch = progRegex.exec(xml)) !== null) {
    if (
      (hasHints && matchedPrograms.length >= MAX_MATCHED_TOTAL && fallbackPrograms.length >= MAX_FALLBACK_TOTAL) ||
      (!hasHints && fallbackPrograms.length >= MAX_FALLBACK_TOTAL)
    ) {
      break;
    }

    const attrs = pMatch[1];
    const startAttr = attrs.match(/start=["']([^"']+)["']/i)?.[1];
    const stopAttr = attrs.match(/stop=["']([^"']+)["']/i)?.[1];
    const chanAttr = attrs.match(/channel=["']([^"']+)["']/i)?.[1];
    if (!startAttr || !chanAttr) continue;

    const startMs = parseXmltvDate(startAttr);
    if (Number.isNaN(startMs)) continue;
    let stopMs = stopAttr ? parseXmltvDate(stopAttr) : NaN;
    if (Number.isNaN(stopMs)) {
      stopMs = startMs + 60 * 60 * 1000;
    }
    if (stopMs < staleCutoff || startMs > futureCutoff) continue;

    const channelId = decodeXmlEntities(chanAttr);
    const chanKey = channelId.toLowerCase();
    const isPreferred =
      hasHints &&
      (preferredChannelKeys.has(chanKey) ||
        hintExact.has(chanKey) ||
        hintNorm.has(normalizeEpgHintKey(chanKey)));

    if (isPreferred) {
      if (matchedPrograms.length >= MAX_MATCHED_TOTAL) continue;
      const count = matchedPerChannel.get(chanKey) || 0;
      if (count >= MAX_MATCHED_PER_CHANNEL) continue;
      matchedPerChannel.set(chanKey, count + 1);
    } else {
      if (startMs > fallbackFutureCutoff) continue;
      if (fallbackPrograms.length >= MAX_FALLBACK_TOTAL) continue;
      const count = fallbackPerChannel.get(chanKey) || 0;
      if (count >= MAX_FALLBACK_PER_CHANNEL) continue;
      fallbackPerChannel.set(chanKey, count + 1);
    }

    const body = pMatch[2];
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = body.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i);
    const catMatch = body.match(/<category[^>]*>([\s\S]*?)<\/category>/i);
    const progIconMatch = body.match(/<icon[^>]*\bsrc=["']([^"']+)["'][^>]*>/i);
    const progIconRaw = progIconMatch?.[1] ? decodeXmlEntities(progIconMatch[1]) : undefined;
    const resolvedChannelIcon =
      (progIconRaw && /^https?:\/\//i.test(progIconRaw) ? progIconRaw : undefined) ||
      channelIcons.get(chanKey);

    const item: ParsedProg = {
      id: `epg_${matchedPrograms.length + fallbackPrograms.length + 1}`,
      channelId,
      channelName: channelNames.get(chanKey),
      channelIcon: resolvedChannelIcon,
      title: titleMatch ? decodeXmlEntities(titleMatch[1]) || 'Bez naslova' : 'Bez naslova',
      description: descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 260) || undefined : undefined,
      category: catMatch ? decodeXmlEntities(catMatch[1]) || undefined : undefined,
      startMs,
      stopMs,
    };

    if (isPreferred) {
      matchedPrograms.push(item);
    } else {
      fallbackPrograms.push(item);
    }
  }

  return hasHints ? [...matchedPrograms, ...fallbackPrograms] : fallbackPrograms;
}

interface PortalAccountInfo {
  expDateIso?: string;
  maxConnections?: number;
  activeConnections?: number;
  accountStatus?: string;
}

function parsePortalExpiryToIso(rawExp: unknown): string | undefined {
  if (rawExp === null) return 'unlimited';
  if (rawExp === undefined) return undefined;
  const text = String(rawExp).trim();
  if (!text) return undefined;
  if (text === '0' || /^(unlimited|never|lifetime|neograni|bez\s*ograni)/i.test(text)) {
    return 'unlimited';
  }
  if (/^0{4}-0{2}-0{2}/.test(text)) return undefined;
  if (/^\d+$/.test(text)) {
    const num = Number(text);
    if (!Number.isFinite(num) || num <= 0) return 'unlimited';
    const ms = num < 1e12 ? num * 1000 : num;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const euMatch = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (euMatch) {
    const [, dd, mm, yyyy, hh = '23', min = '59'] = euMatch;
    const d = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min)));
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  return undefined;
}

function extractPortalCredentialsFromUrl(rawUrl: string): {
  baseUrl: string;
  username?: string;
  password?: string;
} | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const pathname = parsed.pathname.replace(/\/+$/, '');
    const baseDir = pathname.replace(/\/(?:get\.php|player_api\.php|xmltv\.php|playlist\.m3u8?)$/i, '');
    const baseUrl = `${parsed.origin}${baseDir}`.replace(/\/+$/, '');

    const qUser = parsed.searchParams.get('username')?.trim();
    const qPass = parsed.searchParams.get('password')?.trim();
    if (qUser && qPass) {
      return { baseUrl, username: qUser, password: qPass };
    }

    const pathMatch = pathname.match(/^(.*?)\/(?:live|movie|series|playlist|get)\/([^/]+)\/([^/]+)/i);
    if (pathMatch) {
      const prefix = pathMatch[1] || '';
      return {
        baseUrl: `${parsed.origin}${prefix}`.replace(/\/+$/, ''),
        username: decodeURIComponent(pathMatch[2]),
        password: decodeURIComponent(pathMatch[3]),
      };
    }

    return { baseUrl };
  } catch {
    return null;
  }
}

function buildXmltvPlusUrl(
  portalOrM3uUrl: string,
  username?: string,
  password?: string,
): string | undefined {
  const creds = extractPortalCredentialsFromUrl(portalOrM3uUrl);
  if (!creds) return undefined;
  const user = (username || creds.username || '').trim();
  const pass = (password || creds.password || '').trim();
  if (!user || !pass) return undefined;
  return `${creds.baseUrl}/xmltv.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}&type=xml_plus`;
}

function extractXtreamAccountInfo(userInfo?: Record<string, unknown>): PortalAccountInfo | undefined {
  if (!userInfo || typeof userInfo !== 'object') return undefined;
  const expDateIso = parsePortalExpiryToIso(userInfo.exp_date);
  const rawMax = userInfo.max_connections;
  const parsedMax = rawMax !== undefined && rawMax !== null && rawMax !== '' ? Number(rawMax) : NaN;
  const rawActive = userInfo.active_cons;
  const parsedActive =
    rawActive !== undefined && rawActive !== null && rawActive !== '' ? Number(rawActive) : NaN;
  const accountStatus = userInfo.status ? String(userInfo.status) : undefined;
  return {
    expDateIso,
    maxConnections: Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax : undefined,
    activeConnections: Number.isFinite(parsedActive) && parsedActive >= 0 ? parsedActive : undefined,
    accountStatus,
  };
}

async function startServer() {
  const app = express();
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Range, x-session-token',
    );
    res.header('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.header(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Range, Content-Length, Content-Type',
    );
    if (req.method === 'OPTIONS') {
      res.sendStatus(200);
      return;
    }
    next();
  });
  app.use(express.json({ limit: '25mb' }));

  // Fetch & parse remote M3U / M3U8 playlist
  app.post('/api/iptv/fetch-m3u', async (req, res) => {
    try {
      const { url, sourceId } = req.body as { url?: string; sourceId?: string };
      if (!url || typeof url !== 'string') {
        res.status(400).json({ error: 'URL adresa liste je obavezna.' });
        return;
      }
      const creds = extractPortalCredentialsFromUrl(url);
      const xmlPlusEpgUrl = buildXmltvPlusUrl(url);

      const m3uPromise = safeFetch(
        url,
        {
          headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
        },
        3,
        30000,
      );

      const xtreamInfoPromise =
        creds?.username && creds?.password
          ? safeFetch(
              `${creds.baseUrl}/player_api.php?username=${encodeURIComponent(
                creds.username,
              )}&password=${encodeURIComponent(creds.password)}`,
              { headers: { 'User-Agent': 'Wizard-IPTV/1.0' } },
            )
              .then(async (r) => (r.ok ? ((await r.json()) as { user_info?: Record<string, unknown> }) : null))
              .catch(() => null)
          : Promise.resolve(null);

      const [response, xtreamMeta] = await Promise.all([m3uPromise, xtreamInfoPromise]);
      if (!response.ok) {
        res.status(502).json({ error: `Poslužitelj je vratio status ${response.status}.` });
        return;
      }
      const text = await readTextWithLimit(response);
      const parsed = parseM3uServer(text, sourceId || 'm3u_remote');
      const accountInfo = extractXtreamAccountInfo(xtreamMeta?.user_info);

      res.json({
        channels: parsed.channels,
        detectedEpgUrl: xmlPlusEpgUrl || parsed.detectedEpgUrl,
        accountInfo,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Greška pri dohvaćanju M3U liste.',
      });
    }
  });

  // Xtream Codes API (player_api.php) connector
  app.post('/api/iptv/xtream', async (req, res) => {
    try {
      const { serverUrl, username, password, sourceId } = req.body as {
        serverUrl?: string;
        username?: string;
        password?: string;
        sourceId?: string;
      };
      if (!serverUrl || !username || !password) {
        res.status(400).json({ error: 'Poslužitelj, korisničko ime i lozinka su obavezni.' });
        return;
      }
      const base = serverUrl.trim().replace(/\/+$/, '');
      const authUrl = new URL(`${base}/player_api.php`);
      authUrl.searchParams.set('username', username.trim());
      authUrl.searchParams.set('password', password.trim());

      const authRes = await safeFetch(authUrl.toString(), {
        headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
      });
      if (!authRes.ok) {
        res.status(502).json({ error: `Xtream API greška: HTTP ${authRes.status}` });
        return;
      }
      const authJson = (await authRes.json()) as {
        user_info?: Record<string, unknown> & {
          auth?: number;
          status?: string;
          exp_date?: string | number | null;
          max_connections?: string | number;
          active_cons?: string | number;
        };
      };
      if (!authJson.user_info || Number(authJson.user_info.auth) === 0) {
        res.status(401).json({ error: 'Neispravni Xtream Codes pristupni podaci.' });
        return;
      }

      const catUrl = new URL(`${base}/player_api.php`);
      catUrl.searchParams.set('username', username.trim());
      catUrl.searchParams.set('password', password.trim());
      catUrl.searchParams.set('action', 'get_live_categories');

      const streamsUrl = new URL(`${base}/player_api.php`);
      streamsUrl.searchParams.set('username', username.trim());
      streamsUrl.searchParams.set('password', password.trim());
      streamsUrl.searchParams.set('action', 'get_live_streams');

      const vodCatUrl = new URL(`${base}/player_api.php`);
      vodCatUrl.searchParams.set('username', username.trim());
      vodCatUrl.searchParams.set('password', password.trim());
      vodCatUrl.searchParams.set('action', 'get_vod_categories');

      const vodStreamsUrl = new URL(`${base}/player_api.php`);
      vodStreamsUrl.searchParams.set('username', username.trim());
      vodStreamsUrl.searchParams.set('password', password.trim());
      vodStreamsUrl.searchParams.set('action', 'get_vod_streams');

      const seriesCatUrl = new URL(`${base}/player_api.php`);
      seriesCatUrl.searchParams.set('username', username.trim());
      seriesCatUrl.searchParams.set('password', password.trim());
      seriesCatUrl.searchParams.set('action', 'get_series_categories');

      const seriesListUrl = new URL(`${base}/player_api.php`);
      seriesListUrl.searchParams.set('username', username.trim());
      seriesListUrl.searchParams.set('password', password.trim());
      seriesListUrl.searchParams.set('action', 'get_series');

      const [catRes, streamsRes, vodCatRes, vodStreamsRes, seriesCatRes, seriesListRes] =
        await Promise.all([
          safeFetch(catUrl.toString()),
          safeFetch(streamsUrl.toString()),
          safeFetch(vodCatUrl.toString()).catch(() => null),
          safeFetch(vodStreamsUrl.toString()).catch(() => null),
          safeFetch(seriesCatUrl.toString()).catch(() => null),
          safeFetch(seriesListUrl.toString()).catch(() => null),
        ]);

      const categories = catRes.ok
        ? ((await catRes.json()) as Array<{ category_id: string; category_name: string }>)
        : [];
      const categoryMap = new Map<string, string>();
      if (Array.isArray(categories)) {
        for (const cat of categories) {
          categoryMap.set(String(cat.category_id), cat.category_name);
        }
      }

      const vodCategories =
        vodCatRes && vodCatRes.ok
          ? ((await vodCatRes.json().catch(() => [])) as Array<{
              category_id: string;
              category_name: string;
            }>)
          : [];
      const vodCategoryMap = new Map<string, string>();
      if (Array.isArray(vodCategories)) {
        for (const cat of vodCategories) {
          vodCategoryMap.set(String(cat.category_id), cat.category_name);
        }
      }

      const seriesCategories =
        seriesCatRes && seriesCatRes.ok
          ? ((await seriesCatRes.json().catch(() => [])) as Array<{
              category_id: string;
              category_name: string;
            }>)
          : [];
      const seriesCategoryMap = new Map<string, string>();
      if (Array.isArray(seriesCategories)) {
        for (const cat of seriesCategories) {
          seriesCategoryMap.set(String(cat.category_id), cat.category_name);
        }
      }

      const rawStreams = streamsRes.ok
        ? ((await streamsRes.json()) as Array<{
            stream_id: number;
            name: string;
            stream_icon?: string;
            epg_channel_id?: string;
            category_id?: string;
          }>)
        : [];

      const rawVodStreams =
        vodStreamsRes && vodStreamsRes.ok
          ? ((await vodStreamsRes.json().catch(() => [])) as Array<{
              stream_id: number;
              name: string;
              stream_icon?: string;
              category_id?: string;
              container_extension?: string;
              rating?: string | number;
              rating_5based?: number;
              added?: string;
              plot?: string;
              cast?: string;
              director?: string;
              genre?: string;
              releaseDate?: string;
            }>)
          : [];

      const rawSeries =
        seriesListRes && seriesListRes.ok
          ? ((await seriesListRes.json().catch(() => [])) as Array<{
              series_id: number | string;
              name: string;
              cover?: string;
              category_id?: string;
              plot?: string;
              cast?: string;
              director?: string;
              genre?: string;
              releaseDate?: string;
              rating?: string | number;
            }>)
          : [];

      const sid = sourceId || 'xtream_1';
      const encodedUser = encodeURIComponent(username.trim());
      const encodedPass = encodeURIComponent(password.trim());

      const liveChannels = Array.isArray(rawStreams)
        ? rawStreams.slice(0, 1500).map((s, idx) => {
            const url = `${base}/live/${encodedUser}/${encodedPass}/${s.stream_id}.m3u8`;
            const rawCat = categoryMap.get(String(s.category_id ?? ''));
            const contentType = detectContentType(rawCat, url, s.name || '');
            return {
              id: `${sid}_xt_${s.stream_id ?? idx}`,
              sourceId: sid,
              name: s.name || `Kanal ${idx + 1}`,
              url,
              logo: s.stream_icon || undefined,
              group: normalizeChannelCategory(
                rawCat,
                s.name || '',
                url,
                contentType === 'vod',
                contentType === 'series',
              ),
              contentType,
              tvgId: s.epg_channel_id || undefined,
              format: 'm3u8' as const,
            };
          })
        : [];

      const vodChannels = Array.isArray(rawVodStreams)
        ? rawVodStreams.slice(0, 1000).map((s, idx) => {
            const ext = (s.container_extension || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
            const url = `${base}/movie/${encodedUser}/${encodedPass}/${s.stream_id}.${ext}`;
            const yearMatch = (s.releaseDate || '').match(/\b(19\d{2}|20\d{2})\b/);
            return {
              id: `${sid}_vod_${s.stream_id ?? idx}`,
              sourceId: sid,
              name: s.name || `VOD Naslov ${idx + 1}`,
              url,
              logo: s.stream_icon || undefined,
              group: normalizeChannelCategory(
                vodCategoryMap.get(String(s.category_id ?? '')),
                s.name || '',
                url,
                true,
                false,
              ),
              contentType: 'vod' as const,
              format: detectFormat(url),
              plot: s.plot || undefined,
              year: yearMatch ? yearMatch[1] : undefined,
              rating: s.rating ? String(s.rating) : undefined,
              genre: s.genre || undefined,
              cast: s.cast || undefined,
              director: s.director || undefined,
            };
          })
        : [];

      const seriesChannels = Array.isArray(rawSeries)
        ? rawSeries.slice(0, 800).map((s, idx) => {
            const yearMatch = (s.releaseDate || '').match(/\b(19\d{2}|20\d{2})\b/);
            return {
              id: `${sid}_ser_${s.series_id ?? idx}`,
              sourceId: sid,
              name: s.name || `Serija ${idx + 1}`,
              url: '',
              logo: s.cover || undefined,
              group: normalizeChannelCategory(
                seriesCategoryMap.get(String(s.category_id ?? '')),
                s.name || '',
                '',
                false,
                true,
              ),
              contentType: 'series' as const,
              format: 'mp4' as const,
              plot: s.plot || undefined,
              year: yearMatch ? yearMatch[1] : undefined,
              rating: s.rating ? String(s.rating) : undefined,
              genre: s.genre || undefined,
              cast: s.cast || undefined,
              director: s.director || undefined,
              seriesMeta: {
                serverUrl: base,
                username: username.trim(),
                password: password.trim(),
                seriesId: String(s.series_id ?? ''),
              },
            };
          })
        : [];

      const channels = [...liveChannels, ...vodChannels, ...seriesChannels];
      const epgUrl =
        buildXmltvPlusUrl(base, username.trim(), password.trim()) ||
        `${base}/xmltv.php?username=${encodedUser}&password=${encodedPass}&type=xml_plus`;
      const accountInfo = extractXtreamAccountInfo(authJson.user_info);

      res.json({
        userInfo: authJson.user_info,
        accountInfo,
        channels,
        epgUrl,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Spajanje na Xtream API nije uspjelo.',
      });
    }
  });

  async function parseStalkerJson<T>(res: Response): Promise<{ data: T | null; rawPreview: string }> {
    try {
      const text = await res.text();
      const cleaned = text.replace(/^\uFEFF/, '').trim();
      if (!cleaned) return { data: null, rawPreview: '' };
      try {
        return { data: JSON.parse(cleaned) as T, rawPreview: cleaned.slice(0, 140) };
      } catch {
        return { data: null, rawPreview: cleaned.slice(0, 140) };
      }
    } catch {
      return { data: null, rawPreview: '' };
    }
  }

  function buildStalkerCandidateEndpoints(rawPortalUrl: string): string[] {
    const trimmed = rawPortalUrl.trim().replace(/\/+$/, '');
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const parsed = new URL(withScheme);
    const origin = parsed.origin;
    const pathNoSlash = parsed.pathname.replace(/\/+$/, '');
    const candidates: string[] = [];
    const push = (u: string) => {
      if (u && !candidates.includes(u)) candidates.push(u);
    };

    const lowerPath = pathNoSlash.toLowerCase();
    if (lowerPath.endsWith('.php')) {
      push(`${origin}${pathNoSlash}`);
    }
    const basePath = pathNoSlash.replace(/\/[^/]*\.php$/i, '').replace(/\/c$/i, '');
    if (lowerPath.endsWith('/c') || lowerPath.endsWith('/c/portal.php')) {
      push(`${origin}${basePath}/server/load.php`);
      push(`${origin}${basePath}/portal.php`);
      push(`${origin}${basePath}/c/portal.php`);
    } else if (!lowerPath.endsWith('.php')) {
      push(`${origin}${pathNoSlash}/portal.php`);
      push(`${origin}${pathNoSlash}/server/load.php`);
      if (!lowerPath.includes('stalker_portal')) {
        push(`${origin}${pathNoSlash}/stalker_portal/server/load.php`);
        push(`${origin}${pathNoSlash}/stalker_portal/portal.php`);
      }
    }
    push(`${origin}/portal.php`);
    push(`${origin}/server/load.php`);
    push(`${origin}/stalker_portal/server/load.php`);
    return candidates.slice(0, 6);
  }

  // Stalker Portal (portal.php / server/load.php) connector with MAC authentication
  app.post('/api/iptv/stalker', async (req, res) => {
    try {
      const { portalUrl, macAddress, sourceId } = req.body as {
        portalUrl?: string;
        macAddress?: string;
        sourceId?: string;
      };
      if (!portalUrl || !macAddress) {
        res.status(400).json({ error: 'URL portala i MAC adresa su obavezni.' });
        return;
      }
      const cleanMac = macAddress.trim().toUpperCase();
      if (!/^([0-9A-Z]{2}:){5}[0-9A-Z]{2}$/.test(cleanMac)) {
        res.status(400).json({ error: 'Neispravan format MAC adrese (npr. ZW:IZ:A1:XX:XX:XX).' });
        return;
      }

      const normalized = portalUrl.trim().replace(/\/+$/, '');
      const candidates = buildStalkerCandidateEndpoints(normalized);
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
        Cookie: `mac=${encodeURIComponent(cleanMac)}; stb_lang=en; timezone=Europe/Zagreb`,
        'X-User-Agent': 'Model: MAG250; Link: WiFi',
        Accept: '*/*',
        Referer: `${normalized}/`,
      };

      let endpoint = candidates[0];
      let token: string | undefined;
      let lastHttpStatus: number | null = null;
      let sawHtmlResponse = false;
      let lastFetchError: string | null = null;

      for (const candidate of candidates) {
        const handshakeUrl = `${candidate}?type=stb&action=handshake&token=&prehash=0&JsHttpRequest=1-xml`;
        try {
          const hsRes = await safeFetch(handshakeUrl, { headers }, 3, 8000);
          lastHttpStatus = hsRes.status;
          if (!hsRes.ok) continue;
          const parsed = await parseStalkerJson<{ js?: { token?: string } }>(hsRes);
          if (parsed.data?.js && typeof parsed.data.js === 'object' && parsed.data.js.token) {
            endpoint = candidate;
            token = String(parsed.data.js.token);
            break;
          }
          if (parsed.rawPreview.startsWith('<')) {
            sawHtmlResponse = true;
          }
        } catch (err) {
          lastFetchError = err instanceof Error ? err.message : null;
        }
      }

      if (!token) {
        if (sawHtmlResponse) {
          res.status(502).json({
            error:
              'Stalker portal je vratio HTML stranicu umjesto API odgovora. Provjerite točan URL portala (npr. .../portal.php ili .../c/) i je li MAC adresa aktivna.',
          });
          return;
        }
        if (lastHttpStatus && lastHttpStatus >= 400) {
          res.status(502).json({
            error: `Stalker handshake neuspješan (HTTP ${lastHttpStatus}). Provjerite URL portala ili MAC adresu.`,
          });
          return;
        }
        res.status(401).json({
          error:
            lastFetchError ||
            'Stalker portal nije izdao token za ovu MAC adresu (provjerite URL portala i aktivnost MAC adrese).',
        });
        return;
      }

      const authHeaders = { ...headers, Authorization: `Bearer ${token}` };
      const listUrl = `${endpoint}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`;
      const genresUrl = `${endpoint}?type=itv&action=get_genres&JsHttpRequest=1-xml`;
      const vodCatsUrl = `${endpoint}?type=vod&action=get_categories&JsHttpRequest=1-xml`;
      const vodListUrl = `${endpoint}?type=vod&action=get_ordered_list&p=1&JsHttpRequest=1-xml`;
      const profileUrl = `${endpoint}?type=stb&action=get_profile&JsHttpRequest=1-xml`;
      const accountInfoUrl = `${endpoint}?type=account_info&action=get_main_info&JsHttpRequest=1-xml`;
      const epgInfoUrl = `${endpoint}?type=itv&action=get_epg_info&period=8&JsHttpRequest=1-xml`;

      const [listRes, genresRes, vodCatsRes, vodListRes, profileRes, accountInfoRes, epgInfoRes] =
        await Promise.all([
          safeFetch(listUrl, { headers: authHeaders }, 3, 12000).catch(() => null),
          safeFetch(genresUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
          safeFetch(vodCatsUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
          safeFetch(vodListUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
          safeFetch(profileUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
          safeFetch(accountInfoUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
          safeFetch(epgInfoUrl, { headers: authHeaders }, 3, 8000).catch(() => null),
        ]);

      type StalkerChannelRaw = {
        id: string | number;
        name: string;
        cmd: string;
        logo?: string;
        tv_genre_id?: string | number;
        genre_id?: string | number;
        category_id?: string | number;
        genre_name?: string;
        category_name?: string;
        xmltv_id?: string;
        _resolvedGenreTitle?: string;
      };

      type StalkerCatRaw = { id?: string | number; title?: string; name?: string };
      const genreMap = new Map<string, string>();
      const genreList: Array<{ id: string; title: string }> = [];
      if (genresRes && genresRes.ok) {
        const gJson =
          (
            await parseStalkerJson<{
              js?:
                | StalkerCatRaw[]
                | { data?: StalkerCatRaw[] }
                | Record<string, StalkerCatRaw>;
            }>(genresRes)
          ).data || {};
        const gArr: StalkerCatRaw[] = Array.isArray(gJson.js)
          ? gJson.js
          : gJson.js && typeof gJson.js === 'object' && Array.isArray((gJson.js as { data?: StalkerCatRaw[] }).data)
            ? (gJson.js as { data: StalkerCatRaw[] }).data
            : gJson.js && typeof gJson.js === 'object'
              ? Object.values(gJson.js as Record<string, StalkerCatRaw>).filter(
                  (v): v is StalkerCatRaw => Boolean(v && typeof v === 'object'),
                )
              : [];
        for (const g of gArr) {
          const gid = String(g.id ?? '').trim();
          const gtitle = String(g.title || g.name || '').trim();
          if (!gid || !gtitle) continue;
          genreMap.set(gid, gtitle);
          if (gid !== '*' && gid.toLowerCase() !== 'all') {
            genreList.push({ id: gid, title: gtitle });
          }
        }
      }

      const vodCatMap = new Map<string, string>();
      if (vodCatsRes && vodCatsRes.ok) {
        const vcJson =
          (
            await parseStalkerJson<{
              js?: StalkerCatRaw[] | { data?: StalkerCatRaw[] };
            }>(vodCatsRes)
          ).data || {};
        const vcArr = Array.isArray(vcJson.js)
          ? vcJson.js
          : Array.isArray(vcJson.js?.data)
            ? vcJson.js.data
            : [];
        for (const c of vcArr) {
          const cid = String(c.id ?? '').trim();
          const ctitle = String(c.title || c.name || '').trim();
          if (cid && ctitle) vodCatMap.set(cid, ctitle);
        }
      }

      let rawData: StalkerChannelRaw[] = [];
      if (listRes && listRes.ok) {
        const parsedList = await parseStalkerJson<{
          js?: StalkerChannelRaw[] | { data?: StalkerChannelRaw[] };
        }>(listRes);
        if (Array.isArray(parsedList.data?.js)) {
          rawData = parsedList.data.js;
        } else if (parsedList.data?.js && Array.isArray(parsedList.data.js.data)) {
          rawData = parsedList.data.js.data;
        }
      }

      const distinctRawGenres = new Set(
        rawData
          .map((it) => String(it.tv_genre_id ?? it.genre_id ?? it.category_id ?? '').trim())
          .filter(Boolean),
      );
      const shouldFetchByGenre =
        rawData.length === 0 ||
        (genreList.length > 1 && (rawData.length <= 50 || distinctRawGenres.size <= 1));

      // If get_all_channels returned empty, a single page, or only the first group while multiple genres exist,
      // fetch across all genres / pages using get_ordered_list so every group is loaded.
      if (shouldFetchByGenre) {
        const collected: StalkerChannelRaw[] = [];
        const seenKeys = new Set<string>();
        const pushChannel = (item: StalkerChannelRaw, genreTitle?: string) => {
          const key = `${String(item.id ?? '')}::${String(item.cmd ?? item.name ?? '')}`;
          if (seenKeys.has(key)) return;
          seenKeys.add(key);
          collected.push(
            genreTitle && !item._resolvedGenreTitle
              ? { ...item, _resolvedGenreTitle: genreTitle }
              : item,
          );
        };
        for (const existing of rawData) {
          pushChannel(existing);
        }

        const fetchOrderedPage = async (genreId: string, page: number) => {
          const url = `${endpoint}?type=itv&action=get_ordered_list&genre=${encodeURIComponent(genreId)}&force_ch_link_check=&fav=0&sortby=number&p=${page}&JsHttpRequest=1-xml`;
          const r = await safeFetch(url, { headers: authHeaders }, 3, 7000).catch(() => null);
          if (!r || !r.ok) return null;
          const parsed = await parseStalkerJson<{
            js?:
              | StalkerChannelRaw[]
              | {
                  data?: StalkerChannelRaw[];
                  total_items?: number | string;
                  max_page_items?: number | string;
                };
          }>(r);
          if (!parsed.data?.js) return null;
          if (Array.isArray(parsed.data.js)) {
            return { items: parsed.data.js, totalItems: parsed.data.js.length, pageSize: parsed.data.js.length };
          }
          const items = Array.isArray(parsed.data.js.data) ? parsed.data.js.data : [];
          return {
            items,
            totalItems: Number(parsed.data.js.total_items) || items.length,
            pageSize: Number(parsed.data.js.max_page_items) || items.length || 14,
          };
        };

        const deadlineMs = Date.now() + 18000;
        if (genreList.length > 0) {
          const genresToFetch = genreList.slice(0, 80);
          for (let i = 0; i < genresToFetch.length && Date.now() < deadlineMs; i += 6) {
            const batch = genresToFetch.slice(i, i + 6);
            const firstPages = await Promise.all(
              batch.map(async (g) => ({ g, page1: await fetchOrderedPage(g.id, 1) })),
            );
            const extraTasks: Array<{ g: { id: string; title: string }; page: number }> = [];
            for (const { g, page1 } of firstPages) {
              if (!page1) continue;
              for (const it of page1.items) pushChannel(it, g.title);
              const totalPages = Math.min(
                12,
                Math.ceil(page1.totalItems / Math.max(1, page1.pageSize)),
              );
              for (let p = 2; p <= totalPages; p += 1) {
                extraTasks.push({ g, page: p });
              }
            }
            for (let j = 0; j < extraTasks.length && Date.now() < deadlineMs; j += 6) {
              const extraBatch = extraTasks.slice(j, j + 6);
              const resPages = await Promise.all(
                extraBatch.map(async (t) => ({
                  g: t.g,
                  res: await fetchOrderedPage(t.g.id, t.page),
                })),
              );
              for (const { g, res: pageRes } of resPages) {
                if (!pageRes) continue;
                for (const it of pageRes.items) pushChannel(it, g.title);
              }
            }
          }
        }

        if (collected.length === 0) {
          const p1 = await fetchOrderedPage('*', 1);
          if (p1) {
            for (const it of p1.items) pushChannel(it);
            const totalPages = Math.min(
              35,
              Math.ceil(p1.totalItems / Math.max(1, p1.pageSize)),
            );
            for (let p = 2; p <= totalPages && Date.now() < deadlineMs; p += 6) {
              const pagesBatch = Array.from(
                { length: Math.min(6, totalPages - p + 1) },
                (_, idx) => p + idx,
              );
              const batchRes = await Promise.all(
                pagesBatch.map((pg) => fetchOrderedPage('*', pg)),
              );
              for (const pageRes of batchRes) {
                if (!pageRes) continue;
                for (const it of pageRes.items) pushChannel(it);
              }
            }
          }
        }

        if (collected.length > rawData.length) {
          rawData = collected;
        }
      }

      if (rawData.length === 0 && (!listRes || !listRes.ok)) {
        res.status(502).json({
          error: `Dohvaćanje Stalker kanala nije uspjelo${listRes ? ` (HTTP ${listRes.status})` : ''}.`,
        });
        return;
      }

      let stalkerAccountInfo: PortalAccountInfo | undefined;
      const profileJson =
        profileRes && profileRes.ok
          ? (await parseStalkerJson<{ js?: Record<string, unknown> }>(profileRes)).data || {}
          : {};
      const acctJson =
        accountInfoRes && accountInfoRes.ok
          ? (await parseStalkerJson<{ js?: Record<string, unknown> }>(accountInfoRes)).data || {}
          : {};
      const mergedJs: Record<string, unknown> = {
        ...(profileJson.js && typeof profileJson.js === 'object' ? profileJson.js : {}),
        ...(acctJson.js && typeof acctJson.js === 'object' ? acctJson.js : {}),
      };
      const rawStalkerExp =
        mergedJs.expire_billing_date ??
        mergedJs.end_date ??
        mergedJs.expire_date ??
        mergedJs.exp_date ??
        mergedJs.tariff_expired_date;
      const rawStalkerMax =
        mergedJs.max_connections ??
        mergedJs.limit_connections ??
        mergedJs.allowed_connections ??
        mergedJs.max_online;
      const parsedStalkerMax =
        rawStalkerMax !== undefined && rawStalkerMax !== null && rawStalkerMax !== ''
          ? Number(rawStalkerMax)
          : 1;
      const parsedStalkerStatus =
        mergedJs.status === 1 || mergedJs.status === '1' || String(mergedJs.status).toLowerCase() === 'active'
          ? 'Active'
          : mergedJs.status !== undefined
            ? String(mergedJs.status)
            : undefined;
      stalkerAccountInfo = {
        expDateIso: parsePortalExpiryToIso(rawStalkerExp),
        maxConnections:
          Number.isFinite(parsedStalkerMax) && parsedStalkerMax >= 0 ? parsedStalkerMax : 1,
        accountStatus: parsedStalkerStatus,
      };

      const sid = sourceId || 'stalker_1';
      let portalOrigin = '';
      try {
        portalOrigin = new URL(endpoint).origin;
      } catch {
        portalOrigin = '';
      }
      const resolveStalkerLogo = (rawLogo?: string): string | undefined => {
        const trimmed = (rawLogo || '').trim();
        if (!trimmed) return undefined;
        if (/^https?:\/\//i.test(trimmed)) return trimmed;
        if (!portalOrigin) return undefined;
        if (trimmed.startsWith('/')) return `${portalOrigin}${trimmed}`;
        return `${portalOrigin}/stalker_portal/misc/logos/320/${trimmed.replace(/^\.\//, '')}`;
      };

      const cleanStalkerCmd = (raw?: string): string =>
        (raw || '').replace(/^(?:ffmpeg|ffrt\d*|auto)\s+/i, '').trim();

      const liveChannels = rawData.slice(0, 6000).map((item, idx) => {
        const cleanCmd = cleanStalkerCmd(item.cmd);
        const genreKey = String(item.tv_genre_id ?? item.genre_id ?? item.category_id ?? '').trim();
        const rawGenre =
          item._resolvedGenreTitle ||
          (genreKey ? genreMap.get(genreKey) : undefined) ||
          item.genre_name ||
          item.category_name;
        return {
          id: `${sid}_st_${item.id ?? idx}_${idx}`,
          sourceId: sid,
          name: item.name || `Stalker Kanal ${idx + 1}`,
          url: cleanCmd,
          logo: resolveStalkerLogo(item.logo),
          group: normalizeChannelCategory(rawGenre, item.name || '', cleanCmd, false),
          contentType: 'live' as const,
          tvgId: item.xmltv_id || String(item.id),
          format: detectFormat(cleanCmd),
        };
      });

      const vodChannels: Array<{
        id: string;
        sourceId: string;
        name: string;
        url: string;
        logo: string | undefined;
        group: string;
        contentType: 'live' | 'vod' | 'series';
        tvgId: string | undefined;
        format: ReturnType<typeof detectFormat>;
      }> = [];
      if (vodListRes && vodListRes.ok) {
        const vodJson =
          (
            await parseStalkerJson<{
              js?: {
                data?: Array<{
                  id: string | number;
                  name: string;
                  cmd?: string;
                  screenshot_uri?: string;
                  category_id?: string;
                }>;
              };
            }>(vodListRes)
          ).data || {};
        const rawVod = vodJson.js?.data || [];
        rawVod.slice(0, 500).forEach((item, idx) => {
          const cleanCmd = cleanStalkerCmd(item.cmd);
          if (!cleanCmd) return;
          const rawCat = vodCatMap.get(String(item.category_id ?? ''));
          const isSer = isSeriesStream(rawCat, cleanCmd, item.name || '');
          vodChannels.push({
            id: `${sid}_st_vod_${item.id ?? idx}`,
            sourceId: sid,
            name: item.name || `VOD Naslov ${idx + 1}`,
            url: cleanCmd,
            logo: resolveStalkerLogo(item.screenshot_uri),
            group: normalizeChannelCategory(rawCat, item.name || '', cleanCmd, !isSer, isSer),
            contentType: isSer ? 'series' : 'vod',
            tvgId: undefined,
            format: detectFormat(cleanCmd),
          });
        });
      }

      const channels = [...liveChannels, ...vodChannels];
      const stalkerChannelNameById = new Map<string, string>();
      for (const ch of liveChannels) {
        if (ch.tvgId) stalkerChannelNameById.set(ch.tvgId, ch.name);
      }

      const stalkerEpgPrograms: Array<{
        id: string;
        channelId: string;
        channelName?: string;
        title: string;
        description?: string;
        category?: string;
        startMs: number;
        stopMs: number;
      }> = [];
      if (epgInfoRes && epgInfoRes.ok) {
        const epgJson =
          (
            await parseStalkerJson<{
              js?: {
                data?: Record<
                  string,
                  Array<{
                    id?: string | number;
                    ch_id?: string | number;
                    name?: string;
                    descr?: string;
                    category?: string;
                    start_timestamp?: number | string;
                    stop_timestamp?: number | string;
                    time?: string;
                    time_to?: string;
                  }>
                >;
              };
            }>(epgInfoRes)
          ).data || {};
        const dataByCh = epgJson.js?.data;
        if (dataByCh && typeof dataByCh === 'object' && !Array.isArray(dataByCh)) {
          const nowMs = Date.now();
          const minMs = nowMs - 4 * 60 * 60 * 1000;
          const maxMs = nowMs + 24 * 60 * 60 * 1000;
          for (const [chId, entries] of Object.entries(dataByCh)) {
            if (!Array.isArray(entries)) continue;
            for (const item of entries.slice(0, 12)) {
              if (stalkerEpgPrograms.length >= 8000) break;
              const startSec = Number(item.start_timestamp);
              const stopSec = Number(item.stop_timestamp);
              const startMs = Number.isFinite(startSec) && startSec > 0
                ? startSec * 1000
                : item.time
                  ? Date.parse(item.time.replace(' ', 'T'))
                  : NaN;
              const stopMs = Number.isFinite(stopSec) && stopSec > 0
                ? stopSec * 1000
                : item.time_to
                  ? Date.parse(item.time_to.replace(' ', 'T'))
                  : startMs + 60 * 60 * 1000;
              if (Number.isNaN(startMs) || Number.isNaN(stopMs)) continue;
              if (stopMs < minMs || startMs > maxMs) continue;
              const keyId = String(item.ch_id ?? chId);
              stalkerEpgPrograms.push({
                id: `${sid}_st_epg_${stalkerEpgPrograms.length + 1}`,
                channelId: keyId,
                channelName: stalkerChannelNameById.get(keyId),
                title: item.name?.trim() || 'Bez naslova',
                description: item.descr?.trim().slice(0, 1200) || undefined,
                category: item.category?.trim() || undefined,
                startMs,
                stopMs,
              });
            }
          }
        }
      }

      res.json({
        tokenPresent: true,
        accountInfo: stalkerAccountInfo,
        channels,
        epgPrograms: stalkerEpgPrograms,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Spajanje na Stalker Portal nije uspjelo.',
      });
    }
  });

  // Fetch & parse XMLTV EPG feed
  app.post('/api/iptv/fetch-epg', async (req, res) => {
    try {
      const { url, channelHints } = req.body as {
        url?: string;
        channelHints?: string[];
      };
      if (!url || typeof url !== 'string') {
        res.status(400).json({ error: 'EPG XMLTV URL adresa je obavezna.' });
        return;
      }
      const response = await safeFetch(
        url,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Wizard-IPTV/1.0',
            Accept: 'application/xml, text/xml, application/gzip, */*',
          },
        },
        4,
        45000,
      );
      if (!response.ok) {
        res.status(502).json({ error: `EPG poslužitelj vratio je status ${response.status}.` });
        return;
      }
      const xml = await readTextWithLimit(response);
      const programs = parseXmltvServer(xml, channelHints);
      res.json({
        programs,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Greška pri dohvaćanju XMLTV EPG vodiča.',
      });
    }
  });

  // Smart Auto-EPG: indexes loaded Live TV channels and aggregates 30+ XMLTV & epg.pw sources automatically
  app.post('/api/iptv/smart-epg', async (req, res) => {
    try {
      const { channels, forceRefresh } = (req.body || {}) as {
        channels?: SmartEpgChannelInput[];
        forceRefresh?: boolean;
      };
      if (!Array.isArray(channels) || channels.length === 0) {
        res.status(400).json({ error: 'Potreban je popis TV kanala za Pametni EPG.' });
        return;
      }
      const trimmedChannels = channels.slice(0, 6000);
      const result = await runSmartEpg({
        channels: trimmedChannels,
        forceRefresh: Boolean(forceRefresh),
        fetchText: async (url, timeoutMs) => {
          const response = await safeFetch(
            url,
            {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                Accept: 'application/xml, text/xml, application/json, application/gzip, */*',
              },
            },
            4,
            timeoutMs,
          );
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          return readTextWithLimit(response);
        },
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Pametni EPG nije uspio.',
      });
    }
  });

  const probeCache = new Map<string, { payload: Record<string, unknown>; expiresAt: number }>();
  const streamRedirectCache = new Map<string, { finalUrl: string; expiresAt: number }>();

  // Probe upstream stream format and HTTP availability (SSRF-safe, cached)
  app.get('/api/iptv/probe-stream', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    const trimmedUrl = rawUrl.trim();
    const cachedProbe = probeCache.get(trimmedUrl);
    if (cachedProbe && cachedProbe.expiresAt > Date.now()) {
      res.json(cachedProbe.payload);
      return;
    }

    if (/^rtsps?:\/\//i.test(trimmedUrl)) {
      try {
        const safeRtsp = await assertSafeExternalUrl(rawUrl, true);
        res.json({
          ok: true,
          status: 200,
          contentType: 'application/x-rtsp',
          format: 'rtsp',
          isMpegTsVerified: false,
          finalUrl: safeRtsp.toString(),
        });
      } catch (err) {
        res.status(400).json({
          ok: false,
          status: 400,
          format: 'rtsp',
          isMpegTsVerified: false,
          error: err instanceof Error ? err.message : 'Nevažeći RTSP URL.',
        });
      }
      return;
    }

    try {
      let fetched = await safeFetchWithMeta(
        rawUrl,
        { headers: { 'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20', Connection: 'keep-alive' } },
        3,
        5500,
      );
      if (fetched.response.status === 403 || fetched.response.status === 406) {
        fetched.response.body?.cancel().catch(() => {});
        fetched = await safeFetchWithMeta(
          rawUrl,
          { headers: { 'User-Agent': 'Lavf/60.16.100', Connection: 'keep-alive' } },
          3,
          5500,
        );
      }
      const { response, finalUrl } = fetched;
      if (response.ok && finalUrl !== trimmedUrl) {
        if (streamRedirectCache.size > 200) streamRedirectCache.clear();
        streamRedirectCache.set(trimmedUrl, {
          finalUrl,
          expiresAt: Date.now() + 25_000,
        });
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      let detectedFormat = detectFormat(finalUrl);
      let unexpectedTextBody = false;
      let isMpegTsVerified = false;

      if (contentType.includes('dash+xml')) {
        detectedFormat = 'dash';
      } else if (contentType.includes('mpegurl') || contentType.includes('m3u')) {
        detectedFormat = 'm3u8';
      } else if (contentType.includes('matroska') || contentType.includes('x-mkv')) {
        detectedFormat = 'mkv';
      } else if (contentType.includes('video/mp4')) {
        detectedFormat = 'mp4';
      }

      if (response.body) {
        const reader = response.body.getReader();
        try {
          const { value } = await reader.read();
          if (value && value.length >= 4) {
            const headText = new TextDecoder('utf-8', { fatal: false })
              .decode(value.slice(0, 256))
              .replace(/^\uFEFF/, '')
              .trimStart();
            const headLower = headText.toLowerCase();
            if (headText.startsWith('#EXTM3U') || headText.includes('#EXT-X-')) {
              detectedFormat = 'm3u8';
            } else if (headLower.includes('<mpd')) {
              detectedFormat = 'dash';
            } else if (
              value[0] === 0x47 &&
              (value.length < 189 || value[188] === 0x47)
            ) {
              detectedFormat = 'ts';
              isMpegTsVerified = true;
            } else if (value[0] === 0x46 && value[1] === 0x4c && value[2] === 0x56) {
              detectedFormat = 'ts';
              isMpegTsVerified = true;
            } else if (
              value[0] === 0x1a &&
              value[1] === 0x45 &&
              value[2] === 0xdf &&
              value[3] === 0xa3
            ) {
              detectedFormat = 'mkv';
            } else if (value.length >= 8 && String.fromCharCode(...value.slice(4, 8)) === 'ftyp') {
              detectedFormat = 'mp4';
            } else if (
              headLower.startsWith('<!doctype') ||
              headLower.startsWith('<html') ||
              headLower.startsWith('<head') ||
              headLower.startsWith('{') ||
              contentType.includes('text/html') ||
              contentType.includes('text/plain') ||
              contentType.includes('application/json')
            ) {
              unexpectedTextBody = true;
            }
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      }

      if (unexpectedTextBody) {
        res.json({
          ok: false,
          status: 422,
          contentType,
          format: detectedFormat,
          isMpegTsVerified: false,
          finalUrl,
          error:
            'Poslužitelj je vratio HTML/JSON/tekst odgovor umjesto video toka (moguća IP/User-Agent blokada ili nevažeći token).',
        });
        return;
      }

      const probePayload = {
        ok: response.ok,
        status: response.status,
        contentType,
        format: detectedFormat,
        isMpegTsVerified,
        finalUrl,
      };
      if (response.ok) {
        if (probeCache.size > 300) probeCache.clear();
        probeCache.set(trimmedUrl, { payload: probePayload, expiresAt: Date.now() + 45_000 });
      } else if (response.status === 429) {
        // Briefly cache 429 responses so channel switches/fallback checks don't multiply rate limits
        if (probeCache.size > 300) probeCache.clear();
        probeCache.set(trimmedUrl, { payload: probePayload, expiresAt: Date.now() + 8_000 });
      }
      res.json(probePayload);
    } catch (err) {
      res.status(502).json({
        ok: false,
        status: 502,
        format: detectFormat(rawUrl),
        isMpegTsVerified: false,
        error: err instanceof Error ? err.message : 'Provjera streama nije uspjela.',
      });
    }
  });

  const m3u8ProxyCache = new Map<string, { body: string; expiresAt: number }>();

  // Safe SSRF-checked streaming proxy for HLS (.m3u8) and TS/MP4/MKV streams
  app.get('/api/iptv/stream-proxy', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    const trimmedRawUrl = rawUrl.trim();
    const cachedPlaylist = m3u8ProxyCache.get(trimmedRawUrl);
    if (cachedPlaylist && cachedPlaylist.expiresAt > Date.now() && !req.headers.range) {
      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(cachedPlaylist.body);
      return;
    }

    try {
      const forwardHeaders: Record<string, string> = {
        'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
        Accept: '*/*',
        Connection: 'keep-alive',
      };
      if (typeof req.headers.range === 'string') {
        forwardHeaders.Range = req.headers.range;
      }

      const cachedRedir = streamRedirectCache.get(trimmedRawUrl);
      const initialFetchUrl =
        cachedRedir && cachedRedir.expiresAt > Date.now() && !req.headers.range
          ? cachedRedir.finalUrl
          : trimmedRawUrl;

      let fetched = await safeFetchWithMeta(initialFetchUrl, {
        headers: forwardHeaders,
      });

      // If a cached redirect target expired/errored, fall back to the original URL once
      if (
        initialFetchUrl !== trimmedRawUrl &&
        (fetched.response.status === 401 ||
          fetched.response.status === 403 ||
          fetched.response.status === 404 ||
          fetched.response.status === 410)
      ) {
        streamRedirectCache.delete(trimmedRawUrl);
        fetched.response.body?.cancel().catch(() => {});
        fetched = await safeFetchWithMeta(trimmedRawUrl, {
          headers: forwardHeaders,
        });
      }

      if (fetched.response.status === 403 || fetched.response.status === 406) {
        fetched.response.body?.cancel().catch(() => {});
        fetched = await safeFetchWithMeta(trimmedRawUrl, {
          headers: {
            ...forwardHeaders,
            'User-Agent': 'Lavf/60.16.100',
          },
        });
        if (fetched.response.status === 403 || fetched.response.status === 406) {
          fetched.response.body?.cancel().catch(() => {});
          fetched = await safeFetchWithMeta(trimmedRawUrl, {
            headers: {
              ...forwardHeaders,
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            },
          });
        }
      } else if (fetched.response.status === 429) {
        const retryAfterRaw = fetched.response.headers.get('retry-after');
        const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        if (!Number.isFinite(retryAfterSec) || retryAfterSec <= 2) {
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(1500, Math.round(retryAfterSec * 1000))
              : 700;
          fetched.response.body?.cancel().catch(() => {});
          await new Promise((r) => setTimeout(r, waitMs));
          fetched = await safeFetchWithMeta(initialFetchUrl, {
            headers: {
              ...forwardHeaders,
              'User-Agent': 'Lavf/60.16.100',
            },
          });
        }
      }

      const { response: upstream, finalUrl } = fetched;
      if (!upstream.ok) {
        upstream.body?.cancel().catch(() => {});
        const retryAfter = upstream.headers.get('retry-after');
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        res.status(upstream.status).json({
          error: `Izvorni poslužitelj vratio je HTTP ${upstream.status}.`,
        });
        return;
      }

      if (finalUrl !== trimmedRawUrl && !req.headers.range) {
        if (streamRedirectCache.size > 200) streamRedirectCache.clear();
        streamRedirectCache.set(trimmedRawUrl, {
          finalUrl,
          expiresAt: Date.now() + 25_000,
        });
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const lowerCt = contentType.toLowerCase();
      const isM3u8Candidate =
        lowerCt.includes('mpegurl') ||
        lowerCt.includes('x-mpegurl') ||
        finalUrl.split('?')[0].toLowerCase().endsWith('.m3u8');

      if (!upstream.body) {
        res.status(upstream.status).end();
        return;
      }

      const reader = upstream.body.getReader();
      let clientAborted = false;
      const abortUpstream = () => {
        if (clientAborted) return;
        clientAborted = true;
        reader.cancel().catch(() => {});
      };
      req.on('close', abortUpstream);
      res.on('close', abortUpstream);
      req.socket?.on('close', abortUpstream);

      if (isM3u8Candidate) {
        const firstRead = await reader.read();
        const firstChunk = firstRead.value;

        // If server actually returned raw MPEG-TS binary bytes on a .m3u8 URL, pass through as video/mp2t
        if (firstChunk && firstChunk.length > 0 && firstChunk[0] === 0x47) {
          res.status(upstream.status);
          res.setHeader('Content-Type', 'video/mp2t');
          res.write(Buffer.from(firstChunk));
          if (!firstRead.done) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) res.write(Buffer.from(value));
            }
          }
          res.end();
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        if (firstChunk) {
          chunks.push(Buffer.from(firstChunk));
          totalBytes += firstChunk.byteLength;
        }
        if (!firstRead.done) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_TEXT_BYTES) {
                reader.cancel().catch(() => {});
                res.status(413).json({ error: 'M3U8 manifest prelazi 15 MB.' });
                return;
              }
              chunks.push(Buffer.from(value));
            }
          }
        }

        const playlistText = Buffer.concat(chunks)
          .toString('utf-8')
          .replace(/^\uFEFF/, '');

        if (!playlistText.includes('#EXTM3U') && !playlistText.includes('#EXT-X-')) {
          res.status(422).json({
            error: `Izvor nije vratio valjani #EXTM3U sadržaj (${contentType}).`,
          });
          return;
        }

        const base = new URL(finalUrl);
        const rewritten = playlistText
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.replace(/^\uFEFF/, '').trim();
            if (!trimmed || trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
                try {
                  const resolved = new URL(uri, base).toString();
                  return `URI="/api/iptv/stream-proxy?url=${encodeURIComponent(resolved)}"`;
                } catch {
                  return `URI="${uri}"`;
                }
              });
            }
            try {
              const resolved = new URL(trimmed, base).toString();
              return `/api/iptv/stream-proxy?url=${encodeURIComponent(resolved)}`;
            } catch {
              return line;
            }
          })
          .join('\n');

        if (m3u8ProxyCache.size > 200) m3u8ProxyCache.clear();
        m3u8ProxyCache.set(trimmedRawUrl, {
          body: rewritten,
          expiresAt: Date.now() + 1200,
        });

        res.status(upstream.status);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      const acceptRanges = upstream.headers.get('accept-ranges');
      const contentRange = upstream.headers.get('content-range');
      const contentLength = upstream.headers.get('content-length');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.flushHeaders?.();

      while (!clientAborted) {
        const { done, value } = await reader.read();
        if (done || clientAborted) break;
        if (value) {
          const okToWrite = res.write(Buffer.from(value));
          if (!okToWrite && !clientAborted) {
            await new Promise<void>((resolve) => {
              const onDrain = () => {
                res.off('close', onClose);
                resolve();
              };
              const onClose = () => {
                res.off('drain', onDrain);
                resolve();
              };
              res.once('drain', onDrain);
              res.once('close', onClose);
            });
          }
        }
      }
      if (!clientAborted && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Stream proxy greška.',
        });
      }
    }
  });

  const piconCache = new Map<string, { body: Buffer; contentType: string; expiresAt: number }>();
  const piconHostCooldown = new Map<string, number>();
  const piconHostInFlight = new Map<string, number>();

  // Safe SSRF-checked picon/logo proxy so HTTP channel picons load cleanly over HTTPS without flooding IPTV hosts
  app.get('/api/iptv/picon', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).end();
      return;
    }
    const trimmedUrl = rawUrl.trim();
    const cached = piconCache.get(trimmedUrl);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(cached.body);
      return;
    }

    let safeParsed: URL;
    try {
      safeParsed = await assertSafeExternalUrl(trimmedUrl);
    } catch {
      res.status(400).end();
      return;
    }

    const hostKey = safeParsed.hostname.toLowerCase();
    const cooldownUntil = piconHostCooldown.get(hostKey) || 0;
    if (cooldownUntil > Date.now()) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
      return;
    }

    const activeForHost = piconHostInFlight.get(hostKey) || 0;
    if (activeForHost >= 2) {
      // Drop burst logo fetches cleanly instead of triggering HTTP 429 on IPTV providers
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
      return;
    }

    piconHostInFlight.set(hostKey, activeForHost + 1);
    try {
      const { response: upstream } = await safeFetchWithMeta(
        trimmedUrl,
        {
          headers: {
            'User-Agent': 'Wizard-IPTV/1.0',
            Accept: 'image/*,*/*;q=0.8',
          },
        },
        3,
        6500,
      );
      if (!upstream.ok || !upstream.body) {
        if (upstream.status === 429 || upstream.status === 403 || upstream.status >= 500) {
          piconHostCooldown.set(hostKey, Date.now() + 90_000);
        }
        upstream.body?.cancel().catch(() => {});
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).end();
        return;
      }
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) {
        upstream.body.cancel().catch(() => {});
        res.status(415).end();
        return;
      }
      const reader = upstream.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      const MAX_PICON_BYTES = 1_500_000;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_PICON_BYTES) {
            reader.cancel().catch(() => {});
            res.status(413).end();
            return;
          }
          chunks.push(Buffer.from(value));
        }
      }
      const finalBody = Buffer.concat(chunks);
      const finalCt = ct && ct.startsWith('image/') ? ct : 'image/png';
      if (piconCache.size > 150) piconCache.clear();
      piconCache.set(trimmedUrl, {
        body: finalBody,
        contentType: finalCt,
        expiresAt: Date.now() + 10 * 60_000,
      });
      res.setHeader('Content-Type', finalCt);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(finalBody);
    } catch {
      if (!res.headersSent) res.status(404).end();
    } finally {
      const remaining = (piconHostInFlight.get(hostKey) || 1) - 1;
      if (remaining <= 0) {
        piconHostInFlight.delete(hostKey);
      } else {
        piconHostInFlight.set(hostKey, remaining);
      }
    }
  });

  // Xtream Codes series episodes lookup (get_series_info)
  app.post('/api/iptv/xtream-series-episodes', async (req, res) => {
    try {
      const { serverUrl, username, password, seriesId } = req.body as {
        serverUrl?: string;
        username?: string;
        password?: string;
        seriesId?: string;
      };
      if (!serverUrl || !username || !password || !seriesId) {
        res.status(400).json({ error: 'Nedostaju podaci za dohvaćanje epizoda serije.' });
        return;
      }
      const base = serverUrl.trim().replace(/\/+$/, '');
      const infoUrl = new URL(`${base}/player_api.php`);
      infoUrl.searchParams.set('username', username.trim());
      infoUrl.searchParams.set('password', password.trim());
      infoUrl.searchParams.set('action', 'get_series_info');
      infoUrl.searchParams.set('series_id', String(seriesId));

      const infoRes = await safeFetch(infoUrl.toString(), {
        headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
      });
      if (!infoRes.ok) {
        res.status(502).json({ error: `Xtream serija API greška: HTTP ${infoRes.status}` });
        return;
      }
      const data = (await infoRes.json()) as {
        info?: {
          name?: string;
          cover?: string;
          plot?: string;
          cast?: string;
          director?: string;
          genre?: string;
          releaseDate?: string;
          rating?: string | number;
        };
        episodes?: Record<
          string,
          Array<{
            id: string | number;
            title?: string;
            episode_num?: string | number;
            container_extension?: string;
          }>
        >;
      };

      const encodedUser = encodeURIComponent(username.trim());
      const encodedPass = encodeURIComponent(password.trim());
      const episodes: Array<{
        id: string;
        season: number;
        episodeNum: number;
        title: string;
        url: string;
        format: ReturnType<typeof detectFormat>;
      }> = [];

      if (data.episodes && typeof data.episodes === 'object') {
        for (const [seasonKey, list] of Object.entries(data.episodes)) {
          if (!Array.isArray(list)) continue;
          const season = Number(seasonKey) || 1;
          for (const ep of list) {
            const ext =
              (ep.container_extension || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
            const url = `${base}/series/${encodedUser}/${encodedPass}/${ep.id}.${ext}`;
            const epNum = Number(ep.episode_num) || episodes.length + 1;
            episodes.push({
              id: String(ep.id),
              season,
              episodeNum: epNum,
              title: ep.title || `Sezona ${season} · Epizoda ${epNum}`,
              url,
              format: detectFormat(url),
            });
          }
        }
      }

      episodes.sort((a, b) => (a.season !== b.season ? a.season - b.season : a.episodeNum - b.episodeNum));
      res.json({
        episodes,
        seriesInfo: data.info
          ? {
              plot: data.info.plot || undefined,
              cover: data.info.cover || undefined,
              rating: data.info.rating ? String(data.info.rating) : undefined,
              genre: data.info.genre || undefined,
              cast: data.info.cast || undefined,
              director: data.info.director || undefined,
              releaseDate: data.info.releaseDate || undefined,
            }
          : undefined,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Dohvaćanje epizoda serije nije uspjelo.',
      });
    }
  });

  // IMDb poster + plot & short summary lookup for VOD and Series
  interface ImdbRecommendedTitleResult {
    imdbId?: string;
    title: string;
    year?: string;
    posterUrl?: string;
    imdbUrl?: string;
    genres?: string[];
  }

  interface ImdbLookupResult {
    imdbId?: string;
    title: string;
    originalTitle?: string;
    year?: string;
    rating?: string;
    runtime?: string;
    genres?: string[];
    posterUrl?: string;
    plot?: string;
    shortPlot?: string;
    cast?: string[];
    director?: string;
    imdbUrl?: string;
    sourceLabel?: string;
    similarTitles?: ImdbRecommendedTitleResult[];
  }

  interface ActorProfileResult {
    name: string;
    imdbId?: string;
    photoUrl?: string;
    birthDate?: string;
    birthPlace?: string;
    bio?: string;
    imdbUrl?: string;
    sourceLabel?: string;
    filmography: Array<{
      imdbId?: string;
      title: string;
      year?: string;
      posterUrl?: string;
      imdbUrl?: string;
    }>;
  }

  const imdbCache = new Map<string, { expiresAt: number; data: ImdbLookupResult | null }>();
  const actorCache = new Map<string, { expiresAt: number; data: ActorProfileResult | null }>();

  const GENRE_HR_MAP: Record<string, string> = {
    action: 'Akcija',
    adventure: 'Avantura',
    animated: 'Animirani',
    animation: 'Animirani',
    anime: 'Anime',
    biography: 'Biografski',
    biographical: 'Biografski',
    comedy: 'Komedija',
    'comedy drama': 'Komedija-drama',
    crime: 'Kriminalistički',
    'crime drama': 'Kriminalistička drama',
    'crime thriller': 'Kriminalistički triler',
    documentary: 'Dokumentarni',
    drama: 'Drama',
    espionage: 'Špijunski',
    family: 'Obiteljski',
    fantasy: 'Fantazija',
    'film-noir': 'Film noir',
    heist: 'Pljačkaški film',
    history: 'Povijesni',
    historical: 'Povijesni',
    horror: 'Horor',
    legal: 'Pravni',
    medical: 'Medicinski',
    music: 'Glazbeni',
    musical: 'Mjuzikl',
    mystery: 'Misterija',
    'neo noir': 'Neo-noir',
    'neo-noir': 'Neo-noir',
    psychological: 'Psihološki',
    'psychological thriller': 'Psihološki triler',
    romance: 'Romantika',
    romantic: 'Romantični',
    'sci-fi': 'Znanstvena fantastika',
    'science fiction': 'Znanstvena fantastika',
    'science-fiction': 'Znanstvena fantastika',
    short: 'Kratki film',
    sport: 'Sportski',
    sports: 'Sportski',
    superhero: 'Superjunački',
    supernatural: 'Nadnaravni',
    thriller: 'Triler',
    war: 'Ratni',
    western: 'Vestern',
  };

  function translateGenreToHr(genre: string): string {
    const trimmed = genre.trim();
    if (!trimmed) return trimmed;
    const lower = trimmed.toLowerCase();
    if (GENRE_HR_MAP[lower]) return GENRE_HR_MAP[lower];
    const stripped = lower
      .replace(/\s+(?:films?|movies?|television\s+series|tv\s+series|series)$/i, '')
      .trim();
    if (GENRE_HR_MAP[stripped]) return GENRE_HR_MAP[stripped];
    return trimmed;
  }

  function stripHtmlTags(raw: string): string {
    return raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function makeShortPlot(text: string | undefined): string | undefined {
    if (!text) return undefined;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return undefined;
    const sentences = clean
      .split(/(?<=(?<!\d)\.|[!?])\s+(?=[A-ZČĆĐŠŽ„"'(])/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sentences.length > 0) {
      const firstTwo = sentences.slice(0, 2).join(' ').trim();
      if (firstTwo.length <= 250) return firstTwo;
      const first = sentences[0];
      return first.length > 230 ? `${first.slice(0, 227)}…` : first;
    }
    return clean.length > 230 ? `${clean.slice(0, 227)}…` : clean;
  }

  function cleanMediaTitle(rawTitle: string): { query: string; yearHint?: string } {
    const yearMatch = rawTitle.match(/\b(19\d{2}|20\d{2})\b/);
    let cleaned = rawTitle
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((?:Serija\s*Test|VOD\s*Test|VOD\s*Film|Test|VOD|FHD|UHD|4K|HD|SD|HR|EX-?YU|SUB|DUB|MKV|TS|MP4|HEVC|H\.?265|H\.?264|AAC|AC3|DTS|Multi)[^)]*\)/gi, ' ')
      .replace(/\bS\d{1,2}\s*E\d{1,2}\b/gi, ' ')
      .replace(/\b(?:Sezona|Season|Epizoda|Ep\.?)\s*\d+\b/gi, ' ')
      .replace(/\b(?:4K|UHD|FHD|HD|SD|1080p|720p|2160p|HEVC|H\.?265|H\.?264|x265|x264|AC3|EAC3|DTS|AAC|BLURAY|WEB-?DL|WEBRIP|HDR|SUB|HR|EXYU)\b/gi, ' ')
      .replace(/\((?:19\d{2}|20\d{2})\)/g, ' ')
      .replace(/[-|–—:]+$/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned) {
      cleaned = rawTitle.replace(/\s+/g, ' ').trim();
    }
    return { query: cleaned, yearHint: yearMatch?.[1] };
  }

  async function lookupImdbSuggestion(
    queryText: string,
    mode: 'vod' | 'series' | 'person' | 'any' = 'any',
  ): Promise<{
    imdbId?: string;
    title?: string;
    year?: string;
    posterUrl?: string;
    knownFor?: string;
  } | null> {
    const clean = queryText.trim();
    if (!clean) return null;
    const firstCharMatch = clean.toLowerCase().match(/[a-z0-9]/);
    const bucket = firstCharMatch ? firstCharMatch[0] : 'x';
    const slug = encodeURIComponent(clean.toLowerCase().replace(/\s+/g, '_'));
    const res = await fetch(`https://v3.sg.media-imdb.com/suggestion/${bucket}/${slug}.json`, {
      headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
    if (!res || !res.ok) return null;

    interface SuggestEntry {
      id?: string;
      l?: string;
      q?: string;
      qid?: string;
      y?: number;
      s?: string;
      i?: { imageUrl?: string };
    }
    const json = (await res.json().catch(() => ({}))) as { d?: SuggestEntry[] };
    const entries = (json.d || []).filter((e) => {
      if (!e.id) return false;
      if (mode === 'person') return /^nm\d{5,12}$/.test(e.id);
      return /^tt\d{5,12}$/.test(e.id);
    });
    if (entries.length === 0) return null;

    entries.sort((a, b) => {
      const score = (item: SuggestEntry) => {
        let pts = 0;
        if (item.i?.imageUrl) pts += 4;
        if ((item.l || '').toLowerCase() === clean.toLowerCase()) pts += 5;
        const qid = (item.qid || item.q || '').toLowerCase();
        if (mode === 'series' && (qid.includes('series') || qid.includes('tv'))) pts += 4;
        if (mode === 'vod' && (qid.includes('movie') || qid.includes('feature'))) pts += 4;
        return pts;
      };
      return score(b) - score(a);
    });

    const top = entries[0];
    return {
      imdbId: top.id,
      title: top.l,
      year: top.y ? String(top.y) : undefined,
      posterUrl: top.i?.imageUrl,
      knownFor: top.s,
    };
  }

  function makeBioExcerpt(text: string | undefined): string | undefined {
    if (!text) return undefined;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return undefined;
    const sentences = clean
      .split(/(?<=(?<!\d)\.|[!?])\s+(?=[A-ZČĆĐŠŽ„"'(])/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sentences.length > 0) {
      const firstThree = sentences.slice(0, 3).join(' ').trim();
      if (firstThree.length <= 460) return firstThree;
      const firstTwo = sentences.slice(0, 2).join(' ').trim();
      return firstTwo.length <= 460 ? firstTwo : `${firstTwo.slice(0, 457)}…`;
    }
    return clean.length > 460 ? `${clean.slice(0, 457)}…` : clean;
  }

  app.get('/api/iptv/imdb-metadata', async (req, res) => {
    const rawTitle = req.query.title;
    const rawType = req.query.type === 'series' ? 'series' : 'vod';
    const isLite = req.query.lite === '1';
    if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
      res.status(400).json({ error: 'Nedostaje parametar title.' });
      return;
    }

    const { query: cleanedTitle, yearHint } = cleanMediaTitle(rawTitle);
    const cacheKey = `${isLite ? 'lite' : 'full'}:${rawType}:${cleanedTitle.toLowerCase()}:${yearHint || ''}`;
    const fullCacheKey = `full:${rawType}:${cleanedTitle.toLowerCase()}:${yearHint || ''}`;

    const fullCached = imdbCache.get(fullCacheKey);
    if (fullCached && fullCached.expiresAt > Date.now()) {
      res.json({ metadata: fullCached.data });
      return;
    }

    const cached = imdbCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ metadata: cached.data });
      return;
    }

    try {
      const firstCharMatch = cleanedTitle.toLowerCase().match(/[a-z0-9]/);
      const bucketChar = firstCharMatch ? firstCharMatch[0] : 'x';
      const suggestionSlug = encodeURIComponent(cleanedTitle.toLowerCase().replace(/\s+/g, '_'));
      const imdbSuggestUrl = `https://v3.sg.media-imdb.com/suggestion/${bucketChar}/${suggestionSlug}.json`;

      interface ImdbSuggestionItem {
        id?: string;
        l?: string;
        q?: string;
        qid?: string;
        y?: number;
        s?: string;
        i?: { imageUrl?: string };
      }

      let bestItem: ImdbSuggestionItem | null = null;
      const suggestRes = await fetch(imdbSuggestUrl, {
        headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);

      if (suggestRes && suggestRes.ok) {
        const suggestJson = (await suggestRes.json().catch(() => ({}))) as {
          d?: ImdbSuggestionItem[];
        };
        const candidates = (suggestJson.d || []).filter(
          (item) => item.id && /^tt\d{5,12}$/.test(item.id),
        );
        if (candidates.length > 0) {
          candidates.sort((a, b) => {
            const score = (item: ImdbSuggestionItem) => {
              let pts = 0;
              if (item.i?.imageUrl) pts += 4;
              const qid = (item.qid || item.q || '').toLowerCase();
              if (rawType === 'series' && (qid.includes('series') || qid.includes('tv'))) pts += 5;
              if (rawType === 'vod' && (qid.includes('movie') || qid.includes('feature') || qid.includes('short'))) pts += 5;
              if (yearHint && item.y && String(item.y) === yearHint) pts += 3;
              if ((item.l || '').toLowerCase() === cleanedTitle.toLowerCase()) pts += 4;
              return pts;
            };
            return score(b) - score(a);
          });
          bestItem = candidates[0];
        }
      }

      const imdbId = bestItem?.id && /^tt\d{5,12}$/.test(bestItem.id) ? bestItem.id : undefined;
      let title = bestItem?.l || cleanedTitle;
      let year = bestItem?.y ? String(bestItem.y) : yearHint;
      let posterUrl = bestItem?.i?.imageUrl || undefined;
      const initialCast = bestItem?.s
        ? bestItem.s
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const castSet = new Set<string>(initialCast);
      let genres: string[] | undefined;
      let rawGenresEn: string[] = [];
      let rating: string | undefined;
      let runtime: string | undefined;
      let director: string | undefined;
      let plot: string | undefined;
      let sourceLabel = imdbId ? 'IMDb' : undefined;
      let similarTitles: ImdbRecommendedTitleResult[] = [];

      if (isLite) {
        const liteResult: ImdbLookupResult | null =
          imdbId || posterUrl
            ? {
                imdbId,
                title,
                year,
                posterUrl,
                imdbUrl: imdbId ? `https://www.imdb.com/title/${imdbId}/` : undefined,
                sourceLabel: 'IMDb',
              }
            : null;
        imdbCache.set(cacheKey, {
          expiresAt: Date.now() + 1000 * 60 * 60 * 6,
          data: liteResult,
        });
        res.json({ metadata: liteResult });
        return;
      }

      // 1. For Series (or TV hits), query TVmaze by IMDb ID or title with cast embed
      const isTvCandidate =
        rawType === 'series' ||
        /series|tv/i.test(bestItem?.qid || bestItem?.q || '');
      if (isTvCandidate) {
        const tvmazeUrl = imdbId
          ? `https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(imdbId)}&embed=cast`
          : `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanedTitle)}&embed=cast`;
        const tvRes = await fetch(tvmazeUrl, {
          headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
          signal: AbortSignal.timeout(4500),
        }).catch(() => null);
        if (tvRes && tvRes.ok) {
          const tvData = (await tvRes.json().catch(() => null)) as {
            name?: string;
            genres?: string[];
            averageRuntime?: number;
            runtime?: number;
            premiered?: string;
            rating?: { average?: number | null };
            image?: { original?: string; medium?: string };
            summary?: string;
            _embedded?: {
              cast?: Array<{ person?: { name?: string } }>;
            };
          } | null;
          if (tvData) {
            if (!bestItem?.l && tvData.name) title = tvData.name;
            if (!posterUrl && (tvData.image?.original || tvData.image?.medium)) {
              posterUrl = tvData.image.original || tvData.image.medium;
            }
            if (!year && tvData.premiered) year = tvData.premiered.slice(0, 4);
            if (tvData.genres && tvData.genres.length > 0) {
              rawGenresEn = tvData.genres;
              genres = tvData.genres.map(translateGenreToHr);
            }
            if (tvData.rating?.average) rating = String(tvData.rating.average);
            const rt = tvData.averageRuntime || tvData.runtime;
            if (rt) runtime = `${rt} min`;
            if (tvData.summary) {
              plot = stripHtmlTags(tvData.summary);
              sourceLabel = imdbId ? 'IMDb · TVmaze' : 'TVmaze';
            }
            for (const c of tvData._embedded?.cast || []) {
              const actorName = c.person?.name?.trim();
              if (actorName && castSet.size < 8) castSet.add(actorName);
            }
          }
        }
      }

      // 2. Query Wikidata by IMDb ID (P345) -> Croatian/Regional Wikipedia summaries, director, cast, genres & duration
      let foundCroatianWiki = false;
      if (imdbId) {
        const sparql = `SELECT ?hrwiki ?shwiki ?bswiki ?enwiki (SAMPLE(?dirLabel) AS ?directorLabel) (GROUP_CONCAT(DISTINCT ?actorLabel; separator="|") AS ?actorsList) (GROUP_CONCAT(DISTINCT ?genreLabel; separator="|") AS ?genresHr) (SAMPLE(?dur) AS ?duration) WHERE { ?item wdt:P345 "${imdbId}" . OPTIONAL { ?hrwiki schema:about ?item ; schema:isPartOf <https://hr.wikipedia.org/> } OPTIONAL { ?shwiki schema:about ?item ; schema:isPartOf <https://sh.wikipedia.org/> } OPTIONAL { ?bswiki schema:about ?item ; schema:isPartOf <https://bs.wikipedia.org/> } OPTIONAL { ?enwiki schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } OPTIONAL { ?item wdt:P57 ?dir . ?dir rdfs:label ?dirLabel . FILTER(LANG(?dirLabel) IN ("hr","en")) } OPTIONAL { ?item wdt:P161 ?act . ?act rdfs:label ?actorLabel . FILTER(LANG(?actorLabel) IN ("hr","en")) } OPTIONAL { ?item wdt:P136 ?g . ?g rdfs:label ?genreLabel . FILTER(LANG(?genreLabel) IN ("hr","en")) } OPTIONAL { ?item wdt:P2047 ?dur } } GROUP BY ?hrwiki ?shwiki ?bswiki ?enwiki LIMIT 1`;
        const wdRes = await fetch(
          `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
          {
            headers: {
              'User-Agent': 'Wizard-IPTV/1.0',
              Accept: 'application/sparql-results+json',
            },
            signal: AbortSignal.timeout(4500),
          },
        ).catch(() => null);

        if (wdRes && wdRes.ok) {
          const wdJson = (await wdRes.json().catch(() => null)) as {
            results?: {
              bindings?: Array<{
                hrwiki?: { value?: string };
                shwiki?: { value?: string };
                bswiki?: { value?: string };
                enwiki?: { value?: string };
                directorLabel?: { value?: string };
                actorsList?: { value?: string };
                genresHr?: { value?: string };
                duration?: { value?: string };
              }>;
            };
          } | null;
          const binding = wdJson?.results?.bindings?.[0];
          if (binding?.directorLabel?.value) {
            director = binding.directorLabel.value;
          }
          if (binding?.actorsList?.value) {
            for (const actorName of binding.actorsList.value.split('|')) {
              const cleanedActor = actorName.trim();
              if (cleanedActor && castSet.size < 8) {
                castSet.add(cleanedActor);
              }
            }
          }
          if (!genres && binding?.genresHr?.value) {
            const rawList = binding.genresHr.value
              .split('|')
              .map((g) => g.trim())
              .filter(Boolean);
            rawGenresEn = rawList;
            const parsedGenres = Array.from(
              new Set(rawList.map((g) => translateGenreToHr(g)).filter(Boolean)),
            ).slice(0, 3);
            if (parsedGenres.length > 0) genres = parsedGenres;
          }
          if (!runtime && binding?.duration?.value) {
            const mins = Math.round(Number(binding.duration.value));
            if (Number.isFinite(mins) && mins > 0) runtime = `${mins} min`;
          }

          const wikiLinks = [
            { url: binding?.hrwiki?.value, lang: 'hr', label: 'IMDb · Hrvatski opis' },
            { url: binding?.bswiki?.value, lang: 'bs', label: 'IMDb · Regionalni opis' },
            { url: binding?.shwiki?.value, lang: 'sh', label: 'IMDb · Regionalni opis' },
            { url: binding?.enwiki?.value, lang: 'en', label: 'IMDb · Izvorni opis' },
          ].filter((x): x is { url: string; lang: string; label: string } => Boolean(x.url));

          for (const wiki of wikiLinks) {
            try {
              const parsed = new URL(wiki.url);
              const pageTitle = parsed.pathname.replace(/^\/wiki\//, '');
              if (!pageTitle) continue;
              const summaryRes = await fetch(
                `https://${wiki.lang}.wikipedia.org/api/rest_v1/page/summary/${pageTitle}`,
                {
                  headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
                  signal: AbortSignal.timeout(4000),
                },
              ).catch(() => null);
              if (summaryRes && summaryRes.ok) {
                const summaryJson = (await summaryRes.json().catch(() => null)) as {
                  extract?: string;
                  thumbnail?: { source?: string };
                  originalimage?: { source?: string };
                } | null;
                if (summaryJson?.extract) {
                  plot = summaryJson.extract.trim();
                  sourceLabel = wiki.label;
                  foundCroatianWiki = wiki.lang === 'hr' || wiki.lang === 'bs' || wiki.lang === 'sh';
                  if (!posterUrl) {
                    posterUrl = summaryJson.originalimage?.source || summaryJson.thumbnail?.source;
                  }
                  break;
                }
              }
            } catch {
              // ignore invalid wiki url
            }
          }
        }
      }

      // 3. If no Croatian/regional plot yet, search hr.wikipedia.org first, then en.wikipedia.org
      if (!foundCroatianWiki) {
        const hrSearchRes = await fetch(
          `https://hr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
            cleanedTitle,
          )}&format=json&srlimit=1`,
          {
            headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
            signal: AbortSignal.timeout(3500),
          },
        ).catch(() => null);

        if (hrSearchRes && hrSearchRes.ok) {
          const hrJson = (await hrSearchRes.json().catch(() => null)) as {
            query?: { search?: Array<{ title?: string }> };
          } | null;
          const hrTitle = hrJson?.query?.search?.[0]?.title;
          if (
            hrTitle &&
            (hrTitle.toLowerCase().includes(cleanedTitle.toLowerCase()) ||
              cleanedTitle.toLowerCase().includes(hrTitle.toLowerCase()))
          ) {
            const sumRes = await fetch(
              `https://hr.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
                hrTitle.replace(/\s+/g, '_'),
              )}`,
              {
                headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
                signal: AbortSignal.timeout(3500),
              },
            ).catch(() => null);
            if (sumRes && sumRes.ok) {
              const sumJson = (await sumRes.json().catch(() => null)) as {
                extract?: string;
                thumbnail?: { source?: string };
                originalimage?: { source?: string };
              } | null;
              if (sumJson?.extract) {
                plot = sumJson.extract.trim();
                sourceLabel = imdbId ? 'IMDb · Hrvatski opis' : 'Hrvatski opis';
                foundCroatianWiki = true;
              }
              if (!posterUrl) {
                posterUrl = sumJson?.originalimage?.source || sumJson?.thumbnail?.source;
              }
            }
          }
        }
      }

      if (!plot) {
        const searchSuffix = rawType === 'series' ? 'TV series' : 'film';
        const wikiSearchRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
            `${cleanedTitle} ${year || searchSuffix}`,
          )}&format=json&srlimit=1`,
          {
            headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
            signal: AbortSignal.timeout(4000),
          },
        ).catch(() => null);

        if (wikiSearchRes && wikiSearchRes.ok) {
          const searchJson = (await wikiSearchRes.json().catch(() => null)) as {
            query?: { search?: Array<{ title?: string }> };
          } | null;
          const foundTitle = searchJson?.query?.search?.[0]?.title;
          if (foundTitle) {
            const sumRes = await fetch(
              `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
                foundTitle.replace(/\s+/g, '_'),
              )}`,
              {
                headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
                signal: AbortSignal.timeout(4000),
              },
            ).catch(() => null);
            if (sumRes && sumRes.ok) {
              const sumJson = (await sumRes.json().catch(() => null)) as {
                extract?: string;
                thumbnail?: { source?: string };
                originalimage?: { source?: string };
              } | null;
              if (sumJson?.extract) {
                plot = sumJson.extract.trim();
                sourceLabel = imdbId ? 'IMDb · Izvorni opis' : 'Izvorni opis';
              }
              if (!posterUrl) {
                posterUrl = sumJson?.originalimage?.source || sumJson?.thumbnail?.source;
              }
            }
          }
        }
      }

      // 4. Similar-theme recommendations (TVmaze by genre for series, Wikidata director/cast or Wikipedia morelike for movies)
      try {
        if (isTvCandidate) {
          const genreQuery = rawGenresEn[0] || cleanedTitle;
          const tvSimRes = await fetch(
            `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(genreQuery)}`,
            {
              headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
              signal: AbortSignal.timeout(3500),
            },
          ).catch(() => null);
          if (tvSimRes && tvSimRes.ok) {
            const tvMatches = (await tvSimRes.json().catch(() => [])) as Array<{
              show?: {
                name?: string;
                premiered?: string;
                genres?: string[];
                externals?: { imdb?: string };
                image?: { medium?: string; original?: string };
              };
            }>;
            for (const item of tvMatches) {
              const show = item.show;
              if (!show?.name) continue;
              if (show.name.toLowerCase() === title.toLowerCase()) continue;
              if (imdbId && show.externals?.imdb === imdbId) continue;
              similarTitles.push({
                imdbId: show.externals?.imdb || undefined,
                title: show.name,
                year: show.premiered?.slice(0, 4),
                posterUrl: show.image?.medium || show.image?.original,
                imdbUrl: show.externals?.imdb
                  ? `https://www.imdb.com/title/${show.externals.imdb}/`
                  : undefined,
                genres: show.genres?.slice(0, 2).map(translateGenreToHr),
              });
              if (similarTitles.length >= 6) break;
            }
          }
        } else if (imdbId) {
          const simSparql = `SELECT ?otherImdb (SAMPLE(?tHr) AS ?titleHr) (SAMPLE(?tEn) AS ?titleEn) (YEAR(MIN(?date)) AS ?yr) ?sl WHERE { ?src wdt:P345 "${imdbId}" ; wdt:P57 ?dir . ?other wdt:P57 ?dir ; wdt:P345 ?otherImdb ; wikibase:sitelinks ?sl . FILTER(?other != ?src) OPTIONAL { ?other rdfs:label ?tHr . FILTER(LANG(?tHr)="hr") } OPTIONAL { ?other rdfs:label ?tEn . FILTER(LANG(?tEn) IN ("en","mul")) } OPTIONAL { ?other wdt:P577 ?date } } GROUP BY ?otherImdb ?sl ORDER BY DESC(?sl) LIMIT 6`;
          const simWdRes = await fetch(
            `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(simSparql)}`,
            {
              headers: {
                'User-Agent': 'Wizard-IPTV/1.0',
                Accept: 'application/sparql-results+json',
              },
              signal: AbortSignal.timeout(3500),
            },
          ).catch(() => null);
          if (simWdRes && simWdRes.ok) {
            const simJson = (await simWdRes.json().catch(() => null)) as {
              results?: {
                bindings?: Array<{
                  otherImdb?: { value?: string };
                  titleHr?: { value?: string };
                  titleEn?: { value?: string };
                  yr?: { value?: string };
                }>;
              };
            } | null;
            const rows = simJson?.results?.bindings || [];
            const enriched = await Promise.all(
              rows.map(async (row) => {
                const otherImdb = row.otherImdb?.value;
                const displayTitle = row.titleHr?.value || row.titleEn?.value || '';
                const lookupQuery = row.titleEn?.value || row.titleHr?.value || '';
                if (!lookupQuery && !otherImdb) return null;
                const suggest = lookupQuery
                  ? await lookupImdbSuggestion(lookupQuery, 'vod')
                  : null;
                const finalTitle = displayTitle || suggest?.title;
                if (!finalTitle) return null;
                const resolvedId = otherImdb || suggest?.imdbId;
                return {
                  imdbId: resolvedId,
                  title: finalTitle,
                  year: row.yr?.value || suggest?.year,
                  posterUrl: suggest?.posterUrl,
                  imdbUrl: resolvedId ? `https://www.imdb.com/title/${resolvedId}/` : undefined,
                } as ImdbRecommendedTitleResult;
              }),
            );
            similarTitles = enriched.filter((x): x is ImdbRecommendedTitleResult => Boolean(x));
          }
        }

        if (similarTitles.length < 3) {
          const wikiKind = rawType === 'series' ? 'TV series' : 'film';
          const moreRes = await fetch(
            `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
              `morelike:${cleanedTitle} ${wikiKind}`,
            )}&format=json&srlimit=8`,
            {
              headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
              signal: AbortSignal.timeout(3000),
            },
          ).catch(() => null);
          if (moreRes && moreRes.ok) {
            const moreJson = (await moreRes.json().catch(() => null)) as {
              query?: { search?: Array<{ title?: string; snippet?: string }> };
            } | null;
            const existingNames = new Set(similarTitles.map((s) => s.title.toLowerCase()));
            existingNames.add(title.toLowerCase());
            const candidates = (moreJson?.query?.search || [])
              .filter((item) => {
                const t = item.title || '';
                const sn = (item.snippet || '').toLowerCase();
                if (!t || existingNames.has(t.toLowerCase())) return false;
                if (/filmography|discography|list of|soundtrack|character/i.test(t)) return false;
                return (
                  /\((?:\d{4}\s+)?(?:film|tv series)\)/i.test(t) ||
                  /\b(?:film|movie|animated|series)\b/.test(sn)
                );
              })
              .slice(0, 6 - similarTitles.length);

            const extra = await Promise.all(
              candidates.map(async (c) => {
                const cleanCandidate = (c.title || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
                const suggest = await lookupImdbSuggestion(
                  cleanCandidate,
                  rawType === 'series' ? 'series' : 'vod',
                );
                if (!suggest?.title) return null;
                if (existingNames.has(suggest.title.toLowerCase())) return null;
                return {
                  imdbId: suggest.imdbId,
                  title: suggest.title,
                  year: suggest.year,
                  posterUrl: suggest.posterUrl,
                  imdbUrl: suggest.imdbId
                    ? `https://www.imdb.com/title/${suggest.imdbId}/`
                    : undefined,
                } as ImdbRecommendedTitleResult;
              }),
            );
            for (const item of extra) {
              if (item && !existingNames.has(item.title.toLowerCase())) {
                existingNames.add(item.title.toLowerCase());
                similarTitles.push(item);
              }
            }
          }
        }
      } catch {
        // recommendations are optional
      }

      const cast = Array.from(castSet).slice(0, 8);
      const hasUsefulData = Boolean(imdbId || posterUrl || plot);
      const result: ImdbLookupResult | null = hasUsefulData
        ? {
            imdbId,
            title,
            originalTitle: bestItem?.l && bestItem.l !== title ? bestItem.l : undefined,
            year,
            rating,
            runtime,
            genres,
            posterUrl,
            plot,
            shortPlot: makeShortPlot(plot),
            cast: cast.length > 0 ? cast : undefined,
            director,
            imdbUrl: imdbId ? `https://www.imdb.com/title/${imdbId}/` : undefined,
            sourceLabel: sourceLabel || 'IMDb',
            similarTitles: similarTitles.length > 0 ? similarTitles.slice(0, 6) : undefined,
          }
        : null;

      imdbCache.set(cacheKey, {
        expiresAt: Date.now() + 1000 * 60 * 60 * 6,
        data: result,
      });

      res.json({ metadata: result });
    } catch {
      res.json({ metadata: null });
    }
  });

  app.get('/api/iptv/imdb-actor', async (req, res) => {
    const rawName = req.query.name;
    if (typeof rawName !== 'string' || !rawName.trim()) {
      res.status(400).json({ error: 'Nedostaje parametar name.' });
      return;
    }

    const actorNameQuery = rawName.trim();
    const cacheKey = actorNameQuery.toLowerCase();
    const cached = actorCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ profile: cached.data });
      return;
    }

    try {
      const personSuggest = await lookupImdbSuggestion(actorNameQuery, 'person');
      const actorImdbId = personSuggest?.imdbId;
      const resolvedName = personSuggest?.title || actorNameQuery;
      let photoUrl = personSuggest?.posterUrl;
      let birthDate: string | undefined;
      let birthPlace: string | undefined;
      let bio: string | undefined;
      let sourceLabel = actorImdbId ? 'IMDb' : 'Wikipedia';
      let filmography: ActorProfileResult['filmography'] = [];

      let wikiUrls: Array<{ url: string; lang: string; label: string }> = [];

      if (actorImdbId) {
        const personSparql = `SELECT ?hrwiki ?shwiki ?bswiki ?enwiki (SAMPLE(?bDate) AS ?birthDate) (SAMPLE(?pLabel) AS ?placeLabel) WHERE { ?actor wdt:P345 "${actorImdbId}" . OPTIONAL { ?hrwiki schema:about ?actor ; schema:isPartOf <https://hr.wikipedia.org/> } OPTIONAL { ?shwiki schema:about ?actor ; schema:isPartOf <https://sh.wikipedia.org/> } OPTIONAL { ?bswiki schema:about ?actor ; schema:isPartOf <https://bs.wikipedia.org/> } OPTIONAL { ?enwiki schema:about ?actor ; schema:isPartOf <https://en.wikipedia.org/> } OPTIONAL { ?actor wdt:P569 ?bDate } OPTIONAL { ?actor wdt:P19 ?p . ?p rdfs:label ?pLabel . FILTER(LANG(?pLabel) IN ("hr","en")) } } GROUP BY ?hrwiki ?shwiki ?bswiki ?enwiki LIMIT 1`;
        const filmSparql = `SELECT ?workImdb (SAMPLE(?tHr) AS ?titleHr) (SAMPLE(?tEn) AS ?titleEn) (YEAR(MIN(?date)) AS ?yr) ?sl WHERE { ?actor wdt:P345 "${actorImdbId}" . ?work wdt:P161 ?actor ; wdt:P345 ?workImdb ; wikibase:sitelinks ?sl . OPTIONAL { ?work rdfs:label ?tHr . FILTER(LANG(?tHr)="hr") } OPTIONAL { ?work rdfs:label ?tEn . FILTER(LANG(?tEn) IN ("en","mul")) } OPTIONAL { ?work wdt:P577 ?date } } GROUP BY ?workImdb ?sl ORDER BY DESC(?sl) LIMIT 8`;

        const [wdPersonRes, wdFilmsRes] = await Promise.all([
          fetch(
            `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(personSparql)}`,
            {
              headers: {
                'User-Agent': 'Wizard-IPTV/1.0',
                Accept: 'application/sparql-results+json',
              },
              signal: AbortSignal.timeout(4500),
            },
          ).catch(() => null),
          fetch(
            `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(filmSparql)}`,
            {
              headers: {
                'User-Agent': 'Wizard-IPTV/1.0',
                Accept: 'application/sparql-results+json',
              },
              signal: AbortSignal.timeout(4500),
            },
          ).catch(() => null),
        ]);

        if (wdPersonRes && wdPersonRes.ok) {
          const pJson = (await wdPersonRes.json().catch(() => null)) as {
            results?: {
              bindings?: Array<{
                hrwiki?: { value?: string };
                shwiki?: { value?: string };
                bswiki?: { value?: string };
                enwiki?: { value?: string };
                birthDate?: { value?: string };
                placeLabel?: { value?: string };
              }>;
            };
          } | null;
          const b = pJson?.results?.bindings?.[0];
          if (b?.birthDate?.value) {
            const iso = b.birthDate.value.slice(0, 10);
            const parsedDate = new Date(iso);
            birthDate = Number.isNaN(parsedDate.getTime())
              ? iso.slice(0, 4)
              : parsedDate.toLocaleDateString('hr-HR', {
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                });
          }
          if (b?.placeLabel?.value) {
            birthPlace = b.placeLabel.value;
          }
          wikiUrls = [
            { url: b?.hrwiki?.value || '', lang: 'hr', label: 'IMDb · Hrvatska biografija' },
            { url: b?.bswiki?.value || '', lang: 'bs', label: 'IMDb · Regionalna biografija' },
            { url: b?.shwiki?.value || '', lang: 'sh', label: 'IMDb · Regionalna biografija' },
            { url: b?.enwiki?.value || '', lang: 'en', label: 'IMDb · Izvorna biografija' },
          ].filter((x) => Boolean(x.url));
        }

        if (wdFilmsRes && wdFilmsRes.ok) {
          const fJson = (await wdFilmsRes.json().catch(() => null)) as {
            results?: {
              bindings?: Array<{
                workImdb?: { value?: string };
                titleHr?: { value?: string };
                titleEn?: { value?: string };
                yr?: { value?: string };
              }>;
            };
          } | null;
          const fRows = fJson?.results?.bindings || [];
          const resolvedFilms = await Promise.all(
            fRows.map(
              async (row): Promise<ActorProfileResult['filmography'][number] | null> => {
                const workImdb = row.workImdb?.value;
                const displayTitle = row.titleHr?.value || row.titleEn?.value || '';
                const queryTitle = row.titleEn?.value || row.titleHr?.value || '';
                const suggest = queryTitle ? await lookupImdbSuggestion(queryTitle, 'any') : null;
                const finalTitle = displayTitle || suggest?.title;
                if (!finalTitle) return null;
                const finalImdbId = workImdb || suggest?.imdbId;
                return {
                  imdbId: finalImdbId,
                  title: finalTitle,
                  year: row.yr?.value || suggest?.year,
                  posterUrl: suggest?.posterUrl,
                  imdbUrl: finalImdbId ? `https://www.imdb.com/title/${finalImdbId}/` : undefined,
                };
              },
            ),
          );
          filmography = resolvedFilms.filter(
            (x): x is ActorProfileResult['filmography'][number] => Boolean(x),
          );
        }
      }

      for (const wiki of wikiUrls) {
        try {
          const parsed = new URL(wiki.url);
          const pageTitle = parsed.pathname.replace(/^\/wiki\//, '');
          if (!pageTitle) continue;
          const sumRes = await fetch(
            `https://${wiki.lang}.wikipedia.org/api/rest_v1/page/summary/${pageTitle}`,
            {
              headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
              signal: AbortSignal.timeout(3500),
            },
          ).catch(() => null);
          if (sumRes && sumRes.ok) {
            const sumJson = (await sumRes.json().catch(() => null)) as {
              extract?: string;
              thumbnail?: { source?: string };
              originalimage?: { source?: string };
            } | null;
            if (sumJson?.extract) {
              bio = makeBioExcerpt(sumJson.extract);
              sourceLabel = wiki.label;
              if (!photoUrl) {
                photoUrl = sumJson.originalimage?.source || sumJson.thumbnail?.source;
              }
              break;
            }
          }
        } catch {
          // ignore bad wiki url
        }
      }

      if (!bio) {
        for (const lang of ['hr', 'en'] as const) {
          const searchRes = await fetch(
            `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
              resolvedName,
            )}&format=json&srlimit=1`,
            {
              headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
              signal: AbortSignal.timeout(3500),
            },
          ).catch(() => null);
          if (!searchRes || !searchRes.ok) continue;
          const sJson = (await searchRes.json().catch(() => null)) as {
            query?: { search?: Array<{ title?: string }> };
          } | null;
          const foundPage = sJson?.query?.search?.[0]?.title;
          if (!foundPage) continue;
          const sumRes = await fetch(
            `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
              foundPage.replace(/\s+/g, '_'),
            )}`,
            {
              headers: { 'User-Agent': 'Wizard-IPTV/1.0' },
              signal: AbortSignal.timeout(3500),
            },
          ).catch(() => null);
          if (sumRes && sumRes.ok) {
            const sumJson = (await sumRes.json().catch(() => null)) as {
              extract?: string;
              thumbnail?: { source?: string };
              originalimage?: { source?: string };
            } | null;
            if (sumJson?.extract) {
              bio = makeBioExcerpt(sumJson.extract);
              sourceLabel = lang === 'hr' ? 'Hrvatska biografija' : 'Izvorna biografija';
              if (!photoUrl) {
                photoUrl = sumJson.originalimage?.source || sumJson.thumbnail?.source;
              }
              break;
            }
          }
        }
      }

      const profile: ActorProfileResult = {
        name: resolvedName,
        imdbId: actorImdbId,
        photoUrl,
        birthDate,
        birthPlace,
        bio,
        imdbUrl: actorImdbId ? `https://www.imdb.com/name/${actorImdbId}/` : undefined,
        sourceLabel,
        filmography,
      };

      actorCache.set(cacheKey, {
        expiresAt: Date.now() + 1000 * 60 * 60 * 6,
        data: profile,
      });

      res.json({ profile });
    } catch {
      res.json({
        profile: {
          name: actorNameQuery,
          filmography: [],
        } satisfies ActorProfileResult,
      });
    }
  });

  // Universal FFmpeg transcode endpoint (HEVC/H.265, MPEG-2, VP9, AV1, AC-3, E-AC-3, MP2, DTS, MKV, TS, RTSP, 4K -> MPEG-TS / fMP4)
  const activeTranscoders = new Set<ReturnType<typeof spawn>>();
  app.get('/api/iptv/transcode-stream', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    const trimmedRawUrl = rawUrl.trim();
    const isRtsp = /^rtsps?:\/\//i.test(trimmedRawUrl);
    const outContainer = req.query.container === 'ts' ? 'ts' : 'mp4';

    // Validate URL SSRF safety without opening a throwaway GET connection so single-use tokens & max_connections=1 are never burned
    let finalUrl: string;
    try {
      const safeParsed = await assertSafeExternalUrl(trimmedRawUrl, isRtsp);
      finalUrl = safeParsed.toString();
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Nevažeći URL streama.',
      });
      return;
    }

    if (activeTranscoders.size >= 4) {
      const oldest = activeTranscoders.values().next().value;
      if (oldest) {
        try {
          oldest.kill('SIGKILL');
        } catch {
          // ignore
        }
        activeTranscoders.delete(oldest);
      }
    }

    let clientClosed = false;
    let ffmpegProc: ReturnType<typeof spawn> | null = null;

    const cleanupProcs = () => {
      clientClosed = true;
      if (ffmpegProc) {
        activeTranscoders.delete(ffmpegProc);
        try {
          ffmpegProc.kill('SIGKILL');
        } catch {
          // ignore
        }
        ffmpegProc = null;
      }
    };

    req.on('close', cleanupProcs);
    res.on('close', cleanupProcs);
    req.socket?.on('close', cleanupProcs);

    const rawSeek = Number(req.query.ss);
    const seekSec =
      Number.isFinite(rawSeek) && rawSeek > 0 && rawSeek <= 86400 ? Math.floor(rawSeek) : 0;

    const isHlsInput = finalUrl.split('?')[0].toLowerCase().endsWith('.m3u8');
    const buildFfmpegArgs = (userAgent: string) => [
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'http,https,tcp,tls,crypto,rtsp,rtp,udp',
      ...(isRtsp
        ? ['-rtsp_transport', 'tcp']
        : isHlsInput
          ? ['-user_agent', userAgent]
          : [
              '-user_agent',
              userAgent,
              '-reconnect',
              '1',
              '-reconnect_streamed',
              '1',
              '-reconnect_delay_max',
              '2',
            ]),
      '-analyzeduration',
      '3000000',
      '-probesize',
      '5000000',
      '-err_detect',
      'ignore_err',
      '-fflags',
      '+genpts+discardcorrupt+igndts',
      '-avoid_negative_ts',
      'make_zero',
      '-max_interleave_delta',
      '0',
      ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
      '-i',
      finalUrl,
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-sn',
      '-dn',
      '-threads',
      '0',
      '-max_muxing_queue_size',
      '2048',
      '-vf',
      "scale='min(1920,iw)':-2",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-crf',
      '22',
      '-maxrate',
      '6M',
      '-bufsize',
      '12M',
      '-profile:v',
      'high',
      '-level',
      '4.1',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '50',
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-af',
      'aresample=async=1:first_pts=0',
      ...(outContainer === 'ts'
        ? ['-f', 'mpegts', '-muxdelay', '0']
        : [
            '-f',
            'mp4',
            '-movflags',
            'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
            '-frag_duration',
            '500000',
          ]),
      'pipe:1',
    ];

    const uaChain = ['VLC/3.0.20 LibVLC/3.0.20', 'Lavf/60.16.100'];

    const spawnWithUa = (uaIndex: number) => {
      if (clientClosed) return;
      const ua = uaChain[uaIndex];
      const proc = spawn('ffmpeg', buildFfmpegArgs(ua), { shell: false });
      ffmpegProc = proc;
      activeTranscoders.add(proc);

      let sentHeader = false;
      let stderrTail = '';

      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });

      proc.stdout?.on('data', (chunk: Buffer) => {
        if (clientClosed) return;
        if (!sentHeader) {
          sentHeader = true;
          res.status(200);
          res.setHeader('Content-Type', outContainer === 'ts' ? 'video/mp2t' : 'video/mp4');
          res.setHeader('Accept-Ranges', 'none');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Accel-Buffering', 'no');
          res.setHeader('X-StreamVault-Transcode', `h264-aac-${outContainer}`);
          res.flushHeaders?.();
        }
        if (!res.write(chunk)) {
          proc.stdout?.pause();
          res.once('drain', () => {
            proc.stdout?.resume();
          });
        }
      });

      proc.on('close', (code) => {
        activeTranscoders.delete(proc);
        if (ffmpegProc === proc) ffmpegProc = null;
        if (clientClosed) return;

        if (!sentHeader && !res.headersSent) {
          const lowerErr = stderrTail.toLowerCase();
          const isAuthOrUaReject =
            lowerErr.includes('403') ||
            lowerErr.includes('406') ||
            lowerErr.includes('401') ||
            lowerErr.includes('400');
          if (isAuthOrUaReject && uaIndex + 1 < uaChain.length) {
            spawnWithUa(uaIndex + 1);
            return;
          }
          const statusCode = lowerErr.includes('429') ? 429 : 502;
          res.status(statusCode).json({
            error:
              stderrTail.trim() ||
              `FFmpeg transkodiranje nije moglo pokrenuti tok (izlazni kod ${code ?? 'nepoznat'}).`,
          });
        } else if (!res.writableEnded) {
          res.end();
        }
      });

      proc.on('error', () => {
        activeTranscoders.delete(proc);
        if (ffmpegProc === proc) ffmpegProc = null;
        if (!clientClosed && !res.headersSent) {
          res.status(500).json({ error: 'Pokretanje FFmpeg transkodera nije uspjelo.' });
        }
      });
    };

    spawnWithUa(0);
  });

  // Web Sučelje za unos M3U listi, Xtream i Stalker Portala putem MAC adrese i posebnog koda uređaja
  interface WebImportItem {
    id: string;
    sourceType: 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker';
    name: string;
    url?: string;
    username?: string;
    password?: string;
    macAddress?: string;
    epgUrl?: string;
    rawM3uContent?: string;
    lockWithPin?: boolean;
    createdAt: number;
  }

  interface WebImportSession {
    code: string;
    macAddress: string;
    deviceKey: string;
    secretToken: string;
    createdAt: number;
    expiresAt: number;
    items: WebImportItem[];
  }

  const webImportSessionsByCode = new Map<string, WebImportSession>();
  const webImportSessionsByMac = new Map<string, WebImportSession>();
  const WEB_IMPORT_TTL_MS = 24 * 60 * 60 * 1000;
  const WEB_IMPORT_STORE_FILE = path.join(os.tmpdir(), 'wizard-web-import-sessions.json');

  function normalizeMacAddress(raw: unknown): string {
    const clean = String(raw || '')
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, '');
    if (clean.length !== 12) return '';
    return clean.match(/.{1,2}/g)?.join(':') || '';
  }

  function normalizeMacLookupKey(raw: unknown): string {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, '');
  }

  function normalizeDeviceKey(raw: unknown): string {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 16);
  }

  function saveWebImportSessionsToDisk() {
    try {
      const list = Array.from(webImportSessionsByCode.values());
      fs.writeFileSync(WEB_IMPORT_STORE_FILE, JSON.stringify(list), 'utf8');
    } catch {
      // ignore non-fatal disk write error
    }
  }

  function loadWebImportSessionsFromDisk() {
    try {
      if (!fs.existsSync(WEB_IMPORT_STORE_FILE)) return;
      const raw = fs.readFileSync(WEB_IMPORT_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const sess = entry as WebImportSession;
        if (!sess.code || !sess.macAddress || !sess.deviceKey || !sess.secretToken) continue;
        if (typeof sess.expiresAt === 'number' && sess.expiresAt <= now) continue;
        sess.items = Array.isArray(sess.items) ? sess.items : [];
        webImportSessionsByCode.set(sess.code, sess);
        const macKey = normalizeMacLookupKey(sess.macAddress);
        if (macKey.length === 12) {
          webImportSessionsByMac.set(macKey, sess);
        }
      }
    } catch {
      // ignore corrupt session store
    }
  }

  loadWebImportSessionsFromDisk();

  function pruneWebImportSessions() {
    const now = Date.now();
    let changed = false;
    for (const [code, sess] of webImportSessionsByCode.entries()) {
      if (sess.expiresAt <= now) {
        webImportSessionsByCode.delete(code);
        const macKey = normalizeMacLookupKey(sess.macAddress);
        if (webImportSessionsByMac.get(macKey) === sess) {
          webImportSessionsByMac.delete(macKey);
        }
        changed = true;
      }
    }
    while (webImportSessionsByCode.size > 500) {
      const oldestCode = webImportSessionsByCode.keys().next().value;
      if (!oldestCode) break;
      const oldSess = webImportSessionsByCode.get(oldestCode);
      webImportSessionsByCode.delete(oldestCode);
      if (oldSess) {
        const macKey = normalizeMacLookupKey(oldSess.macAddress);
        if (webImportSessionsByMac.get(macKey) === oldSess) {
          webImportSessionsByMac.delete(macKey);
        }
      }
      changed = true;
    }
    if (changed) {
      saveWebImportSessionsToDisk();
    }
  }

  function generatePairingCode(length = 8): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  }

  function generateRandomDeviceMac(): string {
    const bytes = randomBytes(3);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase());
    return `ZW:IZ:A1:${hex.join(':')}`;
  }

  function verifySessionToken(expected: string, provided: string | undefined): boolean {
    if (!provided || expected.length !== provided.length) return false;
    try {
      return timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
    } catch {
      return false;
    }
  }

  function resolveSessionByIdentifier(identifier: string): WebImportSession | undefined {
    const clean = String(identifier || '').trim().toUpperCase();
    const byCode = webImportSessionsByCode.get(clean);
    if (byCode) return byCode;
    const macKey = normalizeMacLookupKey(clean);
    if (macKey.length === 12) {
      return webImportSessionsByMac.get(macKey);
    }
    return undefined;
  }

  app.post('/api/web-import/session', (req, res) => {
    pruneWebImportSessions();
    const body = (req.body || {}) as { macAddress?: string; deviceKey?: string };
    const providedMac = normalizeMacAddress(body.macAddress);
    const providedKey = normalizeDeviceKey(body.deviceKey);

    const macAddress = providedMac || generateRandomDeviceMac();
    const deviceKey = providedKey.length >= 6 ? providedKey : generatePairingCode(8);
    const macLookup = normalizeMacLookupKey(macAddress);
    const now = Date.now();
    const expiresAt = now + WEB_IMPORT_TTL_MS;

    const existing = webImportSessionsByMac.get(macLookup);
    if (existing && verifySessionToken(existing.deviceKey, deviceKey)) {
      existing.expiresAt = expiresAt;
      res.json({
        code: existing.code,
        macAddress: existing.macAddress,
        deviceKey: existing.deviceKey,
        secretToken: existing.secretToken,
        expiresAt: existing.expiresAt,
      });
      return;
    }

    if (existing) {
      webImportSessionsByCode.delete(existing.code);
      webImportSessionsByMac.delete(macLookup);
    }

    let code = deviceKey.slice(0, 8);
    if (webImportSessionsByCode.has(code)) {
      code = generatePairingCode(8);
    }
    const secretToken = randomBytes(24).toString('hex');
    const sess: WebImportSession = {
      code,
      macAddress,
      deviceKey,
      secretToken,
      createdAt: now,
      expiresAt,
      items: [],
    };
    webImportSessionsByCode.set(code, sess);
    webImportSessionsByMac.set(macLookup, sess);
    saveWebImportSessionsToDisk();

    res.json({
      code,
      macAddress,
      deviceKey,
      secretToken,
      expiresAt,
    });
  });

  app.get('/api/web-import/session/:code', (req, res) => {
    pruneWebImportSessions();
    const sess = resolveSessionByIdentifier(req.params.code);
    if (!sess) {
      res.status(404).json({ error: 'Sesija uređaja nije aktivna ili je istekla.' });
      return;
    }
    const token = typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'] : '';
    if (!verifySessionToken(sess.secretToken, token)) {
      res.status(403).json({ error: 'Nevažeći token uređaja.' });
      return;
    }
    sess.expiresAt = Date.now() + WEB_IMPORT_TTL_MS;
    res.json({
      code: sess.code,
      macAddress: sess.macAddress,
      expiresAt: sess.expiresAt,
      items: sess.items,
    });
  });

  app.post('/api/web-import/session/:code/consume', (req, res) => {
    pruneWebImportSessions();
    const sess = resolveSessionByIdentifier(req.params.code);
    if (!sess) {
      res.status(404).json({ error: 'Sesija ne postoji.' });
      return;
    }
    const token = typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'] : '';
    if (!verifySessionToken(sess.secretToken, token)) {
      res.status(403).json({ error: 'Nevažeći token uređaja.' });
      return;
    }
    const { itemIds } = (req.body || {}) as { itemIds?: string[] };
    if (Array.isArray(itemIds) && itemIds.length > 0) {
      const idSet = new Set(itemIds.map(String));
      sess.items = sess.items.filter((it) => !idSet.has(it.id));
    } else {
      sess.items = [];
    }
    saveWebImportSessionsToDisk();
    res.json({ ok: true, remaining: sess.items.length });
  });

  interface WebImportSubmissionInput {
    macAddress?: string;
    deviceKey?: string;
    code?: string;
    stalkerMacAddress?: string;
    sourceType?: string;
    type?: string;
    name?: string;
    url?: string;
    serverUrl?: string;
    m3uUrl?: string;
    username?: string;
    password?: string;
    epgUrl?: string;
    rawM3uContent?: string;
    lockWithPin?: boolean | string;
  }

  function isValidHttpUrlStrict(raw: string): boolean {
    try {
      const parsed = new URL(raw.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function escapeWebHtml(val: string): string {
    return String(val || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function processWebImportSubmission(
    body: WebImportSubmissionInput,
  ): { ok: true; itemId: string; macAddress: string; deviceKey: string; message: string } | { ok: false; status: number; error: string } {
    pruneWebImportSessions();

    const normalizedSubmittedMac = normalizeMacAddress(body.macAddress);
    const targetMacNorm = normalizeMacLookupKey(body.macAddress);
    const providedKey = normalizeDeviceKey(body.deviceKey || body.code);
    const providedCode = String(body.code || '').trim().toUpperCase();

    let sess: WebImportSession | undefined;
    if (targetMacNorm.length === 12 && normalizedSubmittedMac) {
      sess = webImportSessionsByMac.get(targetMacNorm);
      if (!sess) {
        if (providedKey.length < 6) {
          return {
            ok: false,
            status: 400,
            error: 'Unesite posebni ključ uređaja (najmanje 6 znakova) iz Wizard IPTV aplikacije.',
          };
        }
        const now = Date.now();
        let code = providedKey.slice(0, 8);
        if (webImportSessionsByCode.has(code)) {
          code = generatePairingCode(8);
        }
        sess = {
          code,
          macAddress: normalizedSubmittedMac,
          deviceKey: providedKey,
          secretToken: randomBytes(24).toString('hex'),
          createdAt: now,
          expiresAt: now + WEB_IMPORT_TTL_MS,
          items: [],
        };
        webImportSessionsByCode.set(code, sess);
        webImportSessionsByMac.set(targetMacNorm, sess);
      } else if (!verifySessionToken(sess.deviceKey, providedKey)) {
        return {
          ok: false,
          status: 403,
          error: 'Neispravan posebni ključ (kod) za navedenu MAC adresu uređaja.',
        };
      }
    } else if (providedCode) {
      sess = webImportSessionsByCode.get(providedCode);
      if (!sess) {
        return {
          ok: false,
          status: 404,
          error: 'Unesite valjanu MAC adresu uređaja i posebni ključ iz Wizard IPTV aplikacije.',
        };
      }
    } else {
      return {
        ok: false,
        status: 400,
        error: 'MAC adresa uređaja i posebni ključ (kod) su obavezni.',
      };
    }

    if (sess.items.length >= 20) {
      return {
        ok: false,
        status: 429,
        error: 'Red čekanja za ovaj uređaj je pun. Pričekajte uvoz u aplikaciji.',
      };
    }

    const rawType = String(body.sourceType || body.type || '').trim().toLowerCase();
    const sourceType: WebImportItem['sourceType'] | null =
      rawType === 'm3u' || rawType === 'm3u_url'
        ? 'm3u_url'
        : rawType === 'm3u_file'
          ? 'm3u_file'
          : rawType === 'xtream'
            ? 'xtream'
            : rawType === 'stalker'
              ? 'stalker'
              : null;

    if (!sourceType) {
      return {
        ok: false,
        status: 400,
        error: 'Odaberite ispravnu vrstu izvora (M3U, Xtream ili Stalker).',
      };
    }

    const cleanName = String(body.name || '').trim().slice(0, 120);
    const cleanUrl = String(body.url || body.m3uUrl || body.serverUrl || '').trim().slice(0, 1500);
    const cleanEpg = String(body.epgUrl || '').trim().slice(0, 1500);
    const cleanUser = String(body.username || '').trim().slice(0, 120);
    const cleanPass = String(body.password || '').trim().slice(0, 120);
    const cleanStalkerMac =
      normalizeMacAddress(body.stalkerMacAddress) || sess.macAddress;
    const rawM3u = String(body.rawM3uContent || '').trim().slice(0, 400000);
    const lockWithPin =
      body.lockWithPin === true ||
      body.lockWithPin === '1' ||
      body.lockWithPin === 'on' ||
      body.lockWithPin === 'true';

    if (sourceType === 'm3u_url') {
      if (!isValidHttpUrlStrict(cleanUrl)) {
        return { ok: false, status: 400, error: 'Unesite ispravan M3U URL (http:// ili https://).' };
      }
    } else if (sourceType === 'm3u_file') {
      if (!rawM3u || (!rawM3u.includes('#EXTM3U') && !rawM3u.includes('http'))) {
        return {
          ok: false,
          status: 400,
          error: 'Zalijepite važeći M3U sadržaj s #EXTM3U ili stream linkovima.',
        };
      }
    } else if (sourceType === 'xtream') {
      if (!isValidHttpUrlStrict(cleanUrl) || !cleanUser || !cleanPass) {
        return {
          ok: false,
          status: 400,
          error: 'Xtream poslužitelj, korisničko ime i lozinka su obavezni.',
        };
      }
    } else if (sourceType === 'stalker') {
      if (!isValidHttpUrlStrict(cleanUrl) || !/^([0-9A-Z]{2}:){5}[0-9A-Z]{2}$/.test(cleanStalkerMac)) {
        return {
          ok: false,
          status: 400,
          error: 'Unesite ispravan Stalker URL i MAC adresu (npr. ZW:IZ:A1:XX:XX:XX).',
        };
      }
    }

    if (cleanEpg && !isValidHttpUrlStrict(cleanEpg)) {
      return { ok: false, status: 400, error: 'EPG URL mora započinjati s http:// ili https://.' };
    }

    const item: WebImportItem = {
      id: `web_${Date.now()}_${randomBytes(3).toString('hex')}`,
      sourceType,
      name:
        cleanName ||
        (sourceType === 'stalker'
          ? 'Stalker Portal (Web)'
          : sourceType === 'xtream'
            ? 'Xtream Codes (Web)'
            : 'M3U Lista (Web)'),
      url: cleanUrl || undefined,
      username: cleanUser || undefined,
      password: cleanPass || undefined,
      macAddress: sourceType === 'stalker' ? cleanStalkerMac : undefined,
      epgUrl: cleanEpg || undefined,
      rawM3uContent: rawM3u || undefined,
      lockWithPin,
      createdAt: Date.now(),
    };

    sess.items.push(item);
    sess.expiresAt = Date.now() + WEB_IMPORT_TTL_MS;
    saveWebImportSessionsToDisk();
    return {
      ok: true,
      itemId: item.id,
      macAddress: sess.macAddress,
      deviceKey: sess.deviceKey,
      message: `Poslano u Wizard IPTV (${sess.macAddress})! Lista se učitava na uređaju.`,
    };
  }

  function companionPageStyles(): string {
    return `
      *{box-sizing:border-box}
      :root{color-scheme:dark;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#eff2f8;background:#070B12}
      body{margin:0;min-height:100vh;min-height:100svh;padding:32px 18px;background:radial-gradient(ellipse at 50% 0,rgba(37,99,235,.18),transparent 65%);-webkit-font-smoothing:antialiased}
      main{max-width:590px;margin:0 auto}
      .brand{display:flex;align-items:center;gap:11px;font-size:20px;font-weight:750;letter-spacing:-.4px;margin-bottom:28px}
      .brand-mark{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;color:#dbeafe;background:linear-gradient(140deg,#3b82f6,#1d4ed8);box-shadow:0 4px 20px rgba(37,99,235,.32)}
      .brand-mark svg{width:26px;height:26px}
      header{margin-bottom:22px}
      .eyebrow{display:inline-flex;align-items:center;gap:7px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#93c5fd;margin-bottom:10px}
      .status-dot{height:7px;width:7px;border-radius:50%;background:#3b82f6;box-shadow:0 0 10px rgba(59,130,246,.8)}
      h1{font-size:clamp(24px,5vw,32px);line-height:1.2;letter-spacing:-.7px;margin:0 0 8px;font-weight:750;overflow-wrap:anywhere}
      p{font-size:14px;line-height:1.6;color:#94a3b8;margin:0}
      .form-card{background:linear-gradient(145deg,#131926,#0e131e);border:1px solid #243044;border-radius:20px;box-shadow:0 24px 70px rgba(0,0,0,.45);overflow:hidden}
      .pair-section{padding:18px 24px;background:rgba(15,23,42,.65);border-bottom:1px solid #243044;display:grid;grid-template-columns:1.2fr 1fr;gap:14px}
      .source-section{padding:18px 24px;background:rgba(255,255,255,.02);border-bottom:1px solid #243044}
      .details-section{padding:8px 24px 6px}
      label{display:block;margin:16px 0 7px;font-size:12px;font-weight:600;color:#cbd5e1;letter-spacing:.2px}
      .pair-section label,.source-section label{margin-top:0}
      input,select,textarea{display:block;width:100%;min-width:0;min-height:48px;padding:12px 14px;border-radius:10px;border:1px solid #2d3a4f;background:#0a0e17;color:#f1f5f9;font:inherit;font-size:15px;transition:border-color .15s,box-shadow .15s}
      textarea{min-height:120px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
      select{cursor:pointer}
      .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
      .code-input{letter-spacing:.1em;text-transform:uppercase;font-weight:700;text-align:center}
      input:focus-visible,select:focus-visible,textarea:focus-visible{outline:0;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.2)}
      .credentials-row{display:grid;grid-template-columns:1fr 1fr;gap:14px}
      .field-group{display:none}.field-group.active{display:block}
      .field-group .hint{font-size:12px;margin-top:8px;color:#94a3b8}
      .check{display:flex;align-items:center;gap:10px;margin:18px 0 10px;font-size:13px;color:#cbd5e1;cursor:pointer}
      .check input{width:18px;height:18px;min-height:18px;margin:0}
      .submit-section{padding:20px 24px 24px}
      button,a.btn{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;min-height:50px;padding:13px 20px;border:1px solid #60a5fa;border-radius:11px;background:linear-gradient(110deg,#3b82f6,#2563eb);color:#ffffff;font:inherit;font-weight:700;font-size:15px;cursor:pointer;text-decoration:none;box-shadow:0 6px 24px rgba(37,99,235,.28)}
      button:hover,a.btn:hover{filter:brightness(1.08)}
      .warning{display:flex;align-items:flex-start;gap:11px;border:1px solid rgba(245,158,11,.25);border-radius:12px;background:rgba(245,158,11,.06);padding:13px 15px;margin-top:18px}
      .warning p{font-size:12px;line-height:1.55;color:#fcd34d}
      .warning-icon{display:grid;place-items:center;flex-shrink:0;width:18px;height:18px;border:1px solid #fbbf24;border-radius:50%;font-size:11px;font-weight:700;color:#fbbf24;margin-top:2px}
      footer{padding:18px 14px 0;color:#64748b;font-size:12px;line-height:1.6;text-align:center}
      .result{text-align:center;padding:42px 24px}
      .result p{max-width:440px;margin:0 auto 20px;color:#cbd5e1}
      .result-icon{display:grid;place-items:center;width:62px;height:62px;margin:0 auto 20px;border-radius:50%;font-size:28px;font-weight:700}
      .success{color:#6ee7b7;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.45)}
      .failure{color:#fca5a5;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.45)}
      @media(max-width:520px){.pair-section,.credentials-row{grid-template-columns:1fr;gap:10px}}
    `;
  }

  function companionBrandHeader(): string {
    return `<div class="brand"><span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="M7 9h18v11H7z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="m14 11.8 6 3.2-6 3.2v-6.4Z" fill="currentColor"/><path d="M12 24h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></span><span>Wizard IPTV</span></div>`;
  }

  function renderWebResultPage(opts: {
    success: boolean;
    title: string;
    details: string;
    retryHref?: string;
    retryLabel?: string;
  }): string {
    const kind = opts.success ? 'success' : 'failure';
    const icon = opts.success ? '&#10003;' : '!';
    const btn = opts.retryHref
      ? `<a class="btn" href="${escapeWebHtml(opts.retryHref)}">${escapeWebHtml(opts.retryLabel || 'Pokušaj ponovno')}</a>`
      : '';
    return `<!doctype html>
<html lang="hr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#070B12" />
  <title>${escapeWebHtml(opts.title)} — Wizard IPTV</title>
  <style>${companionPageStyles()}</style>
</head>
<body>
  <main>
    ${companionBrandHeader()}
    <section class="form-card result" role="${opts.success ? 'status' : 'alert'}">
      <span class="result-icon ${kind}" aria-hidden="true">${icon}</span>
      <h1>${escapeWebHtml(opts.title)}</h1>
      <p>${escapeWebHtml(opts.details)}</p>
      ${btn}
    </section>
  </main>
</body>
</html>`;
  }

  app.post('/api/web-import/submit', (req, res) => {
    const result = processWebImportSubmission((req.body || {}) as WebImportSubmissionInput);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      itemId: result.itemId,
      message: result.message,
    });
  });

  app.post('/web-unos/submit', express.urlencoded({ extended: false, limit: '512kb' }), (req, res) => {
    const body = (req.body || {}) as WebImportSubmissionInput;
    const result = processWebImportSubmission(body);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const macParam = normalizeMacAddress(body.macAddress);
    const keyParam = normalizeDeviceKey(body.deviceKey || body.code);
    const backHref =
      macParam && keyParam
        ? `/web-unos?mac=${encodeURIComponent(macParam)}&key=${encodeURIComponent(keyParam)}`
        : '/web-unos';

    if (!result.ok) {
      res.status(result.status).send(
        renderWebResultPage({
          success: false,
          title: 'Slanje nije uspjelo',
          details: result.error,
          retryHref: backHref,
          retryLabel: 'Natrag na obrazac',
        }),
      );
      return;
    }

    res.status(200).send(
      renderWebResultPage({
        success: true,
        title: 'Poslano u Wizard IPTV!',
        details: result.message,
        retryHref: `/web-unos?mac=${encodeURIComponent(result.macAddress)}&key=${encodeURIComponent(result.deviceKey)}`,
        retryLabel: 'Pošalji još jednu listu',
      }),
    );
  });

  app.get(['/web-unos', '/web-unos/:code'], (req, res) => {
    const rawMac = String(req.query.mac || '').trim();
    const prefilledMac = normalizeMacAddress(rawMac);
    const prefilledKey = normalizeDeviceKey(
      req.query.key || req.params.code || req.query.code || '',
    );

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(`<!doctype html>
<html lang="hr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#070B12" />
  <title>Wizard IPTV — Web unos lista i Stalker portala</title>
  <style>${companionPageStyles()}</style>
</head>
<body>
  <main>
    ${companionBrandHeader()}
    <header>
      <span class="eyebrow"><span class="status-dot" aria-hidden="true"></span>Web unos na daljinu</span>
      <h1>Pošaljite IPTV listu na uređaj</h1>
      <p>Provjerite MAC adresu i posebni ključ iz Wizard IPTV aplikacije, odaberite vrstu izvora i pošaljite listu izravno s mobitela ili računala.</p>
    </header>

    <div class="form-card">
      <form id="webImportForm" method="post" action="/web-unos/submit" accept-charset="utf-8">
        <div class="pair-section">
          <div>
            <label for="deviceMac">MAC adresa uređaja</label>
            <input id="deviceMac" name="macAddress" class="mono code-input" required maxlength="17" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ZW:IZ:A1:XX:XX:XX" value="${escapeWebHtml(prefilledMac)}" />
          </div>
          <div>
            <label for="deviceKey">Posebni ključ (kod)</label>
            <input id="deviceKey" name="deviceKey" class="mono code-input" required maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Npr. A7K9P2M4" value="${escapeWebHtml(prefilledKey)}" />
          </div>
        </div>

        <div class="source-section">
          <label for="sourceType">Vrsta izvora</label>
          <select id="sourceType" name="sourceType" onchange="updateType()">
            <option value="xtream">Xtream Codes (Poslužitelj + Prijava)</option>
            <option value="m3u_url" selected>M3U / M3U8 URL adresa</option>
            <option value="m3u_file">M3U tekst (zalijepi listu)</option>
            <option value="stalker">Stalker / Ministra Portal (MAC)</option>
          </select>
        </div>

        <div class="details-section">
          <label for="srcName">Naziv liste / portala (opcionalno)</label>
          <input id="srcName" name="name" autocomplete="off" placeholder="Npr. Glavna Lista ili MAG Portal" />

          <div id="secM3uUrl" class="field-group active">
            <label for="m3uUrl">M3U / M3U8 URL adresa</label>
            <input id="m3uUrl" name="m3uUrl" type="url" inputmode="url" class="mono" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="https://portal.hr/get.php?username=xxx&password=xxx&type=m3u_plus" />
            <label for="m3uEpg">EPG XMLTV URL (opcionalno)</label>
            <input id="m3uEpg" name="epgUrl" type="url" inputmode="url" class="mono" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="Automatski xml_plus ako ostavite prazno" />
          </div>

          <div id="secM3uRaw" class="field-group">
            <label for="m3uRaw">Zalijepite M3U sadržaj (#EXTM3U)</label>
            <textarea id="m3uRaw" name="rawM3uContent" rows="5" class="mono" spellcheck="false" dir="ltr" placeholder="#EXTM3U&#10;#EXTINF:-1,HRT 1&#10;https://..." disabled></textarea>
          </div>

          <div id="secServer" class="field-group">
            <label for="serverUrl">Poslužitelj / Portal URL</label>
            <input id="serverUrl" name="serverUrl" type="url" inputmode="url" class="mono" autocapitalize="none" spellcheck="false" dir="ltr" placeholder="http://portal.hr:8080" disabled />
            <div id="secXtreamCreds" class="credentials-row">
              <div>
                <label for="xtUser">Korisničko ime</label>
                <input id="xtUser" name="username" class="mono" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="korisnik" disabled />
              </div>
              <div>
                <label for="xtPass">Lozinka</label>
                <input id="xtPass" name="password" type="password" class="mono" autocomplete="current-password" placeholder="••••••••" disabled />
              </div>
            </div>
            <div id="secStalkerMac" class="field-group">
              <label for="stMac">Stalker MAC adresa (ostavite prazno za MAC uređaja)</label>
              <input id="stMac" name="stalkerMacAddress" class="mono code-input" autocapitalize="characters" spellcheck="false" dir="ltr" placeholder="ZW:IZ:A1:XX:XX:XX" value="${escapeWebHtml(prefilledMac)}" disabled />
              <p class="hint">Primjer portala: http://portal.hr/stalker_portal/c/portal.php</p>
            </div>
          </div>

          <label class="check">
            <input id="lockWithPin" name="lockWithPin" type="checkbox" value="1" />
            <span>Zaključaj ovu listu PIN-om nakon uvoza (ako je PIN postavljen)</span>
          </label>
        </div>

        <div class="submit-section">
          <button type="submit"><span>Pošalji u Wizard IPTV</span><span aria-hidden="true">&rarr;</span></button>
        </div>
      </form>
    </div>

    <aside class="warning">
      <span class="warning-icon" aria-hidden="true">!</span>
      <p>Podaci se prenose izravno vašem uparenom Wizard IPTV uređaju. Ako koristite kućni Wi-Fi na Android TV / Fire TV boxu, možete skenirati i lokalni Wi-Fi QR kod izravno bez interneta.</p>
    </aside>
    <footer>Wizard IPTV · M3U · Xtream Codes · Stalker Portal</footer>
  </main>

  <script>
    function setGroup(id, active) {
      var group = document.getElementById(id);
      if (!group) return;
      group.classList.toggle('active', active);
      group.querySelectorAll('input,select,textarea').forEach(function (el) {
        el.disabled = !active;
      });
    }
    function updateType() {
      var type = document.getElementById('sourceType').value;
      setGroup('secM3uUrl', type === 'm3u_url');
      setGroup('secM3uRaw', type === 'm3u_file');
      setGroup('secServer', type === 'xtream' || type === 'stalker');
      var creds = document.getElementById('secXtreamCreds');
      if (creds) {
        var isXtream = type === 'xtream';
        creds.style.display = isXtream ? 'grid' : 'none';
        creds.querySelectorAll('input').forEach(function (el) { el.disabled = !isXtream; });
      }
      setGroup('secStalkerMac', type === 'stalker');
    }
    var macInput = document.getElementById('deviceMac');
    if (macInput) {
      macInput.addEventListener('input', function () {
        var clean = macInput.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12);
        var pairs = clean.match(/.{1,2}/g);
        macInput.value = pairs ? pairs.join(':') : clean;
      });
    }
    updateType();
  </script>
</body>
</html>`);
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`const noop = () => {};
const sheetsMap = new Map();
export class ErrorOverlay extends HTMLElement {}
export function updateStyle(id, content) {
  if (typeof document === 'undefined') return;
  var safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(id) : String(id).replace(/"/g, '\\"');
  var style = sheetsMap.get(id) || document.querySelector('style[data-vite-dev-id="' + safeId + '"]');
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (typeof document === 'undefined') return;
  var safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(id) : String(id).replace(/"/g, '\\"');
  var style = sheetsMap.get(id) || document.querySelector('style[data-vite-dev-id="' + safeId + '"]');
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
`);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Wizard IPTV server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
