import { spawn } from 'node:child_process';
import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MAX_TEXT_BYTES = 15 * 1024 * 1024; // 15 MB cap for M3U/XMLTV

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

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Neispravan format URL adrese.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Dozvoljeni su samo http:// i https:// protokoli.');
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

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Domena nije pronađena putem DNS-a.');
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error('Ciljana domena pokazuje na privatnu IP adresu.');
    }
  }
  return parsed;
}

async function safeFetchWithMeta(
  targetUrl: string,
  init: RequestInit = {},
  maxRedirects = 3,
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    const safeUrl = await assertSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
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
): Promise<Response> {
  const { response } = await safeFetchWithMeta(targetUrl, init, maxRedirects);
  return response;
}

async function readTextWithLimit(response: Response): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_TEXT_BYTES) {
    throw new Error('Odgovor poslužitelja prelazi ograničenje od 15 MB.');
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_TEXT_BYTES) {
    throw new Error('Odgovor poslužitelja prelazi ograničenje od 15 MB.');
  }
  return new TextDecoder('utf-8').decode(buffer);
}

function detectFormat(url: string): 'm3u8' | 'ts' | 'mp4' | 'mkv' | 'unknown' {
  const lower = url.toLowerCase();
  const clean = lower.split('?')[0];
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
    format: 'm3u8' | 'ts' | 'mp4' | 'mkv' | 'unknown';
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
        detectedEpgUrl = epgMatch[1].trim();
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

    if (line.startsWith('http://') || line.startsWith('https://')) {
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
  const match = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/);
  if (!match) return Date.now();
  const [, y, m, d, hh, mm, ss, tz] = match;
  const isoBase = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  if (tz) {
    const tzFormatted = `${tz.slice(0, 3)}:${tz.slice(3)}`;
    return Date.parse(`${isoBase}${tzFormatted}`);
  }
  return Date.parse(`${isoBase}Z`);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseXmltvServer(xml: string) {
  const channelNames = new Map<string, string>();
  const channelRegex = /<channel\s+[^>]*id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/channel>/gi;
  let chMatch: RegExpExecArray | null;
  while ((chMatch = channelRegex.exec(xml)) !== null) {
    const id = decodeXmlEntities(chMatch[1]);
    const dnMatch = chMatch[2].match(/<display-name[^>]*>([\s\S]*?)<\/display-name>/i);
    if (dnMatch) {
      channelNames.set(id, decodeXmlEntities(dnMatch[1].trim()));
    }
  }

  const programs: Array<{
    id: string;
    channelId: string;
    channelName?: string;
    title: string;
    description?: string;
    category?: string;
    startMs: number;
    stopMs: number;
  }> = [];

  const progRegex = /<programme\s+([^>]*)>([\s\S]*?)<\/programme>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = progRegex.exec(xml)) !== null && programs.length < 4000) {
    const attrs = pMatch[1];
    const body = pMatch[2];
    const startAttr = attrs.match(/start=["']([^"']+)["']/i)?.[1];
    const stopAttr = attrs.match(/stop=["']([^"']+)["']/i)?.[1];
    const chanAttr = attrs.match(/channel=["']([^"']+)["']/i)?.[1];
    if (!startAttr || !stopAttr || !chanAttr) continue;

    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = body.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i);
    const catMatch = body.match(/<category[^>]*>([\s\S]*?)<\/category>/i);
    const channelId = decodeXmlEntities(chanAttr);

    programs.push({
      id: `epg_${programs.length + 1}`,
      channelId,
      channelName: channelNames.get(channelId),
      title: titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : 'Bez naslova',
      description: descMatch ? decodeXmlEntities(descMatch[1].trim()) : undefined,
      category: catMatch ? decodeXmlEntities(catMatch[1].trim()) : undefined,
      startMs: parseXmltvDate(startAttr),
      stopMs: parseXmltvDate(stopAttr),
    });
  }

  return programs;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Fetch & parse remote M3U / M3U8 playlist
  app.post('/api/iptv/fetch-m3u', async (req, res) => {
    try {
      const { url, sourceId } = req.body as { url?: string; sourceId?: string };
      if (!url || typeof url !== 'string') {
        res.status(400).json({ error: 'URL adresa liste je obavezna.' });
        return;
      }
      const response = await safeFetch(url, {
        headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
      });
      if (!response.ok) {
        res.status(502).json({ error: `Poslužitelj je vratio status ${response.status}.` });
        return;
      }
      const text = await readTextWithLimit(response);
      const parsed = parseM3uServer(text, sourceId || 'm3u_remote');
      res.json({
        channels: parsed.channels,
        detectedEpgUrl: parsed.detectedEpgUrl,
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
        headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
      });
      if (!authRes.ok) {
        res.status(502).json({ error: `Xtream API greška: HTTP ${authRes.status}` });
        return;
      }
      const authJson = (await authRes.json()) as {
        user_info?: { auth?: number; status?: string; exp_date?: string };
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
      const epgUrl = `${base}/xmltv.php?username=${encodedUser}&password=${encodedPass}`;

      res.json({
        userInfo: authJson.user_info,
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

  // Stalker Portal (portal.php) connector with MAC authentication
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
      if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
        res.status(400).json({ error: 'Neispravan format MAC adrese (npr. 00:1A:79:XX:XX:XX).' });
        return;
      }

      const normalized = portalUrl.trim().replace(/\/+$/, '');
      const endpoint = normalized.endsWith('.php') ? normalized : `${normalized}/portal.php`;
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
        Cookie: `mac=${encodeURIComponent(cleanMac)}; stb_lang=hr; timezone=Europe/Zagreb`,
        'X-User-Agent': 'Model: MAG250; Link: WiFi',
      };

      const handshakeUrl = `${endpoint}?type=stb&action=handshake&token=&JsHttpRequest=1-xml`;
      const hsRes = await safeFetch(handshakeUrl, { headers });
      if (!hsRes.ok) {
        res.status(502).json({ error: `Stalker handshake neuspješan (HTTP ${hsRes.status}).` });
        return;
      }
      const hsJson = (await hsRes.json()) as { js?: { token?: string } };
      const token = hsJson.js?.token;
      if (!token) {
        res.status(401).json({ error: 'Stalker portal nije izdao token za ovu MAC adresu.' });
        return;
      }

      const authHeaders = { ...headers, Authorization: `Bearer ${token}` };
      const listUrl = `${endpoint}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`;
      const genresUrl = `${endpoint}?type=itv&action=get_genres&JsHttpRequest=1-xml`;
      const vodCatsUrl = `${endpoint}?type=vod&action=get_categories&JsHttpRequest=1-xml`;
      const vodListUrl = `${endpoint}?type=vod&action=get_ordered_list&p=1&JsHttpRequest=1-xml`;

      const [listRes, genresRes, vodCatsRes, vodListRes] = await Promise.all([
        safeFetch(listUrl, { headers: authHeaders }),
        safeFetch(genresUrl, { headers: authHeaders }).catch(() => null),
        safeFetch(vodCatsUrl, { headers: authHeaders }).catch(() => null),
        safeFetch(vodListUrl, { headers: authHeaders }).catch(() => null),
      ]);
      if (!listRes.ok) {
        res.status(502).json({ error: `Dohvaćanje Stalker kanala nije uspjelo (HTTP ${listRes.status}).` });
        return;
      }

      const genreMap = new Map<string, string>();
      if (genresRes && genresRes.ok) {
        const gJson = (await genresRes.json().catch(() => ({}))) as {
          js?: Array<{ id: string | number; title: string }>;
        };
        for (const g of gJson.js || []) {
          genreMap.set(String(g.id), g.title);
        }
      }

      const vodCatMap = new Map<string, string>();
      if (vodCatsRes && vodCatsRes.ok) {
        const vcJson = (await vodCatsRes.json().catch(() => ({}))) as {
          js?: Array<{ id: string | number; title: string }>;
        };
        for (const c of vcJson.js || []) {
          vodCatMap.set(String(c.id), c.title);
        }
      }

      const listJson = (await listRes.json()) as {
        js?: {
          data?: Array<{
            id: string | number;
            name: string;
            cmd: string;
            logo?: string;
            tv_genre_id?: string;
            xmltv_id?: string;
          }>;
        };
      };

      const sid = sourceId || 'stalker_1';
      const rawData = listJson.js?.data || [];
      const liveChannels = rawData.slice(0, 1500).map((item, idx) => {
        const cleanCmd = (item.cmd || '').replace(/^ffmpeg\s+/i, '').trim();
        const rawGenre = genreMap.get(String(item.tv_genre_id ?? ''));
        return {
          id: `${sid}_st_${item.id ?? idx}`,
          sourceId: sid,
          name: item.name || `Stalker Kanal ${idx + 1}`,
          url: cleanCmd,
          logo: item.logo || undefined,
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
        const vodJson = (await vodListRes.json().catch(() => ({}))) as {
          js?: {
            data?: Array<{
              id: string | number;
              name: string;
              cmd?: string;
              screenshot_uri?: string;
              category_id?: string;
            }>;
          };
        };
        const rawVod = vodJson.js?.data || [];
        rawVod.slice(0, 500).forEach((item, idx) => {
          const cleanCmd = (item.cmd || '').replace(/^ffmpeg\s+/i, '').trim();
          if (!cleanCmd) return;
          const rawCat = vodCatMap.get(String(item.category_id ?? ''));
          const isSer = isSeriesStream(rawCat, cleanCmd, item.name || '');
          vodChannels.push({
            id: `${sid}_st_vod_${item.id ?? idx}`,
            sourceId: sid,
            name: item.name || `VOD Naslov ${idx + 1}`,
            url: cleanCmd,
            logo: item.screenshot_uri || undefined,
            group: normalizeChannelCategory(rawCat, item.name || '', cleanCmd, !isSer, isSer),
            contentType: isSer ? 'series' : 'vod',
            tvgId: undefined,
            format: detectFormat(cleanCmd),
          });
        });
      }

      const channels = [...liveChannels, ...vodChannels];

      res.json({
        tokenPresent: true,
        channels,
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
      const { url } = req.body as { url?: string };
      if (!url || typeof url !== 'string') {
        res.status(400).json({ error: 'EPG XMLTV URL adresa je obavezna.' });
        return;
      }
      const response = await safeFetch(url, {
        headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
      });
      if (!response.ok) {
        res.status(502).json({ error: `EPG poslužitelj vratio je status ${response.status}.` });
        return;
      }
      const xml = await readTextWithLimit(response);
      const programs = parseXmltvServer(xml);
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

  // Probe upstream stream format and HTTP availability (SSRF-safe)
  app.get('/api/iptv/probe-stream', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    try {
      const { response, finalUrl } = await safeFetchWithMeta(rawUrl, {
        headers: { 'User-Agent': 'Lavf/60.16.100' },
      });
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      let detectedFormat = detectFormat(finalUrl);
      let unexpectedTextBody = false;
      let isMpegTsVerified = false;

      if (contentType.includes('mpegurl') || contentType.includes('m3u')) {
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

      res.json({
        ok: response.ok,
        status: response.status,
        contentType,
        format: detectedFormat,
        isMpegTsVerified,
        finalUrl,
      });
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

  // Safe SSRF-checked streaming proxy for HLS (.m3u8) and TS/MP4/MKV streams
  app.get('/api/iptv/stream-proxy', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    try {
      const forwardHeaders: Record<string, string> = {
        'User-Agent': 'Lavf/60.16.100',
      };
      if (typeof req.headers.range === 'string') {
        forwardHeaders.Range = req.headers.range;
      }

      const { response: upstream, finalUrl } = await safeFetchWithMeta(rawUrl, {
        headers: forwardHeaders,
      });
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
      req.on('close', () => {
        reader.cancel().catch(() => {});
      });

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

        res.status(upstream.status);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      const acceptRanges = upstream.headers.get('accept-ranges');
      const contentRange = upstream.headers.get('content-range');
      const contentLength = upstream.headers.get('content-length');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (contentLength) res.setHeader('Content-Length', contentLength);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Stream proxy greška.',
        });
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
        headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
  }

  const imdbCache = new Map<string, { expiresAt: number; data: ImdbLookupResult | null }>();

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
    const sentences = clean.match(/[^.!?]+[.!?]+/g);
    if (sentences && sentences.length > 0) {
      const firstTwo = sentences.slice(0, 2).join(' ').trim();
      if (firstTwo.length <= 240) return firstTwo;
      return `${sentences[0].trim().slice(0, 220)}${sentences[0].trim().length > 220 ? '…' : ''}`;
    }
    return clean.length > 220 ? `${clean.slice(0, 217)}…` : clean;
  }

  function cleanMediaTitle(rawTitle: string): { query: string; yearHint?: string } {
    const yearMatch = rawTitle.match(/\b(19\d{2}|20\d{2})\b/);
    let cleaned = rawTitle
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((?:Serija\s*Test|VOD\s*Test|Test|VOD|FHD|UHD|4K|HD|SD|HR|EX-?YU|SUB|DUB|MKV|TS|MP4|HEVC|H\.?265|H\.?264|AAC|AC3|DTS|Multi)[^)]*\)/gi, ' ')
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

  app.get('/api/iptv/imdb-metadata', async (req, res) => {
    const rawTitle = req.query.title;
    const rawType = req.query.type === 'series' ? 'series' : 'vod';
    if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
      res.status(400).json({ error: 'Nedostaje parametar title.' });
      return;
    }

    const { query: cleanedTitle, yearHint } = cleanMediaTitle(rawTitle);
    const cacheKey = `${rawType}:${cleanedTitle.toLowerCase()}:${yearHint || ''}`;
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
        headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
      let cast = bestItem?.s
        ? bestItem.s
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      let genres: string[] | undefined;
      let rating: string | undefined;
      let runtime: string | undefined;
      let plot: string | undefined;
      let sourceLabel = imdbId ? 'IMDb' : undefined;

      // 1. For Series (or TV hits), query TVmaze by IMDb ID or title for rich summary/rating/genres/poster
      const isTvCandidate =
        rawType === 'series' ||
        /series|tv/i.test(bestItem?.qid || bestItem?.q || '');
      if (isTvCandidate) {
        const tvmazeUrl = imdbId
          ? `https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(imdbId)}`
          : `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanedTitle)}`;
        const tvRes = await fetch(tvmazeUrl, {
          headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
          } | null;
          if (tvData) {
            if (!bestItem?.l && tvData.name) title = tvData.name;
            if (!posterUrl && (tvData.image?.original || tvData.image?.medium)) {
              posterUrl = tvData.image.original || tvData.image.medium;
            }
            if (!year && tvData.premiered) year = tvData.premiered.slice(0, 4);
            if (tvData.genres && tvData.genres.length > 0) genres = tvData.genres;
            if (tvData.rating?.average) rating = String(tvData.rating.average);
            const rt = tvData.averageRuntime || tvData.runtime;
            if (rt) runtime = `${rt} min`;
            if (tvData.summary) {
              plot = stripHtmlTags(tvData.summary);
              sourceLabel = imdbId ? 'IMDb · TVmaze' : 'TVmaze';
            }
          }
        }
      }

      // 2. Query Wikidata by IMDb ID (P345) -> Croatian/English Wikipedia summaries for rich plot
      if (imdbId) {
        const sparql = `SELECT ?hrwiki ?enwiki WHERE { ?item wdt:P345 "${imdbId}" . OPTIONAL { ?hrwiki schema:about ?item ; schema:isPartOf <https://hr.wikipedia.org/> } OPTIONAL { ?enwiki schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } } LIMIT 1`;
        const wdRes = await fetch(
          `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
          {
            headers: {
              'User-Agent': 'StreamVault-IPTV/1.0',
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
                enwiki?: { value?: string };
              }>;
            };
          } | null;
          const binding = wdJson?.results?.bindings?.[0];
          const wikiLinks = [
            { url: binding?.hrwiki?.value, lang: 'hr' },
            { url: binding?.enwiki?.value, lang: 'en' },
          ].filter((x): x is { url: string; lang: string } => Boolean(x.url));

          for (const wiki of wikiLinks) {
            try {
              const parsed = new URL(wiki.url);
              const pageTitle = parsed.pathname.replace(/^\/wiki\//, '');
              if (!pageTitle) continue;
              const summaryRes = await fetch(
                `https://${wiki.lang}.wikipedia.org/api/rest_v1/page/summary/${pageTitle}`,
                {
                  headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
                  sourceLabel = wiki.lang === 'hr' ? 'IMDb · Wikipedia HR' : 'IMDb · Wikipedia';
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

      // 3. Fallback Wikipedia search if still missing plot
      if (!plot) {
        const searchSuffix = rawType === 'series' ? 'TV series' : 'film';
        const wikiSearchRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
            `${cleanedTitle} ${year || searchSuffix}`,
          )}&format=json&srlimit=1`,
          {
            headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
                headers: { 'User-Agent': 'StreamVault-IPTV/1.0' },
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
                sourceLabel = imdbId ? 'IMDb · Wikipedia' : 'Wikipedia';
              }
              if (!posterUrl) {
                posterUrl = sumJson?.originalimage?.source || sumJson?.thumbnail?.source;
              }
            }
          }
        }
      }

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
            cast,
            imdbUrl: imdbId ? `https://www.imdb.com/title/${imdbId}/` : undefined,
            sourceLabel: sourceLabel || 'IMDb',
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

  // Universal FFmpeg transcode endpoint (HEVC/H.265, MPEG-2, VP9, AV1, AC-3, E-AC-3, MP2, DTS, MKV, TS -> fMP4 H.264/AAC)
  const activeTranscoders = new Set<ReturnType<typeof spawn>>();
  app.get('/api/iptv/transcode-stream', async (req, res) => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || !rawUrl) {
      res.status(400).json({ error: 'Nedostaje parametar url.' });
      return;
    }

    let finalUrl: string;
    try {
      const meta = await safeFetchWithMeta(rawUrl, {
        headers: { 'User-Agent': 'Lavf/60.16.100' },
      });
      meta.response.body?.cancel().catch(() => {});
      if (!meta.response.ok) {
        res.status(502).json({
          error: `Izvorni poslužitelj vratio je HTTP ${meta.response.status}.`,
        });
        return;
      }
      finalUrl = meta.finalUrl;
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Provjera izvornog streama nije uspjela.',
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
    let probeProc: ReturnType<typeof spawn> | null = null;
    let ffmpegProc: ReturnType<typeof spawn> | null = null;

    const cleanupProcs = () => {
      clientClosed = true;
      if (probeProc) {
        try {
          probeProc.kill('SIGKILL');
        } catch {
          // ignore
        }
        probeProc = null;
      }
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

    // Quick ffprobe to check if video is already H.264 (so we can copy video and only transcode AC-3/MP2/DTS audio)
    const videoCodec = await new Promise<string>((resolve) => {
      let out = '';
      let settled = false;
      const done = (val: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => {
        if (probeProc) {
          try {
            probeProc.kill('SIGKILL');
          } catch {
            // ignore
          }
          probeProc = null;
        }
        done('');
      }, 4000);

      probeProc = spawn(
        'ffprobe',
        [
          '-protocol_whitelist',
          'http,https,tcp,tls,crypto',
          '-user_agent',
          'Lavf/60.16.100',
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_name',
          '-of',
          'default=nk=1:nw=1',
          finalUrl,
        ],
        { shell: false },
      );

      probeProc.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      probeProc.on('close', () => {
        probeProc = null;
        done(out.trim().toLowerCase());
      });
      probeProc.on('error', () => {
        probeProc = null;
        done('');
      });
    });

    if (clientClosed) return;

    const rawSeek = Number(req.query.ss);
    const seekSec =
      Number.isFinite(rawSeek) && rawSeek > 0 && rawSeek <= 86400 ? Math.floor(rawSeek) : 0;

    const copyVideo = videoCodec === 'h264';
    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'http,https,tcp,tls,crypto',
      '-user_agent',
      'Lavf/60.16.100',
      '-fflags',
      '+genpts+discardcorrupt',
      ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
      '-i',
      finalUrl,
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-sn',
      '-dn',
      ...(copyVideo
        ? ['-c:v', 'copy']
        : [
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-tune',
            'zerolatency',
            '-profile:v',
            'main',
            '-level',
            '4.0',
            '-pix_fmt',
            'yuv420p',
            '-g',
            '50',
            '-sc_threshold',
            '0',
          ]),
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      'mp4',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration',
      '1000000',
      'pipe:1',
    ];

    ffmpegProc = spawn('ffmpeg', ffmpegArgs, { shell: false });
    activeTranscoders.add(ffmpegProc);

    let sentHeader = false;
    let stderrTail = '';

    ffmpegProc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
    });

    ffmpegProc.stdout?.on('data', (chunk: Buffer) => {
      if (clientClosed) return;
      if (!sentHeader) {
        sentHeader = true;
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-StreamVault-Transcode', copyVideo ? 'copy-aac' : 'h264-aac');
      }
      if (!res.write(chunk)) {
        ffmpegProc?.stdout?.pause();
        res.once('drain', () => {
          ffmpegProc?.stdout?.resume();
        });
      }
    });

    ffmpegProc.on('close', (code) => {
      if (ffmpegProc) {
        activeTranscoders.delete(ffmpegProc);
        ffmpegProc = null;
      }
      if (clientClosed) return;
      if (!sentHeader && !res.headersSent) {
        res.status(502).json({
          error:
            stderrTail.trim() ||
            `FFmpeg transkodiranje nije moglo pokrenuti tok (izlazni kod ${code ?? 'nepoznat'}).`,
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    ffmpegProc.on('error', () => {
      if (ffmpegProc) {
        activeTranscoders.delete(ffmpegProc);
        ffmpegProc = null;
      }
      if (!clientClosed && !res.headersSent) {
        res.status(500).json({ error: 'Pokretanje FFmpeg transkodera nije uspjelo.' });
      }
    });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StreamVault IPTV server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
