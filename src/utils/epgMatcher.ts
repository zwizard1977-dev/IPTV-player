import type { Channel, EpgProgram, EpgSource } from '../types/iptv';

export function normalizeChannelMatchKey(raw: string, stripCountry = false): string {
  if (!raw) return '';
  let text = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

  // Strip common XMLTV TLD suffixes like .hr, .rs, .ba, .tv, .com
  text = text.replace(/\.(hr|rs|srb|ba|bih|si|slo|mk|me|tv|com|net|org|eu|info)$/i, '');
  // Strip bracketed tags [HEVC], (FHD), etc.
  text = text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  // Strip leading country/bouquet prefixes like "HR:", "HR |", "EX-YU -", "VIP |"
  text = text.replace(
    /^(?:hr|cro|hrvatska|srb|rs|bih|ba|slo|si|mk|mne|ex-yu|exyu|yu|eu|de|uk|us|it|vip|fhd|hd|uhd|4k)\s*[:|\-]+\s*/i,
    '',
  );
  // Strip glued quality suffixes on digits/names like "HRT1HD" -> "HRT1", "Arena1FHD" -> "Arena1"
  text = text.replace(/(\d)(?:f?hd|uhd|4k|8k|sd|hevc)\b/gi, '$1');
  // Strip quality/codec tokens
  text = text.replace(
    /\b(?:hd|fhd|uhd|4k|8k|sd|hevc|h265|h264|vip|raw|50fps|60fps|backup|alt)\b/gi,
    ' ',
  );
  if (stripCountry) {
    text = text.replace(/\b(?:hr|cro|srb|rs|bih|ba|slo|si|mk|mne)\b/gi, ' ');
  }

  return text.replace(/[^a-z0-9]+/g, '');
}

export interface EpgIndex {
  byChannelIdLower: Map<string, Map<string, EpgProgram[]>>;
  byChannelNameLower: Map<string, Map<string, EpgProgram[]>>;
  byNormStrict: Map<string, Map<string, EpgProgram[]>>;
  byNormLoose: Map<string, Map<string, EpgProgram[]>>;
  iconByChannelIdLower: Map<string, string>;
  iconByChannelNameLower: Map<string, string>;
  iconByNormStrict: Map<string, string>;
  iconByNormLoose: Map<string, string>;
  sourceMetaById: Map<string, EpgSource>;
}

function pushBucket(
  outer: Map<string, Map<string, EpgProgram[]>>,
  key: string,
  sourceId: string,
  prog: EpgProgram,
) {
  if (!key) return;
  let inner = outer.get(key);
  if (!inner) {
    inner = new Map<string, EpgProgram[]>();
    outer.set(key, inner);
  }
  let list = inner.get(sourceId);
  if (!list) {
    list = [];
    inner.set(sourceId, list);
  }
  list.push(prog);
}

