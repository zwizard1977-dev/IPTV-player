import type { Channel, EpgProgram } from '../types/iptv';

export const CATEGORY_ORDER = [
  'Hrvatska',
  'SPORT',
  'FILM',
  'SERIJE',
  'DOKUMENTARNI',
  'VIJESTI',
  'DJECA',
  'GLAZBA',
  'VOD Filmovi',
  'VOD Serije',
  'VOD Domaći',
  'VOD Dokumentarni',
  'VOD Djeca',
  'VOD Ostalo',
  'Ostalo',
];

const ADULT_CONTENT_REGEX =
  /\b(adult|adults|xxx|18\+|for\s*adults?|erotic|erotika|porn|porno|playboy|hustler|brazzers|penthouse|vivid|dorcel|redlight|blue\s*hustler|private\s*tv|sex\s*(?:tv|view|club|channel)|venus\s*tv|spicy\s*tv|bangbros|reality\s*kings|naughty\s*america)\b/i;

export function isAdultContent(
  name?: string,
  group?: string,
  url?: string,
): boolean {
  const combined = `${group || ''} ${name || ''} ${(url || '').split('?')[0]}`
    .replace(/[|/_-]+/g, ' ')
    .trim();
  if (!combined) return false;
  if (ADULT_CONTENT_REGEX.test(combined)) return true;
  if (/(?:^|\s)(?:xxx|18\+)(?:\s|$)/i.test(combined)) return true;
  return false;
}