export function buildEpgIndex(programs: EpgProgram[], epgSources: EpgSource[]): EpgIndex {
  const sourceMetaById = new Map<string, EpgSource>();
  for (const s of epgSources) {
    sourceMetaById.set(s.id, s);
  }

  const byChannelIdLower = new Map<string, Map<string, EpgProgram[]>>();
  const byChannelNameLower = new Map<string, Map<string, EpgProgram[]>>();
  const byNormStrict = new Map<string, Map<string, EpgProgram[]>>();
  const byNormLoose = new Map<string, Map<string, EpgProgram[]>>();
  const iconByChannelIdLower = new Map<string, string>();
  const iconByChannelNameLower = new Map<string, string>();
  const iconByNormStrict = new Map<string, string>();
  const iconByNormLoose = new Map<string, string>();

  const hasAnySourceMeta = epgSources.length > 0;
  const fallbackPrimary = epgSources.find((s) => s.isPrimary) || epgSources[0];

  for (const prog of programs) {
    const rawSrcId = prog.epgSourceId || (fallbackPrimary ? fallbackPrimary.id : 'default');
    const srcMeta = sourceMetaById.get(rawSrcId);
    if (srcMeta && !srcMeta.enabled) continue;
    if (!srcMeta && hasAnySourceMeta && !epgSources.some((s) => s.enabled)) continue;
    const srcId = rawSrcId;

    const idLower = prog.channelId.trim().toLowerCase();
    const nameLower = (prog.channelName || '').trim().toLowerCase();

    if (idLower) {
      pushBucket(byChannelIdLower, idLower, srcId, prog);
    }
    if (nameLower) {
      pushBucket(byChannelNameLower, nameLower, srcId, prog);
    }

    const strictId = normalizeChannelMatchKey(prog.channelId, false);
    const strictName = normalizeChannelMatchKey(prog.channelName || '', false);
    if (strictId) pushBucket(byNormStrict, strictId, srcId, prog);
    if (strictName && strictName !== strictId) pushBucket(byNormStrict, strictName, srcId, prog);

    const looseId = normalizeChannelMatchKey(prog.channelId, true);
    const looseName = normalizeChannelMatchKey(prog.channelName || '', true);
    if (looseId) pushBucket(byNormLoose, looseId, srcId, prog);
    if (looseName && looseName !== looseId) pushBucket(byNormLoose, looseName, srcId, prog);

    const icon = prog.channelIcon?.trim();
    if (icon && /^https?:\/\//i.test(icon)) {
      if (idLower && (!iconByChannelIdLower.has(idLower) || srcMeta?.isPrimary)) {
        iconByChannelIdLower.set(idLower, icon);
      }
      if (nameLower && (!iconByChannelNameLower.has(nameLower) || srcMeta?.isPrimary)) {
        iconByChannelNameLower.set(nameLower, icon);
      }
      if (strictId && (!iconByNormStrict.has(strictId) || srcMeta?.isPrimary)) {
        iconByNormStrict.set(strictId, icon);
      }
      if (strictName && (!iconByNormStrict.has(strictName) || srcMeta?.isPrimary)) {
        iconByNormStrict.set(strictName, icon);
      }
      if (looseId && (!iconByNormLoose.has(looseId) || srcMeta?.isPrimary)) {
        iconByNormLoose.set(looseId, icon);
      }
      if (looseName && (!iconByNormLoose.has(looseName) || srcMeta?.isPrimary)) {
        iconByNormLoose.set(looseName, icon);
      }
    }
  }

  return {
    byChannelIdLower,
    byChannelNameLower,
    byNormStrict,
    byNormLoose,
    iconByChannelIdLower,
    iconByChannelNameLower,
    iconByNormStrict,
    iconByNormLoose,
    sourceMetaById,
  };
}