export function isSeriesStream(
  rawGroup: string | undefined,
  url?: string,
  channelName?: string,
): boolean {
  const grp = (rawGroup || '').trim();
  const name = (channelName || '').trim();
  const cleanUrl = (url || '').split('?')[0].toLowerCase();
  if (/\/series\//i.test(cleanUrl)) return true;
  if (/\b(serij|series|tv\s*shows?|axn|fox|star channel|sci-fi|syfy)\b/i.test(grp)) {
    return true;
  }
  if (/\bs\d{1,2}\s*e\d{1,2}\b/i.test(name)) return true;
  if (/\b(serij|series)\b/i.test(name)) return true;
  return false;
}

export function isVodStream(
  rawGroup: string | undefined,
  url?: string,
  channelName?: string,
): boolean {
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

export function detectContentType(
  rawGroup: string | undefined,
  url?: string,
  channelName?: string,
): 'live' | 'vod' | 'series' {
  if (isSeriesStream(rawGroup, url, channelName)) return 'series';
  if (isVodStream(rawGroup, url, channelName)) return 'vod';
  return 'live';
}

export function normalizeChannelCategory(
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

  if (
    /\b(sport|arena|sportklub|sk\s*\d|eurosport|maxsport|dazn|espn|nba|nfl|ufc|f1|nogomet|football|tenis|fight|motorsport)\b/i.test(
      hay,
    )
  ) {
    return 'SPORT';
  }
  if (
    /\b(film|movie|cinema|kino|hbo|cinestar|cinemax|filmbox|pickbox|action|thriller|komedija|horor)\b/i.test(
      hay,
    )
  ) {
    return 'FILM';
  }
  if (
    /\b(hrvatska|croatia|hrt|nova tv|doma tv|rtl|n1 hr|cmc|sportska tv|sptv|kockica|klasik tv|z1|osjecka|jabuka)\b/i.test(
      hay,
    ) ||
    /(^|\s|\|)hr(\s|\||:|$)/i.test(grp)
  ) {
    return 'Hrvatska';
  }
  if (
    /\b(dokument|docu|discovery|nat geo|national geographic|history|viasat|animal planet|science|travel|tlc)\b/i.test(
      hay,
    )
  ) {
    return 'DOKUMENTARNI';
  }
  if (
    /\b(vijesti|news|info|cnn|bbc|euronews|al jazeera|bloomberg|cnbc)\b/i.test(hay)
  ) {
    return 'VIJESTI';
  }
  if (
    /\b(djeca|kids|cartoon|nickelodeon|nick jr|minimax|disney|boomerang|baby|crtani)\b/i.test(
      hay,
    )
  ) {
    return 'DJECA';
  }
  if (/\b(glazba|music|mtv|vh1|mezzo|folk|hit)\b/i.test(hay)) {
    return 'GLAZBA';
  }

  const generic = new Set([
    '',
    'općenito',
    'general',
    'undefined',
    'uncategorized',
    'all',
    'live',
    'tv',
    'xtream uživo',
    'stalker portal',
  ]);
  if (grp && !generic.has(grp.toLowerCase())) {
    return grp;
  }
  return 'Ostalo';
}

export function detectStreamFormat(url: string): Channel['format'] {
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

export function parseM3uClient(
  rawText: string,
  sourceId: string,
): { channels: Channel[]; detectedEpgUrl: string } {
  const lines = rawText.replace(/^\uFEFF/, '').split(/\r?\n/);
  let detectedEpgUrl = '';
  const channels: Channel[] = [];

  let currentMeta: {
    name?: string;
    logo?: string;
    group?: string;
    tvgId?: string;
    tvgName?: string;
    catchupDays?: number;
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
      const catchupMatch = line.match(/catchup-days=["'](\d+)["']/i);
      const commaIndex = line.lastIndexOf(',');
      const displayName = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : 'Kanal';

      currentMeta = {
        name: displayName || tvgNameMatch?.[1] || 'Kanal',
        tvgId: tvgIdMatch?.[1]?.trim() || undefined,
        tvgName: tvgNameMatch?.[1]?.trim() || undefined,
        logo: logoMatch?.[1]?.trim() || undefined,
        group: groupMatch?.[1]?.trim() || 'Općenito',
        catchupDays: catchupMatch ? Number(catchupMatch[1]) : undefined,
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
        catchupDays: meta.catchupDays,
        format: detectStreamFormat(line),
      });
      currentMeta = null;
    }
  }

  return { channels, detectedEpgUrl };
}

function parseXmltvDateClient(raw: string): number {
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

export function parseXmltvClient(
  xmlText: string,
  epgSourceId = 'local_epg',
  epgSourceName?: string,
): EpgProgram[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('Neispravan XMLTV format datoteke.');
  }

  const channelNames = new Map<string, string>();
  const channelIcons = new Map<string, string>();
  doc.querySelectorAll('channel').forEach((el) => {
    const id = el.getAttribute('id');
    if (!id) return;
    const idKey = id.toLowerCase();
    const dn = el.querySelector('display-name')?.textContent?.trim();
    if (dn) channelNames.set(idKey, dn);
    const iconSrc = el.querySelector('icon')?.getAttribute('src')?.trim();
    if (iconSrc && /^https?:\/\//i.test(iconSrc)) {
      channelIcons.set(idKey, iconSrc);
    }
  });

  const now = Date.now();
  const staleCutoff = now - 6 * 60 * 60 * 1000;
  const futureCutoff = now + 48 * 60 * 60 * 1000;
  const perChannelCount = new Map<string, number>();
  const MAX_PER_CHANNEL = 24;
  const MAX_TOTAL_PROGRAMS = 18000;

  const programs: EpgProgram[] = [];
  const progNodes = doc.querySelectorAll('programme');
  for (let idx = 0; idx < progNodes.length && programs.length < MAX_TOTAL_PROGRAMS; idx += 1) {
    const el = progNodes[idx];
    const start = el.getAttribute('start');
    const stop = el.getAttribute('stop');
    const channelId = el.getAttribute('channel');
    if (!start || !channelId) continue;

    const startMs = parseXmltvDateClient(start);
    if (Number.isNaN(startMs)) continue;
    let stopMs = stop ? parseXmltvDateClient(stop) : NaN;
    if (Number.isNaN(stopMs)) {
      stopMs = startMs + 60 * 60 * 1000;
    }
    if (stopMs < staleCutoff || startMs > futureCutoff) continue;

    const chanKey = channelId.toLowerCase();
    const count = perChannelCount.get(chanKey) || 0;
    if (count >= MAX_PER_CHANNEL) continue;
    perChannelCount.set(chanKey, count + 1);

    const progIcon =
      el.querySelector('icon')?.getAttribute('src')?.trim() || channelIcons.get(chanKey);

    programs.push({
      id: `${epgSourceId}_epg_${programs.length + 1}`,
      channelId,
      channelName: channelNames.get(chanKey),
      channelIcon: progIcon && /^https?:\/\//i.test(progIcon) ? progIcon : undefined,
      epgSourceId,
      epgSourceName,
      title: el.querySelector('title')?.textContent?.trim() || 'Bez naslova',
      description: el.querySelector('desc')?.textContent?.trim().slice(0, 260) || undefined,
      category: el.querySelector('category')?.textContent?.trim() || undefined,
      startMs,
      stopMs,
    });
  }

  return programs;
}

export function getPublicTestPlaylistAndEpg(): {
  m3uText: string;
  xmltvText: string;
} {
  const now = new Date();
  const fmtXmlDate = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(
      d.getUTCHours(),
    )}${pad(d.getUTCMinutes())}00 +0000`;
  };

  const hourFloor = new Date(now);
  hourFloor.setUTCMinutes(0, 0, 0);
  const t0 = new Date(hourFloor.getTime() - 60 * 60 * 1000);
  const t1 = new Date(hourFloor.getTime());
  const t2 = new Date(hourFloor.getTime() + 60 * 60 * 1000);
  const t3 = new Date(hourFloor.getTime() + 2 * 60 * 60 * 1000);
  const t4 = new Date(hourFloor.getTime() + 3 * 60 * 60 * 1000);

  const m3uText = `#EXTM3U url-tvg="local-test-epg.xml"
#EXTINF:-1 tvg-id="mux.hls.1" tvg-name="Mux Live HLS Test" group-title="Hrvatska",Hrvatska Kalibracija HLS 1080p (Mux Test)
https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8
#EXTINF:-1 tvg-id="apple.bipbop.1" tvg-name="Apple HLS Broadcast" group-title="SPORT",SPORT Arena Live HLS (Apple Test)
https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8
#EXTINF:-1 tvg-id="blender.bbb.1" tvg-name="Blender Cinema MP4" group-title="VOD Filmovi",Big Buck Bunny HD (VOD Film)
https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4
#EXTINF:-1 tvg-id="blender.sintel.1" tvg-name="Sintel Cinema MP4" group-title="VOD · Animirani",Sintel 4K Test (VOD)
https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4
#EXTINF:-1 tvg-id="blender.tos.1" tvg-name="Tears of Steel Serija" group-title="SERIJE",Tears of Steel S01E01 (Serija Test)
https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4`;

  const xmltvText = `<?xml version="1.0" encoding="UTF-8"?>
<tv generator-info-name="Wizard-EPG">
  <channel id="mux.hls.1"><display-name>Mux Live HLS 1080p</display-name></channel>
  <channel id="apple.bipbop.1"><display-name>Apple BipBop HLS Stream</display-name></channel>
  <channel id="blender.bbb.1"><display-name>Big Buck Bunny HD</display-name></channel>
  <channel id="blender.sintel.1"><display-name>Sintel 4K Test</display-name></channel>

  <programme start="${fmtXmlDate(t0)}" stop="${fmtXmlDate(t1)}" channel="mux.hls.1">
    <title>Jutarnji tehnički pregled</title>
    <desc>Testni prijenos adaptivnog HLS toka u više rezolucija.</desc>
    <category>Tehnika</category>
  </programme>
  <programme start="${fmtXmlDate(t1)}" stop="${fmtXmlDate(t2)}" channel="mux.hls.1">
    <title>Prijenos uživo: Studio Kalibracija</title>
    <desc>Kontinuirani live HLS test stream za provjeru bufferinga i latencije na TV Box uređajima.</desc>
    <category>Uživo</category>
  </programme>
  <programme start="${fmtXmlDate(t2)}" stop="${fmtXmlDate(t3)}" channel="mux.hls.1">
    <title>Dokumentarni blok: Mrežni protokoli</title>
    <desc>Pregled modernih video kodeka i streaming arhitekture.</desc>
    <category>Dokumentarni</category>
  </programme>

  <programme start="${fmtXmlDate(t1)}" stop="${fmtXmlDate(t2)}" channel="apple.bipbop.1">
    <title>fMP4 Višekanalni Test</title>
    <desc>Fragmentirani MP4 HLS tok s sinkroniziranim audio zapisima.</desc>
    <category>Test</category>
  </programme>
  <programme start="${fmtXmlDate(t2)}" stop="${fmtXmlDate(t4)}" channel="apple.bipbop.1">
    <title>Noćni program: Stream Analiza</title>
    <desc>Kontinuirani test slike i zvuka za pametne televizore.</desc>
    <category>Program</category>
  </programme>

  <programme start="${fmtXmlDate(t1)}" stop="${fmtXmlDate(t3)}" channel="blender.bbb.1">
    <title>Big Buck Bunny (Animirani film)</title>
    <desc>Kratki animirani film otvorenog koda studija Blender Institute.</desc>
    <category>Film</category>
  </programme>
  <programme start="${fmtXmlDate(t1)}" stop="${fmtXmlDate(t3)}" channel="blender.sintel.1">
    <title>Sintel (Fantazijski film)</title>
    <desc>Nezavisni animirani film u visokoj razlučivosti.</desc>
    <category>Film</category>
  </programme>
</tv>`;

  return { m3uText, xmltvText };
}