export function resolvePiconImageSrc(rawUrl?: string, forceProxy = false): string | undefined {
  const clean = (rawUrl || '').trim();
  if (!clean) return undefined;
  if (clean.startsWith('/') || clean.startsWith('data:image/')) return clean;
  if (!/^https?:\/\//i.test(clean)) return undefined;
  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  if (forceProxy || (isHttpsPage && clean.toLowerCase().startsWith('http://'))) {
    return `/api/iptv/picon?url=${encodeURIComponent(clean)}`;
  }
  return clean;
}

export function getEpgPiconForChannel(
  channel: Pick<Channel, 'name' | 'tvgId' | 'tvgName'> | null,
  index: EpgIndex,
): string | undefined {
  if (!channel) return undefined;
  const tvgIdLower = (channel.tvgId || '').trim().toLowerCase();
  const tvgNameLower = (channel.tvgName || '').trim().toLowerCase();
  const nameLower = channel.name.trim().toLowerCase();

  if (tvgIdLower) {
    const byId =
      index.iconByChannelIdLower.get(tvgIdLower) ||
      index.iconByChannelNameLower.get(tvgIdLower);
    if (byId) return byId;
  }
  if (tvgNameLower) {
    const byTvgName =
      index.iconByChannelIdLower.get(tvgNameLower) ||
      index.iconByChannelNameLower.get(tvgNameLower);
    if (byTvgName) return byTvgName;
  }
  if (nameLower) {
    const byName =
      index.iconByChannelIdLower.get(nameLower) ||
      index.iconByChannelNameLower.get(nameLower);
    if (byName) return byName;
  }

  for (const raw of [channel.tvgId || '', channel.tvgName || '', channel.name]) {
    const strict = normalizeChannelMatchKey(raw, false);
    if (strict.length >= 2) {
      const hit = index.iconByNormStrict.get(strict);
      if (hit) return hit;
    }
  }
  for (const raw of [channel.tvgId || '', channel.tvgName || '', channel.name]) {
    const loose = normalizeChannelMatchKey(raw, true);
    if (loose.length >= 2) {
      const hit = index.iconByNormLoose.get(loose);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function resolveChannelPicon(
  channel: Channel | null,
  index: EpgIndex,
): string | undefined {
  if (!channel) return undefined;
  const direct = (channel.logo || '').trim();
  if (direct && (/^https?:\/\//i.test(direct) || direct.startsWith('/'))) {
    return direct;
  }
  return getEpgPiconForChannel(channel, index);
}

export interface BestChannelEpgResult {
  sourceId: string | null;
  sourceName: string | null;
  isPrimarySource: boolean;
  current: EpgProgram | null;
  next: EpgProgram | null;
  programs: EpgProgram[];
  score: number;
}

interface CandidateBucket {
  programs: EpgProgram[];
  matchWeight: number;
}

export function selectBestEpgForChannel(
  channel: Channel | null,
  index: EpgIndex,
  nowMs = Date.now(),
): BestChannelEpgResult {
  if (!channel) {
    return {
      sourceId: null,
      sourceName: null,
      isPrimarySource: false,
      current: null,
      next: null,
      programs: [],
      score: 0,
    };
  }

  const candidates = new Map<string, CandidateBucket>();
  const addFromMap = (
    map: Map<string, Map<string, EpgProgram[]>>,
    key: string,
    weight: number,
  ) => {
    if (!key) return;
    const perSource = map.get(key);
    if (!perSource) return;
    perSource.forEach((progs, srcId) => {
      const existing = candidates.get(srcId);
      if (!existing || weight > existing.matchWeight) {
        candidates.set(srcId, { programs: progs, matchWeight: weight });
      }
    });
  };

  const tvgIdLower = (channel.tvgId || '').trim().toLowerCase();
  const tvgNameLower = (channel.tvgName || '').trim().toLowerCase();
  const nameLower = channel.name.trim().toLowerCase();

  // Tier 3: Exact tvgId match
  if (tvgIdLower) {
    addFromMap(index.byChannelIdLower, tvgIdLower, 100);
    addFromMap(index.byChannelNameLower, tvgIdLower, 85);
  }
  // Tier 2: Exact tvgName / channel name match
  if (tvgNameLower) {
    addFromMap(index.byChannelIdLower, tvgNameLower, 80);
    addFromMap(index.byChannelNameLower, tvgNameLower, 78);
  }
  if (nameLower) {
    addFromMap(index.byChannelIdLower, nameLower, 76);
    addFromMap(index.byChannelNameLower, nameLower, 75);
  }

  // Tier 1: Normalized match
  const normStrictKeys = Array.from(
    new Set(
      [channel.name, channel.tvgName || '', channel.tvgId || '']
        .map((k) => normalizeChannelMatchKey(k, false))
        .filter((k) => k.length >= 2),
    ),
  );
  for (const key of normStrictKeys) {
    addFromMap(index.byNormStrict, key, 55);
  }

  const normLooseKeys = Array.from(
    new Set(
      [channel.name, channel.tvgName || '', channel.tvgId || '']
        .map((k) => normalizeChannelMatchKey(k, true))
        .filter((k) => k.length >= 2),
    ),
  );
  for (const key of normLooseKeys) {
    addFromMap(index.byNormLoose, key, 40);
  }

  if (candidates.size === 0) {
    return {
      sourceId: null,
      sourceName: null,
      isPrimarySource: false,
      current: null,
      next: null,
      programs: [],
      score: 0,
    };
  }

  let best: BestChannelEpgResult | null = null;

  candidates.forEach((bucket, srcId) => {
    const srcMeta = index.sourceMetaById.get(srcId);
    const isPrimary = Boolean(srcMeta?.isPrimary);
    const sorted = bucket.programs.slice().sort((a, b) => a.startMs - b.startMs);

    const current = sorted.find((p) => nowMs >= p.startMs && nowMs < p.stopMs) || null;
    const next = sorted.find((p) => p.startMs >= (current ? current.stopMs : nowMs)) || null;
    const upcomingCount = sorted.filter((p) => p.stopMs >= nowMs).length;

    let score = bucket.matchWeight;
    if (isPrimary) score += 40;
    if (current) score += 60;
    if (next) score += 15;
    if (current?.description || next?.description) {
      score += 20;
    } else if (sorted.some((p) => Boolean(p.description))) {
      score += 10;
    }
    if (current?.category || next?.category) score += 5;
    score += Math.min(15, upcomingCount * 2);

    if (!best || score > best.score) {
      best = {
        sourceId: srcId,
        sourceName: srcMeta?.name || sorted[0]?.epgSourceName || 'EPG izvor',
        isPrimarySource: isPrimary,
        current,
        next,
        programs: sorted,
        score,
      };
    }
  });

  return (
    best || {
      sourceId: null,
      sourceName: null,
      isPrimarySource: false,
      current: null,
      next: null,
      programs: [],
      score: 0,
    }
  );
}
