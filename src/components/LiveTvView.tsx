import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  ExternalLink,
  Film,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Palette,
  Play,
  Radio,
  RefreshCw,
  Search,
  Server,
  Star,
  Tv,
  Unlock,
  User,
  X,
} from 'lucide-react';
import type {
  ActorProfile,
  Channel,
  DecoderMode,
  EpgProgram,
  EpgSource,
  ImdbMetadata,
  PlaylistSource,
  StreamFormat,
  UiThemeId,
  VideoUpscaleMode,
} from '../types/iptv';
import {
  buildEpgIndex,
  getEpgPiconForChannel,
  resolveChannelPicon,
  resolvePiconImageSrc,
  selectBestEpgForChannel,
} from '../utils/epgMatcher';
import {
  CATEGORY_ORDER,
  detectContentType,
  isAdultContent,
  normalizeChannelCategory,
} from '../utils/m3uParser';
import { VideoPlayer, type QuickDrawerChannelItem } from './VideoPlayer';
import { focusElementForTv, isOkRemoteKey } from '../utils/tvSpatialNav';

interface LiveTvViewProps {
  mode: 'live' | 'vod' | 'series';
  catalogResetSignal?: number;
  sources: PlaylistSource[];
  selectedSourceId: string;
  unlockedSourceIds: string[];
  isRefreshingSource?: boolean;
  channels: Channel[];
  epgPrograms: EpgProgram[];
  epgSources: EpgSource[];
  activeChannel: Channel | null;
  favorites: string[];
  preferredFormat: StreamFormat;
  decoderMode: DecoderMode;
  prefer4k: boolean;
  videoUpscaleMode: VideoUpscaleMode;
  uiTheme: UiThemeId;
  useStreamProxy: boolean;
  hideAdultContent: boolean;
  onSelectSource: (sourceId: string) => void;
  onUnlockSource: (sourceId: string, pin: string) => Promise<boolean>;
  onLockSource: (sourceId: string) => void;
  onRefreshSelectedSource: (sourceId: string) => void;
  onSelectChannel: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
  onToggleProxy: () => void;
  onChangeUpscaleMode: (mode: VideoUpscaleMode) => void;
  onCycleTheme: () => void;
  onLoadTestStreams: () => void;
  onOpenSourcesTab: () => void;
}

function formatSourceCompactMeta(src: PlaylistSource): string | null {
  const parts: string[] = [];
  if (src.expDateIso === 'unlimited') {
    parts.push('Neograničeno');
  } else if (src.expDateIso) {
    const ms = Date.parse(src.expDateIso);
    if (!Number.isNaN(ms)) {
      parts.push(`Do ${new Date(ms).toLocaleDateString('hr-HR')}`);
    }
  }
  if (typeof src.maxConnections === 'number') {
    parts.push(
      src.maxConnections === 0 ? 'Neogr. kor.' : `${src.maxConnections} kor.`,
    );
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function LiveTvView({
  mode,
  catalogResetSignal = 0,
  sources,
  selectedSourceId,
  unlockedSourceIds,
  isRefreshingSource = false,
  channels,
  epgPrograms,
  epgSources,
  activeChannel,
  favorites,
  preferredFormat,
  decoderMode,
  prefer4k,
  videoUpscaleMode,
  uiTheme,
  useStreamProxy,
  hideAdultContent,
  onSelectSource,
  onUnlockSource,
  onLockSource,
  onRefreshSelectedSource,
  onSelectChannel,
  onToggleFavorite,
  onToggleProxy,
  onChangeUpscaleMode,
  onCycleTheme,
  onLoadTestStreams,
  onOpenSourcesTab,
}: LiveTvViewProps) {
  const [search, setSearch] = useState('');
  const [openedGroup, setOpenedGroup] = useState<string | null>('Sve');
  const [mobilePane, setMobilePane] = useState<'categories' | 'channels'>('channels');
  const [visibleCount, setVisibleCount] = useState(80);
  const [piconStages, setPiconStages] = useState<
    Record<string, 'direct' | 'proxy' | 'epg' | 'none'>
  >({});
  const [failedLogos, setFailedLogos] = useState<Record<string, boolean>>({});
  const [posterCache, setPosterCache] = useState<Record<string, string | null>>({});
  const fetchedPosterIdsRef = useRef<Set<string>>(new Set());
  const [imdbMeta, setImdbMeta] = useState<ImdbMetadata | null>(null);
  const [imdbLoading, setImdbLoading] = useState(false);
  const [posterError, setPosterError] = useState(false);
  const [selectedActorName, setSelectedActorName] = useState<string | null>(null);
  const [actorProfile, setActorProfile] = useState<ActorProfile | null>(null);
  const [actorLoading, setActorLoading] = useState(false);
  const [actorPhotoError, setActorPhotoError] = useState(false);
  const [seriesInfoFallback, setSeriesInfoFallback] = useState<{
    plot?: string;
    cover?: string;
    rating?: string;
    genre?: string;
    cast?: string;
    director?: string;
    releaseDate?: string;
  } | null>(null);
  const [epgClockTick, setEpgClockTick] = useState(() => Math.floor(Date.now() / 60000));
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [epgOverlayOpen, setEpgOverlayOpen] = useState(false);
  const [liveViewMode, setLiveViewMode] = useState<'player' | 'timeline'>('player');
  const [catalogLayout, setCatalogLayout] = useState<'grid' | 'list'>('grid');
  const [catalogPlayerOpen, setCatalogPlayerOpen] = useState(false);
  const [timelineOffsetHours, setTimelineOffsetHours] = useState(0);
  const [timelineSelected, setTimelineSelected] = useState<{
    channel: Channel;
    program: EpgProgram;
  } | null>(null);
  const leftEpgCardRef = useRef<HTMLDivElement | null>(null);
  const channelListRef = useRef<HTMLDivElement | null>(null);
  const prevModeRef = useRef<'live' | 'vod' | 'series'>(mode);
  const liveGroupRef = useRef<string | null>('Sve');
  const liveSearchRef = useRef<string>('');
  const liveScrollTopRef = useRef<number>(0);
  const pendingLiveRestoreRef = useRef<boolean>(false);

  useEffect(() => {
    if (mode !== 'live' || !activeChannel) {
      setEpgOverlayOpen(false);
    }
  }, [activeChannel, mode]);

  useEffect(() => {
    setCatalogPlayerOpen(false);
  }, [mode, catalogResetSignal]);

  useEffect(() => {
    setTimelineOffsetHours(0);
    setTimelineSelected(null);
  }, [mode, selectedSourceId]);

  useEffect(() => {
    setPinInput('');
    setPinError(null);
  }, [selectedSourceId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setEpgClockTick(Math.floor(Date.now() / 60000));
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  const handleSeriesInfoLoaded = useCallback(
    (
      info: {
        plot?: string;
        cover?: string;
        rating?: string;
        genre?: string;
        cast?: string;
        director?: string;
        releaseDate?: string;
      } | null,
    ) => {
      setSeriesInfoFallback(info);
    },
    [],
  );

  useEffect(() => {
    setPosterError(false);
    setImdbMeta(null);
    if (!activeChannel || (mode !== 'vod' && mode !== 'series')) {
      setImdbLoading(false);
      return;
    }

    let cancelled = false;
    setImdbLoading(true);
    fetch(
      `/api/iptv/imdb-metadata?title=${encodeURIComponent(activeChannel.name)}&type=${mode}`,
    )
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { metadata?: ImdbMetadata | null };
        return json.metadata || null;
      })
      .then((meta) => {
        if (!cancelled) {
          setImdbMeta(meta);
          if (meta?.posterUrl && activeChannel) {
            fetchedPosterIdsRef.current.add(activeChannel.id);
            setPosterCache((prev) => ({
              ...prev,
              [activeChannel.id]: meta.posterUrl || null,
            }));
          }
        }
      })
      .catch(() => {
        if (!cancelled) setImdbMeta(null);
      })
      .finally(() => {
        if (!cancelled) setImdbLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeChannel?.id, activeChannel?.name, mode]);

  useEffect(() => {
    setSelectedActorName(null);
    setActorProfile(null);
  }, [activeChannel?.id, mode]);

  useEffect(() => {
    if (!selectedActorName) {
      setActorProfile(null);
      setActorLoading(false);
      return;
    }
    let cancelled = false;
    setActorLoading(true);
    setActorPhotoError(false);
    setActorProfile(null);

    fetch(`/api/iptv/imdb-actor?name=${encodeURIComponent(selectedActorName)}`)
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { profile?: ActorProfile | null };
        return json.profile || null;
      })
      .then((profile) => {
        if (!cancelled) setActorProfile(profile);
      })
      .catch(() => {
        if (!cancelled) setActorProfile(null);
      })
      .finally(() => {
        if (!cancelled) setActorLoading(false);
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedActorName(null);
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedActorName]);

  const visibleSources = useMemo(() => {
    if (!hideAdultContent) return sources;
    return sources.filter((s) => !isAdultContent(s.name, '', s.url));
  }, [hideAdultContent, sources]);

  const hiddenSourceIdsSet = useMemo(() => {
    if (!hideAdultContent) return new Set<string>();
    return new Set(
      sources.filter((s) => isAdultContent(s.name, '', s.url)).map((s) => s.id),
    );
  }, [hideAdultContent, sources]);

  const categorizedChannels = useMemo(() => {
    return channels
      .filter((c) => {
        if (!hideAdultContent) return true;
        if (hiddenSourceIdsSet.has(c.sourceId)) return false;
        return !isAdultContent(c.name, c.group, c.url);
      })
      .map((c) => {
        const contentType = c.contentType || detectContentType(c.group, c.url, c.name);
        return {
          ...c,
          contentType,
          group: normalizeChannelCategory(
            c.group,
            c.name,
            c.url,
            contentType === 'vod',
            contentType === 'series',
          ),
        };
      });
  }, [channels, hiddenSourceIdsSet, hideAdultContent]);

  const lockedSourceIdsSet = useMemo(
    () =>
      new Set(
        visibleSources
          .filter((s) => s.isLocked && !unlockedSourceIds.includes(s.id))
          .map((s) => s.id),
      ),
    [unlockedSourceIds, visibleSources],
  );

  const sourceScopedChannels = useMemo(() => {
    const unlockedOnly = categorizedChannels.filter(
      (c) => !lockedSourceIdsSet.has(c.sourceId),
    );
    if (!selectedSourceId || selectedSourceId === 'all') return unlockedOnly;
    return unlockedOnly.filter((c) => c.sourceId === selectedSourceId);
  }, [categorizedChannels, lockedSourceIdsSet, selectedSourceId]);

  const scopeChannels = useMemo(() => {
    return sourceScopedChannels.filter((c) => c.contentType === mode);
  }, [mode, sourceScopedChannels]);

  const groupedSources = useMemo(() => {
    const stalker = visibleSources.filter((s) => s.sourceType === 'stalker');
    const xtream = visibleSources.filter((s) => s.sourceType === 'xtream');
    const m3u = visibleSources.filter(
      (s) => s.sourceType === 'm3u_url' || s.sourceType === 'm3u_file',
    );
    return { stalker, xtream, m3u };
  }, [visibleSources]);

  const activeSourceObj = useMemo(
    () =>
      selectedSourceId !== 'all'
        ? visibleSources.find((s) => s.id === selectedSourceId)
        : undefined,
    [selectedSourceId, visibleSources],
  );

  const isSelectedSourceLocked = Boolean(
    activeSourceObj && lockedSourceIdsSet.has(activeSourceObj.id),
  );

  const groups = useMemo(() => {
    const counts = new Map<string, number>();

    scopeChannels.forEach((c) => {
      counts.set(c.group, (counts.get(c.group) || 0) + 1);
    });

    const sortedGroups = Array.from(counts.keys()).sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'hr');
    });

    const list = ['Sve', 'Favoriti', ...sortedGroups];
    return { list, sortedGroups, counts };
  }, [scopeChannels]);

  const favoritesSet = useMemo(() => new Set(favorites), [favorites]);

  const favoriteCount = useMemo(
    () => scopeChannels.filter((c) => favoritesSet.has(c.id)).length,
    [favoritesSet, scopeChannels],
  );

  // Track Live TV category & search separately so VOD/Series browsing doesn't lose Live TV position
  useEffect(() => {
    if (mode === 'live') {
      liveGroupRef.current = openedGroup;
      liveSearchRef.current = search;
    }
  }, [mode, openedGroup, search]);

  useEffect(() => {
    const prevMode = prevModeRef.current;
    if (prevMode === mode) return;
    if (prevMode === 'live') {
      if (channelListRef.current) {
        liveScrollTopRef.current = channelListRef.current.scrollTop;
      }
      setOpenedGroup('Sve');
      setSearch('');
    } else if (mode === 'live') {
      pendingLiveRestoreRef.current = true;
      setOpenedGroup(liveGroupRef.current ?? 'Sve');
      setSearch(liveSearchRef.current ?? '');
    } else {
      setOpenedGroup('Sve');
      setSearch('');
    }
    prevModeRef.current = mode;
  }, [mode]);

  const activeOpenedGroup = useMemo(() => {
    if (!openedGroup) return null;
    if (groups.list.includes(openedGroup)) return openedGroup;
    return 'Sve';
  }, [groups.list, openedGroup]);

  useEffect(() => {
    setVisibleCount((prev) => (mode === 'live' ? Math.max(80, prev) : 80));
  }, [activeOpenedGroup, mode, search, selectedSourceId]);

  const filteredChannels = useMemo(() => {
    if (!activeOpenedGroup) return [];
    const q = search.trim().toLowerCase();
    return scopeChannels.filter((c) => {
      if (activeOpenedGroup === 'Favoriti' && !favoritesSet.has(c.id)) return false;
      if (
        activeOpenedGroup !== 'Sve' &&
        activeOpenedGroup !== 'Favoriti' &&
        c.group !== activeOpenedGroup
      ) {
        return false;
      }
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.group.toLowerCase().includes(q);
    });
  }, [activeOpenedGroup, favoritesSet, scopeChannels, search]);

  // Automatically expand rendered slice if active live channel is further down the list
  useEffect(() => {
    if (mode !== 'live' || !activeChannel) return;
    const activeIdx = filteredChannels.findIndex((c) => c.id === activeChannel.id);
    if (activeIdx >= 0 && activeIdx >= visibleCount) {
      setVisibleCount(Math.max(80, activeIdx + 30));
    }
  }, [activeChannel, filteredChannels, mode, visibleCount]);

  const visibleChannels = useMemo(
    () => filteredChannels.slice(0, visibleCount),
    [filteredChannels, visibleCount],
  );

  // Restore scroll position & scroll active live channel into view when returning from VOD/Series or on load
  useEffect(() => {
    if (mode !== 'live' || !activeChannel) return;
    const container = channelListRef.current;
    if (!container) return;

    const activeIdx = filteredChannels.findIndex((c) => c.id === activeChannel.id);
    if (activeIdx >= 0 && activeIdx >= visibleCount) return;

    const raf1 = window.requestAnimationFrame(() => {
      const el = channelListRef.current;
      if (!el) return;
      if (pendingLiveRestoreRef.current && liveScrollTopRef.current > 0) {
        el.scrollTop = liveScrollTopRef.current;
      }
      const selectedRow = el.querySelector(
        '[data-channel-row="true"][data-selected="true"]',
      ) as HTMLElement | null;
      if (selectedRow) {
        const containerRect = el.getBoundingClientRect();
        const rowRect = selectedRow.getBoundingClientRect();
        const outOfView =
          rowRect.top < containerRect.top || rowRect.bottom > containerRect.bottom;
        if (outOfView || !pendingLiveRestoreRef.current) {
          selectedRow.scrollIntoView({ block: 'center', behavior: 'auto' });
        }
      }
      pendingLiveRestoreRef.current = false;
    });

    return () => window.cancelAnimationFrame(raf1);
  }, [activeChannel?.id, filteredChannels.length, mode, visibleCount]);

  const epgIndex = useMemo(
    () => buildEpgIndex(epgPrograms, epgSources),
    [epgPrograms, epgSources],
  );

  const bestActiveEpg = useMemo(
    () => selectBestEpgForChannel(activeChannel, epgIndex),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeChannel, epgIndex, epgClockTick],
  );
  const currentProgram = bestActiveEpg.current;
  const nextProgram = bestActiveEpg.next;
  const activeEpgSourceName = bestActiveEpg.sourceName;

  const nextFourPrograms = useMemo(() => {
    const nowMs = Date.now();
    const threshold = currentProgram ? currentProgram.stopMs - 60_000 : nowMs;
    const list = bestActiveEpg.programs
      .filter((p) => p.id !== currentProgram?.id && p.startMs >= threshold)
      .sort((a, b) => a.startMs - b.startMs);
    if (list.length > 0) return list.slice(0, 4);
    return nextProgram ? [nextProgram] : [];
  }, [bestActiveEpg.programs, currentProgram, nextProgram]);

  const epgOverlayPrograms = useMemo(() => {
    const nowMs = Date.now();
    const threshold = currentProgram ? currentProgram.stopMs - 60_000 : nowMs;
    const upcoming = bestActiveEpg.programs
      .filter((p) => p.id !== currentProgram?.id && p.startMs >= threshold)
      .sort((a, b) => a.startMs - b.startMs);
    if (currentProgram) return [currentProgram, ...upcoming];
    if (upcoming.length > 0) return upcoming;
    return nextProgram ? [nextProgram] : [];
  }, [bestActiveEpg.programs, currentProgram, nextProgram]);

  const handleStepChannel = useCallback(
    (delta: -1 | 1) => {
      const pool = filteredChannels.length > 0 ? filteredChannels : scopeChannels;
      if (pool.length === 0) return;
      const idx = activeChannel ? pool.findIndex((c) => c.id === activeChannel.id) : -1;
      const nextIdx =
        idx === -1 ? 0 : (idx + delta + pool.length) % pool.length;
      onSelectChannel(pool[nextIdx]);
    },
    [activeChannel, filteredChannels, onSelectChannel, scopeChannels],
  );

  useEffect(() => {
    if (mode !== 'live') return;
    const onTvChannelEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ key?: string }>).detail;
      if (detail?.key === 'channel_up') {
        handleStepChannel(-1);
      } else if (detail?.key === 'channel_down') {
        handleStepChannel(1);
      }
    };
    const onGlobalChannelKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ChannelUp') {
        e.preventDefault();
        handleStepChannel(-1);
      } else if (e.key === 'ChannelDown') {
        e.preventDefault();
        handleStepChannel(1);
      }
    };
    window.addEventListener('wizard-tv-key', onTvChannelEvent);
    window.addEventListener('keydown', onGlobalChannelKey);
    return () => {
      window.removeEventListener('wizard-tv-key', onTvChannelEvent);
      window.removeEventListener('keydown', onGlobalChannelKey);
    };
  }, [handleStepChannel, mode]);

  const focusChannelColumn = useCallback(() => {
    const tryFocus = () => {
      const pinField = document.querySelector(
        'section input[type="password"]',
      ) as HTMLElement | null;
      if (pinField) {
        focusElementForTv(pinField);
        return;
      }
      const selected = document.querySelector(
        '[data-channel-row="true"][data-selected="true"]',
      ) as HTMLElement | null;
      const firstRow = document.querySelector(
        '[data-channel-row="true"]',
      ) as HTMLElement | null;
      const firstPoster = document.querySelector(
        '[data-poster-card="true"]',
      ) as HTMLElement | null;
      const fallbackBtn = document.querySelector(
        'section button:not(:disabled)',
      ) as HTMLElement | null;
      focusElementForTv(selected || firstRow || firstPoster || fallbackBtn);
    };
    window.requestAnimationFrame(() => {
      tryFocus();
    });
  }, []);

  const focusCategoryColumn = useCallback(() => {
    const activeCat = document.querySelector(
      '[data-category-btn="true"][aria-current="true"]',
    ) as HTMLElement | null;
    const firstCat = document.querySelector(
      '[data-category-btn="true"]',
    ) as HTMLElement | null;
    focusElementForTv(activeCat || firstCat);
  }, []);

  const handleCol1KeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>, onActivate?: () => void) => {
      const nativeEvent = e.nativeEvent;
      if (isOkRemoteKey(nativeEvent) && onActivate) {
        e.preventDefault();
        onActivate();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const aside = e.currentTarget.closest('aside');
        if (!aside) return;
        const items = Array.from(
          aside.querySelectorAll<HTMLElement>('[data-source-btn="true"], [data-category-btn="true"]'),
        ).filter((el) => el.offsetParent !== null);
        const curIdx = items.indexOf(e.currentTarget);
        if (curIdx >= 0) {
          const nextIdx = e.key === 'ArrowDown' ? curIdx + 1 : curIdx - 1;
          if (nextIdx >= 0 && nextIdx < items.length) {
            e.preventDefault();
            focusElementForTv(items[nextIdx]);
          }
          // When ArrowUp at curIdx === 0, leave un-prevented so App spatial nav reaches Top Bar
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (onActivate) {
          onActivate();
        }
        window.setTimeout(() => focusChannelColumn(), 35);
      }
    },
    [focusChannelColumn],
  );

  const currentProgramInfoMap = useMemo(() => {
    const map = new Map<string, { title: string; progressPct: number; programs: EpgProgram[] }>();
    if (epgPrograms.length === 0 || visibleChannels.length === 0) return map;
    const now = Date.now();
    for (const ch of visibleChannels) {
      const best = selectBestEpgForChannel(ch, epgIndex, now);
      if (best.current?.title) {
        const span = best.current.stopMs - best.current.startMs;
        const pct =
          span > 0
            ? Math.max(0, Math.min(100, ((now - best.current.startMs) / span) * 100))
            : 0;
        map.set(ch.id, {
          title: best.current.title,
          progressPct: pct,
          programs: best.programs,
        });
      } else if (best.programs.length > 0) {
        map.set(ch.id, {
          title: '',
          progressPct: 0,
          programs: best.programs,
        });
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleChannels, epgIndex, epgPrograms.length, epgClockTick]);

  const activeChannelNumber = useMemo(() => {
    if (!activeChannel) return undefined;
    const pool = filteredChannels.length > 0 ? filteredChannels : scopeChannels;
    const idx = pool.findIndex((c) => c.id === activeChannel.id);
    return idx >= 0 ? idx + 1 : undefined;
  }, [activeChannel, filteredChannels, scopeChannels]);

  const quickDrawerChannels = useMemo<QuickDrawerChannelItem[]>(() => {
    if (mode !== 'live') return [];
    const pool = visibleChannels.length > 0 ? visibleChannels : scopeChannels.slice(0, 80);
    return pool.slice(0, 120).map((ch, idx) => {
      const info = currentProgramInfoMap.get(ch.id);
      return {
        channel: ch,
        channelNumber: idx + 1,
        currentTitle: info?.title || null,
        progressPct: info?.progressPct,
        isFavorite: favoritesSet.has(ch.id),
      };
    });
  }, [currentProgramInfoMap, favoritesSet, mode, scopeChannels, visibleChannels]);

  useEffect(() => {
    if (mode !== 'vod' && mode !== 'series') return;
    const candidates = visibleChannels
      .slice(0, 40)
      .filter((ch) => !ch.logo && !fetchedPosterIdsRef.current.has(ch.id));
    if (candidates.length === 0) return;

    let cancelled = false;
    candidates.forEach((ch) => fetchedPosterIdsRef.current.add(ch.id));

    const runBatches = async () => {
      for (let i = 0; i < candidates.length; i += 4) {
        if (cancelled) return;
        const batch = candidates.slice(i, i + 4);
        const results = await Promise.all(
          batch.map(async (ch) => {
            try {
              const res = await fetch(
                `/api/iptv/imdb-metadata?title=${encodeURIComponent(ch.name)}&type=${mode}&lite=1`,
              );
              if (!res.ok) return { id: ch.id, posterUrl: null as string | null };
              const json = (await res.json()) as { metadata?: ImdbMetadata | null };
              return { id: ch.id, posterUrl: json.metadata?.posterUrl || null };
            } catch {
              return { id: ch.id, posterUrl: null as string | null };
            }
          }),
        );
        if (cancelled) return;
        setPosterCache((prev) => {
          const next = { ...prev };
          for (const item of results) {
            next[item.id] = item.posterUrl;
          }
          return next;
        });
      }
    };

    runBatches();
    return () => {
      cancelled = true;
    };
  }, [filteredChannels, mode]);

  const similarLocalChannels = useMemo(() => {
    if (!activeChannel || (mode !== 'vod' && mode !== 'series')) return [];
    const activeGenres = [
      ...(imdbMeta?.genres || []),
      ...(seriesInfoFallback?.genre ? seriesInfoFallback.genre.split(',') : []),
      ...(activeChannel.genre ? activeChannel.genre.split(',') : []),
    ]
      .map((g) => g.trim().toLowerCase())
      .filter((g) => g.length > 2);
    const activeWords = activeChannel.name
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 3);

    return scopeChannels
      .filter((c) => c.id !== activeChannel.id)
      .map((c) => {
        let score = 0;
        if (c.group === activeChannel.group) score += 3;
        const hay = `${c.name} ${c.group} ${c.genre || ''} ${c.plot || ''}`.toLowerCase();
        for (const g of activeGenres) {
          if (hay.includes(g)) score += 4;
        }
        for (const w of activeWords) {
          if (hay.includes(w)) score += 1;
        }
        if (
          imdbMeta?.director &&
          c.director &&
          c.director.toLowerCase().includes(imdbMeta.director.toLowerCase())
        ) {
          score += 5;
        }
        return { channel: c, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((item) => item.channel);
  }, [activeChannel, imdbMeta?.director, imdbMeta?.genres, mode, scopeChannels, seriesInfoFallback?.genre]);

  const findMatchingLibraryChannel = useCallback(
    (titleToMatch: string): Channel | undefined => {
      const normalized = titleToMatch
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!normalized) return undefined;
      return categorizedChannels.find((c) => {
        if (c.contentType !== 'vod' && c.contentType !== 'series') return false;
        const cNorm = c.name
          .toLowerCase()
          .replace(/\([^)]*\)/g, ' ')
          .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return cNorm === normalized || cNorm.includes(normalized) || normalized.includes(cNorm);
      });
    },
    [categorizedChannels],
  );

  const sidebarTitle =
    mode === 'vod' ? 'VOD grupe' : mode === 'series' ? 'Serije · grupe' : 'TV kategorije i grupe';

  const emptyMessage =
    mode === 'vod'
      ? 'Nema učitanih VOD filmova. Učitajte M3U/Xtream/Stalker listu s VOD grupom ili testne streamove.'
      : mode === 'series'
        ? 'Nema učitanih serija. Povežite Xtream račun (get_series) ili M3U listu sa serijama (npr. S01E01).'
        : 'Nema učitanih TV kanala. Dodajte M3U, Xtream ili Stalker izvor ili učitajte testne kanale.';

  const themeLabelMap: Record<UiThemeId, string> = {
    dark_studio: 'Studio',
    oled_cinema: 'OLED',
    emerald_tv: 'TV Zelena',
    ocean_blue: 'Plava',
    warm_orange: 'Narančasta',
    amber_gold: 'Žuta',
  };

  const resolveThumbForChannel = (ch: Channel) => {
    const primaryRaw = ch.logo || posterCache[ch.id] || undefined;
    const epgRaw = getEpgPiconForChannel(ch, epgIndex);
    const stage = piconStages[ch.id] || 'direct';

    if (stage === 'none') {
      return { src: undefined, primaryRaw, epgRaw, stage };
    }
    if (stage === 'proxy') {
      const target = primaryRaw || epgRaw;
      return {
        src: target ? resolvePiconImageSrc(target, true) : undefined,
        primaryRaw,
        epgRaw,
        stage,
      };
    }
    if (stage === 'epg') {
      return {
        src: epgRaw ? resolvePiconImageSrc(epgRaw, true) : undefined,
        primaryRaw,
        epgRaw,
        stage,
      };
    }
    const initialRaw = primaryRaw || epgRaw;
    return {
      src: initialRaw ? resolvePiconImageSrc(initialRaw, false) : undefined,
      primaryRaw,
      epgRaw,
      stage,
    };
  };

  const handleListPiconError = (
    chId: string,
    primaryRaw: string | undefined,
    epgRaw: string | undefined,
    currentStage: 'direct' | 'proxy' | 'epg' | 'none',
  ) => {
    setPiconStages((prev) => {
      if (currentStage === 'direct') {
        const initialRaw = primaryRaw || epgRaw;
        if (initialRaw && /^https?:\/\//i.test(initialRaw)) {
          const directUrl = resolvePiconImageSrc(initialRaw, false);
          const proxyUrl = resolvePiconImageSrc(initialRaw, true);
          if (proxyUrl && proxyUrl !== directUrl) {
            return { ...prev, [chId]: 'proxy' };
          }
        }
        if (epgRaw && epgRaw !== primaryRaw) {
          return { ...prev, [chId]: 'epg' };
        }
        return { ...prev, [chId]: 'none' };
      }
      if (currentStage === 'proxy') {
        if (epgRaw && epgRaw !== primaryRaw) {
          return { ...prev, [chId]: 'epg' };
        }
        return { ...prev, [chId]: 'none' };
      }
      return { ...prev, [chId]: 'none' };
    });
  };

  const renderCategoryButton = (group: string, count: number) => {
    const isOpen = activeOpenedGroup === group;
    const activateCategory = () => {
      setOpenedGroup(group);
      setMobilePane('channels');
      setSearch('');
      if ((mode === 'vod' || mode === 'series') && catalogLayout === 'grid') {
        setCatalogPlayerOpen(false);
      }
    };
    return (
      <button
        key={group}
        type="button"
        data-category-btn="true"
        onClick={activateCategory}
        onKeyDown={(e) => handleCol1KeyDown(e, () => {
          activateCategory();
          focusChannelColumn();
        })}
        aria-current={isOpen ? 'true' : undefined}
        className={`w-full min-h-[44px] px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] ${
          isOpen
            ? 'sv-accent-bg font-medium'
            : 'sv-text-secondary sv-hover'
        }`}
      >
        <span className="truncate">{group}</span>
        <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums text-xs">
          <span className={isOpen ? 'opacity-90' : 'sv-text-muted'}>{count}</span>
          <ChevronRight
            className={`w-3.5 h-3.5 transition-transform ${
              isOpen ? 'translate-x-0.5' : 'sv-text-muted'
            }`}
          />
        </span>
      </button>
    );
  };

  const activeChannelPiconRaw = resolveChannelPicon(activeChannel, epgIndex);
  const activeChannelFallbackPiconRaw = getEpgPiconForChannel(activeChannel, epgIndex);
  const activeChannelCardThumb = activeChannel ? resolveThumbForChannel(activeChannel) : null;

  return (
    <div
      className={`flex flex-col md:flex-row gap-3 lg:gap-4 items-stretch ${
        mode === 'live' ? 'md:flex-1 md:min-h-0 md:h-full' : 'items-start'
      }`}
    >
      {/* Left Master-Detail Browser: side-by-side from md: (768px+, including 960x540 Android TV) */}
      <aside
        className={`order-2 md:order-1 w-full md:w-auto shrink-0 sv-surface backdrop-blur-sm border sv-border rounded-xl overflow-hidden flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-slate-800 ${
          mode === 'live'
            ? 'sm:max-h-[460px] md:h-full md:max-h-full min-h-0'
            : 'sm:max-h-[calc(100dvh-96px)] md:sticky md:top-0 md:h-[calc(100dvh-96px)] min-h-0'
        }`}
      >
        {/* Mobile pane switcher (< sm) */}
        <div className="sm:hidden grid grid-cols-2 gap-1.5 p-2 sv-surface-alt border-b sv-border">
          <button
            type="button"
            onClick={() => setMobilePane('categories')}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              mobilePane === 'categories'
                ? 'sv-accent-bg'
                : 'sv-surface sv-text-secondary border sv-border'
            }`}
          >
            Izvori i kategorije ({groups.sortedGroups.length})
          </button>
          <button
            type="button"
            onClick={() => {
              if (activeOpenedGroup === null) setOpenedGroup('Sve');
              setMobilePane('channels');
            }}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              mobilePane === 'channels'
                ? 'sv-accent-bg'
                : 'sv-surface sv-text-secondary border sv-border'
            }`}
          >
            {activeOpenedGroup || 'Kanali'} ({filteredChannels.length})
          </button>
        </div>

        {/* Column 1: Source Picker (Stalker / Xtream / M3U) + Categories */}
        <div
          className={`${
            mobilePane === 'categories' ? 'flex' : 'hidden sm:flex'
          } w-full sm:w-[205px] lg:w-[250px] xl:w-[275px] flex-col min-h-0 max-h-[420px] sm:max-h-full md:h-full`}
        >
          {/* Source Selector Section */}
          <div className="border-b sv-border flex flex-col shrink-0">
            <div className="px-3.5 py-2.5 border-b sv-border flex items-center justify-between gap-2 sv-surface-alt">
              <span className="text-xs font-semibold sv-text whitespace-nowrap truncate">
                Izbor izvora
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={onCycleTheme}
                  title={`Promijeni izgled sučelja (trenutno: ${themeLabelMap[uiTheme]})`}
                  aria-label="Promijeni temu sučelja"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded sv-surface border sv-border sv-text-secondary sv-hover whitespace-nowrap"
                >
                  <Palette className="w-3 h-3 sv-accent-text" />
                  <span>{themeLabelMap[uiTheme]}</span>
                </button>
                {visibleSources.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onSelectSource('all')}
                    className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                      selectedSourceId === 'all'
                        ? 'sv-accent-bg border-transparent'
                        : 'sv-surface sv-border sv-text-secondary sv-hover'
                    }`}
                  >
                    Svi
                  </button>
                )}
                {visibleSources.length > 0 && (
                  <button
                    type="button"
                    disabled={isRefreshingSource}
                    onClick={() => onRefreshSelectedSource(selectedSourceId)}
                    title="Osvježi samo odabrani izvor"
                    aria-label="Osvježi odabrani izvor"
                    className="p-1.5 rounded sv-surface sv-hover border sv-border sv-text-secondary disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${isRefreshingSource ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
            </div>

            {visibleSources.length === 0 ? (
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs sv-text-muted">Nema izvora</span>
                <button
                  type="button"
                  onClick={onOpenSourcesTab}
                  className="text-xs font-medium sv-accent-text hover:opacity-80 whitespace-nowrap"
                >
                  + Dodaj
                </button>
              </div>
            ) : (
              <div className="max-h-[145px] lg:max-h-[190px] overflow-y-auto p-2 space-y-2">
                {groupedSources.stalker.length > 0 && (
                  <div className="space-y-1">
                    <div className="px-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-300/90">
                      <Radio className="w-3 h-3 shrink-0" />
                      <span>Stalker Portal</span>
                    </div>
                    {groupedSources.stalker.map((src) => {
                      const isActive = selectedSourceId === src.id;
                      const isLocked = lockedSourceIdsSet.has(src.id);
                      const compactMeta = isLocked ? 'Zaključano PIN-om' : formatSourceCompactMeta(src);
                      return (
                        <button
                          key={src.id}
                          type="button"
                          data-source-btn="true"
                          onClick={() => onSelectSource(src.id)}
                          onKeyDown={(e) => handleCol1KeyDown(e, () => onSelectSource(src.id))}
                          className={`w-full px-2.5 py-1.5 rounded-lg text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] ${
                            isActive
                              ? 'sv-accent-bg'
                              : 'sv-text-secondary sv-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              {src.isLocked &&
                                (isLocked ? (
                                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                                ) : (
                                  <Unlock className="w-3 h-3 text-emerald-400 shrink-0" />
                                ))}
                              <span className="text-xs font-medium truncate">{src.name}</span>
                            </span>
                            <span
                              className={`text-[11px] tabular-nums shrink-0 ${
                                isActive ? 'text-white/85' : 'sv-text-muted'
                              }`}
                            >
                              {isLocked ? 'PIN' : src.channelCount}
                            </span>
                          </div>
                          {compactMeta && (
                            <div
                              className={`text-[10px] truncate tabular-nums mt-0.5 ${
                                isActive ? 'text-white/80' : 'sv-text-muted'
                              }`}
                            >
                              {compactMeta}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {groupedSources.xtream.length > 0 && (
                  <div className="space-y-1">
                    <div className="px-2 flex items-center gap-1.5 text-[11px] font-semibold text-sky-600 dark:text-sky-300/90">
                      <Server className="w-3 h-3 shrink-0" />
                      <span>Xtream Codes</span>
                    </div>
                    {groupedSources.xtream.map((src) => {
                      const isActive = selectedSourceId === src.id;
                      const isLocked = lockedSourceIdsSet.has(src.id);
                      const compactMeta = isLocked ? 'Zaključano PIN-om' : formatSourceCompactMeta(src);
                      return (
                        <button
                          key={src.id}
                          type="button"
                          data-source-btn="true"
                          onClick={() => onSelectSource(src.id)}
                          onKeyDown={(e) => handleCol1KeyDown(e, () => onSelectSource(src.id))}
                          className={`w-full px-2.5 py-1.5 rounded-lg text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] ${
                            isActive
                              ? 'sv-accent-bg'
                              : 'sv-text-secondary sv-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              {src.isLocked &&
                                (isLocked ? (
                                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                                ) : (
                                  <Unlock className="w-3 h-3 text-emerald-400 shrink-0" />
                                ))}
                              <span className="text-xs font-medium truncate">{src.name}</span>
                            </span>
                            <span
                              className={`text-[11px] tabular-nums shrink-0 ${
                                isActive ? 'text-white/85' : 'sv-text-muted'
                              }`}
                            >
                              {isLocked ? 'PIN' : src.channelCount}
                            </span>
                          </div>
                          {compactMeta && (
                            <div
                              className={`text-[10px] truncate tabular-nums mt-0.5 ${
                                isActive ? 'text-white/80' : 'sv-text-muted'
                              }`}
                            >
                              {compactMeta}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {groupedSources.m3u.length > 0 && (
                  <div className="space-y-1">
                    <div className="px-2 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300/90">
                      <Link2 className="w-3 h-3 shrink-0" />
                      <span>M3U Liste</span>
                    </div>
                    {groupedSources.m3u.map((src) => {
                      const isActive = selectedSourceId === src.id;
                      const isLocked = lockedSourceIdsSet.has(src.id);
                      const compactMeta = isLocked ? 'Zaključano PIN-om' : formatSourceCompactMeta(src);
                      return (
                        <button
                          key={src.id}
                          type="button"
                          data-source-btn="true"
                          onClick={() => onSelectSource(src.id)}
                          onKeyDown={(e) => handleCol1KeyDown(e, () => onSelectSource(src.id))}
                          className={`w-full px-2.5 py-1.5 rounded-lg text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] ${
                            isActive
                              ? 'sv-accent-bg'
                              : 'sv-text-secondary sv-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              {src.isLocked &&
                                (isLocked ? (
                                  <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                                ) : (
                                  <Unlock className="w-3 h-3 text-emerald-400 shrink-0" />
                                ))}
                              <span className="text-xs font-medium truncate">{src.name}</span>
                            </span>
                            <span
                              className={`text-[11px] tabular-nums shrink-0 ${
                                isActive ? 'text-white/85' : 'sv-text-muted'
                              }`}
                            >
                              {isLocked ? 'PIN' : src.channelCount}
                            </span>
                          </div>
                          {compactMeta && (
                            <div
                              className={`text-[10px] truncate tabular-nums mt-0.5 ${
                                isActive ? 'text-white/80' : 'sv-text-muted'
                              }`}
                            >
                              {compactMeta}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="px-3.5 py-2.5 border-b sv-border flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold sv-text whitespace-nowrap truncate">
              {activeSourceObj ? `${sidebarTitle} · ${activeSourceObj.name}` : sidebarTitle}
            </h2>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeSourceObj?.isLocked && !isSelectedSourceLocked && (
                <button
                  type="button"
                  onClick={() => onLockSource(activeSourceObj.id)}
                  title="Ponovno zaključaj ovu listu"
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium sv-surface-alt sv-hover border sv-border text-amber-600 dark:text-amber-300 rounded"
                >
                  <Lock className="w-3 h-3" />
                  Zaključaj
                </button>
              )}
              {!isSelectedSourceLocked && (
                <span className="text-xs sv-text-muted tabular-nums shrink-0">
                  {groups.sortedGroups.length}
                </span>
              )}
            </div>
          </div>

          {isSelectedSourceLocked ? (
            <div className="p-4 text-xs sv-text-muted leading-relaxed">
              Kategorije i kanali su skriveni dok ne otključate ovu listu PIN-om.
            </div>
          ) : (
            <nav
              aria-label={sidebarTitle}
              className="overflow-y-auto flex-1 p-2 space-y-1"
            >
              {renderCategoryButton('Sve', scopeChannels.length)}
              {renderCategoryButton('Favoriti', favoriteCount)}

              {groups.sortedGroups.length > 0 && (
                <div className="pt-2 space-y-1">
                  <div className="px-3 py-1 text-[11px] font-medium sv-text-muted">
                    Kategorije
                  </div>
                  {groups.sortedGroups.map((group) =>
                    renderCategoryButton(group, groups.counts.get(group) || 0),
                  )}
                </div>
              )}
            </nav>
          )}
        </div>

        {/* Column 2: Side Channel List (hidden when Timeline EPG or VOD/Series Poster Grid is active on desktop) */}
        {!isSelectedSourceLocked &&
          (activeOpenedGroup !== null || mobilePane === 'channels') &&
          !(mode === 'live' && liveViewMode === 'timeline') &&
          !((mode === 'vod' || mode === 'series') && catalogLayout === 'grid') && (
          <div
            className={`${
              mobilePane === 'channels' ? 'flex' : 'hidden sm:flex'
            } w-full sm:flex-1 md:w-[235px] lg:w-[295px] xl:w-[335px] flex-col min-h-0 max-h-[420px] sm:max-h-full md:h-full`}
          >
            <div className="p-2.5 sm:p-3 border-b sv-border space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-baseline gap-2">
                  <h3 className="text-xs sm:text-sm font-semibold sv-text truncate">
                    {activeOpenedGroup || 'Sve'}
                  </h3>
                  <span className="text-xs sv-text-muted tabular-nums shrink-0">
                    {filteredChannels.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOpenedGroup(null);
                    setMobilePane('categories');
                  }}
                  aria-label="Zatvori popis kanala"
                  title="Zatvori popis kanala"
                  className="p-1.5 rounded-md sv-text-muted sv-hover transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 sv-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      focusChannelColumn();
                    }
                  }}
                  placeholder={`Pretraži u "${activeOpenedGroup || 'Sve'}"...`}
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg pl-8 pr-2.5 py-1.5 text-xs sm:text-sm sv-text placeholder:opacity-60 outline-none transition-colors"
                />
              </div>
            </div>

            <div
              ref={channelListRef}
              onScroll={(e) => {
                if (mode === 'live') {
                  liveScrollTopRef.current = e.currentTarget.scrollTop;
                }
              }}
              className="overflow-y-auto divide-y divide-slate-800/70 flex-1 min-h-0"
            >
              {filteredChannels.length === 0 ? (
                <div className="p-6 text-center space-y-3">
                  <p className="text-sm sv-text-muted leading-relaxed">
                    {scopeChannels.length === 0
                      ? emptyMessage
                      : `Nema stavki za traženi pojam u kategoriji "${activeOpenedGroup || 'Sve'}".`}
                  </p>
                  {scopeChannels.length === 0 && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={onOpenSourcesTab}
                        className="px-3.5 py-2.5 text-xs font-medium sv-accent-bg rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Dodaj izvor
                      </button>
                      <button
                        type="button"
                        onClick={onLoadTestStreams}
                        className="px-3.5 py-2.5 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Testni streamovi
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {visibleChannels.map((ch, idx) => {
                    const isSelected = activeChannel?.id === ch.id;
                    const isFav = favoritesSet.has(ch.id);
                    const isMediaCatalog =
                      ch.contentType === 'vod' || ch.contentType === 'series';
                    const epgInfo = currentProgramInfoMap.get(ch.id);
                    const currentTitle = epgInfo?.title || null;
                    const progressPct = epgInfo?.progressPct ?? 0;
                    const thumb = resolveThumbForChannel(ch);

                    return (
                      <div
                        key={ch.id}
                        data-channel-row="true"
                        data-row-idx={idx}
                        data-selected={isSelected ? 'true' : undefined}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (isOkRemoteKey(e.nativeEvent) || e.key === ' ') {
                            e.preventDefault();
                            if (activeChannel?.id === ch.id && mode === 'live') {
                              window.dispatchEvent(
                                new CustomEvent('wizard-tv-key', {
                                  detail: { key: 'enter_fullscreen' },
                                }),
                              );
                            } else {
                              onSelectChannel(ch);
                            }
                          } else if (e.key === 'ArrowRight') {
                            const playerEl = document.getElementById('wizard-video-player');
                            if (playerEl) {
                              e.preventDefault();
                              focusElementForTv(playerEl);
                            }
                          } else if (e.key === 'ArrowLeft') {
                            e.preventDefault();
                            focusCategoryColumn();
                          } else if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            const nextEl = e.currentTarget.nextElementSibling as HTMLElement | null;
                            if (nextEl && nextEl.dataset.channelRow === 'true') {
                              focusElementForTv(nextEl);
                            } else if (filteredChannels.length > visibleChannels.length) {
                              const nextTargetIdx = idx + 1;
                              setVisibleCount((prev) => prev + 100);
                              window.setTimeout(() => {
                                const loadedRow = channelListRef.current?.querySelector(
                                  `[data-channel-row="true"][data-row-idx="${nextTargetIdx}"]`,
                                ) as HTMLElement | null;
                                focusElementForTv(loadedRow);
                              }, 50);
                            }
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            const prevEl = e.currentTarget.previousElementSibling as HTMLElement | null;
                            if (prevEl && prevEl.dataset.channelRow === 'true') {
                              focusElementForTv(prevEl);
                            } else {
                              const searchInput = channelListRef.current
                                ?.previousElementSibling?.querySelector('input') as HTMLElement | null;
                              focusElementForTv(searchInput);
                            }
                          }
                        }}
                        className={`flex items-center justify-between gap-2 px-3.5 py-2.5 min-h-[58px] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sv-accent)] ${
                          isSelected ? 'sv-accent-soft' : 'sv-hover'
                        }`}
                        onClick={() => onSelectChannel(ch)}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="font-mono text-[11px] sv-text-muted tabular-nums w-7 shrink-0 text-right">
                            {String(idx + 1).padStart(3, '0')}
                          </span>
                          <div
                            className={`sv-surface-alt border sv-border flex items-center justify-center shrink-0 overflow-hidden bg-black/35 ${
                              isMediaCatalog ? 'w-9 h-12 rounded-md' : 'w-10 h-10 rounded-lg p-1'
                            }`}
                          >
                            {thumb.src ? (
                              <img
                                src={thumb.src}
                                alt={ch.name}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className={`w-full h-full ${
                                  isMediaCatalog ? 'object-cover' : 'object-contain'
                                }`}
                                onError={() =>
                                  handleListPiconError(
                                    ch.id,
                                    thumb.primaryRaw,
                                    thumb.epgRaw,
                                    thumb.stage,
                                  )
                                }
                              />
                            ) : ch.contentType === 'series' ? (
                              <Clapperboard className="w-4 h-4 text-amber-400" />
                            ) : ch.contentType === 'vod' ? (
                              <Film className="w-4 h-4 text-sky-400" />
                            ) : (
                              <Tv className="w-4 h-4 sv-text-muted" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div
                              className={`text-sm font-medium truncate ${
                                isSelected ? 'sv-accent-text' : 'sv-text'
                              }`}
                            >
                              {ch.name}
                            </div>
                            {currentTitle && (
                              <div className="space-y-1">
                                <div className="text-xs sv-text-muted truncate">
                                  {currentTitle}
                                </div>
                                {progressPct > 0 && (
                                  <div className="w-full h-[2px] rounded-full bg-white/15 overflow-hidden">
                                    <div
                                      className="h-full bg-[var(--sv-accent)]"
                                      style={{ width: `${progressPct}%` }}
                                    />
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFavorite(ch.id);
                          }}
                          aria-label={isFav ? 'Ukloni iz favorita' : 'Dodaj u favorite'}
                          className={`p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-md transition-colors shrink-0 ${
                            isFav
                              ? 'text-amber-400 hover:opacity-80'
                              : 'sv-text-muted hover:text-amber-400'
                          }`}
                        >
                          <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    );
                  })}

                  {filteredChannels.length > visibleChannels.length && (
                    <div className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((prev) => prev + 100)}
                        className="w-full min-h-[44px] px-3 py-2 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors"
                      >
                        Prikaži još (+
                        {Math.min(100, filteredChannels.length - visibleChannels.length)} od{' '}
                        {filteredChannels.length - visibleChannels.length} preostalih)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Main Video + EPG / VOD / Series Details Strip (order-1 on mobile, order-2 side-by-side from md:) */}
      <section
        className={`order-1 md:order-2 flex-1 min-w-0 w-full ${
          mode === 'live'
            ? 'flex flex-col gap-2.5 lg:gap-3.5 md:h-full md:min-h-0 md:overflow-y-auto scrollbar-none'
            : 'space-y-4 sm:space-y-5'
        }`}
      >
        {isSelectedSourceLocked && activeSourceObj ? (
          <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl p-8 sm:p-12 flex flex-col items-center justify-center text-center min-h-[380px]">
            <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center mb-4">
              <Lock className="w-6 h-6 text-amber-500 dark:text-amber-400" />
            </div>
            <h2 className="text-lg font-semibold sv-text">
              Lista "{activeSourceObj.name}" je zaključana PIN-om
            </h2>
            <p className="text-xs sv-text-muted mt-1.5 max-w-md leading-relaxed">
              Unesite PIN kako biste otključali kanale, VOD i serije za ovaj izvor tijekom ove sesije.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setPinError(null);
                const val = pinInput.trim();
                if (!val) {
                  setPinError('Unesite PIN.');
                  return;
                }
                setPinSubmitting(true);
                try {
                  const ok = await onUnlockSource(activeSourceObj.id, val);
                  if (!ok) {
                    setPinError('Neispravan PIN. Pokušajte ponovno.');
                  } else {
                    setPinInput('');
                  }
                } finally {
                  setPinSubmitting(false);
                }
              }}
              className="mt-5 w-full max-w-xs space-y-3"
            >
              <input
                type="password"
                autoComplete="off"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Unesite PIN..."
                className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3.5 py-2.5 text-sm text-center tracking-widest sv-text outline-none"
              />
              {pinError && (
                <div className="text-xs text-red-500 dark:text-red-400">{pinError}</div>
              )}
              <button
                type="submit"
                disabled={pinSubmitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors"
              >
                <Unlock className="w-4 h-4" />
                {pinSubmitting ? 'Otključavanje...' : 'Otključaj listu'}
              </button>
            </form>
          </div>
        ) : (
          <>
            {/* Mode View Toolbar: Live TV Timeline toggle OR VOD/Series Poster Wall + Search */}
            <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {(mode === 'vod' || mode === 'series') &&
                  catalogLayout === 'grid' &&
                  catalogPlayerOpen && (
                    <button
                      type="button"
                      onClick={() => setCatalogPlayerOpen(false)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Natrag na postere</span>
                    </button>
                  )}
                <span className="text-xs sm:text-sm font-semibold sv-text truncate">
                  {activeOpenedGroup || 'Sve'}
                </span>
                <span className="text-xs sv-text-muted tabular-nums shrink-0">
                  · {filteredChannels.length}{' '}
                  {mode === 'vod' ? 'filmova' : mode === 'series' ? 'serija' : 'kanala'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 flex-1 sm:flex-initial justify-end">
                {((mode === 'vod' || mode === 'series') && catalogLayout === 'grid' && !catalogPlayerOpen) ||
                (mode === 'live' && liveViewMode === 'timeline') ? (
                  <div className="relative flex-1 sm:w-56 min-w-[160px]">
                    <Search className="w-3.5 h-3.5 sv-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={`Pretraži "${activeOpenedGroup || 'Sve'}"...`}
                      className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg pl-8 pr-3 py-1.5 text-xs sv-text placeholder:opacity-60 outline-none transition-colors"
                    />
                  </div>
                ) : null}

                {mode === 'live' ? (
                  <div className="inline-flex items-center gap-1 p-1 sv-surface-alt border sv-border rounded-lg shrink-0">
                    <button
                      type="button"
                      onClick={() => setLiveViewMode('player')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        liveViewMode === 'player'
                          ? 'sv-accent-bg'
                          : 'sv-text-secondary sv-hover'
                      }`}
                    >
                      <Tv className="w-3.5 h-3.5" />
                      <span>Player</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLiveViewMode('timeline')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        liveViewMode === 'timeline'
                          ? 'sv-accent-bg'
                          : 'sv-text-secondary sv-hover'
                      }`}
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      <span>EPG Linija</span>
                    </button>
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-1 p-1 sv-surface-alt border sv-border rounded-lg shrink-0">
                    <button
                      type="button"
                      onClick={() => setCatalogLayout('grid')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        catalogLayout === 'grid'
                          ? 'sv-accent-bg'
                          : 'sv-text-secondary sv-hover'
                      }`}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      <span>Poster mreža</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCatalogLayout('list')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        catalogLayout === 'list'
                          ? 'sv-accent-bg'
                          : 'sv-text-secondary sv-hover'
                      }`}
                    >
                      <List className="w-3.5 h-3.5" />
                      <span>Popis</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {mode === 'live' && liveViewMode === 'timeline' ? (
              (() => {
                const nowMs = Date.now();
                const halfHourMs = 30 * 60 * 1000;
                const alignedNow = Math.floor(nowMs / halfHourMs) * halfHourMs;
                const windowStartMs = alignedNow + timelineOffsetHours * 60 * 60 * 1000;
                const windowDurationMs = 4 * 60 * 60 * 1000; // 4h horizontal grid
                const windowEndMs = windowStartMs + windowDurationMs;
                const slotTimes = Array.from({ length: 8 }, (_, i) => windowStartMs + i * halfHourMs);
                const nowPct = ((nowMs - windowStartMs) / windowDurationMs) * 100;
                const showNowMarker = nowPct >= 0 && nowPct <= 100;
                const timelineRows = visibleChannels.slice(0, 40);

                return (
                  <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl overflow-hidden flex flex-col">
                    <div className="px-4 py-3 border-b sv-border sv-surface-alt flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <h3 className="text-sm font-semibold sv-text">
                          TV Vodič — Vremenska linija (4 sata)
                        </h3>
                        <p className="text-[11px] sv-text-muted tabular-nums">
                          Kliknite na emisiju za pregled ili na kanal za trenutno pokretanje
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setTimelineOffsetHours((h) => h - 2)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium sv-surface sv-hover border sv-border rounded-lg whitespace-nowrap"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          -2h
                        </button>
                        <button
                          type="button"
                          onClick={() => setTimelineOffsetHours(0)}
                          className="px-2.5 py-1.5 text-xs font-medium sv-accent-bg rounded-lg whitespace-nowrap"
                        >
                          Sada
                        </button>
                        <button
                          type="button"
                          onClick={() => setTimelineOffsetHours((h) => h + 2)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium sv-surface sv-hover border sv-border rounded-lg whitespace-nowrap"
                        >
                          +2h
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {timelineSelected && (
                      <div className="px-4 py-3 border-b sv-border bg-blue-600/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs sv-accent-text tabular-nums">
                            {timelineSelected.channel.name} ·{' '}
                            {new Date(timelineSelected.program.startMs).toLocaleTimeString('hr-HR', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}{' '}
                            –{' '}
                            {new Date(timelineSelected.program.stopMs).toLocaleTimeString('hr-HR', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                          <div className="text-sm font-semibold sv-text truncate">
                            {timelineSelected.program.title}
                          </div>
                          {timelineSelected.program.description && (
                            <p className="text-xs sv-text-muted line-clamp-2">
                              {timelineSelected.program.description}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectChannel(timelineSelected.channel);
                              setLiveViewMode('player');
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium sv-accent-bg rounded-lg whitespace-nowrap"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            Gledaj kanal
                          </button>
                          <button
                            type="button"
                            onClick={() => setTimelineSelected(null)}
                            aria-label="Zatvori najavu"
                            className="p-2 rounded-lg sv-surface border sv-border sv-text-muted sv-hover"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    )}

                    {timelineRows.length === 0 ? (
                      <div className="p-10 text-center text-xs sv-text-muted">
                        Nema kanala u odabranoj kategoriji za prikaz vremenske linije.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <div className="min-w-[820px]">
                          {/* Time Axis Header */}
                          <div className="flex border-b sv-border sv-surface-alt">
                            <div className="w-48 sm:w-56 shrink-0 px-3 py-2 text-xs font-semibold sv-text-secondary border-r sv-border">
                              Kanal
                            </div>
                            <div className="flex-1 grid grid-cols-8 relative">
                              {slotTimes.map((t) => (
                                <div
                                  key={t}
                                  className="px-2 py-2 text-[11px] font-mono sv-text-muted tabular-nums border-r sv-border/60 last:border-r-0"
                                >
                                  {new Date(t).toLocaleTimeString('hr-HR', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </div>
                              ))}
                              {showNowMarker && (
                                <div
                                  className="absolute inset-y-0 w-0.5 bg-red-500 z-10 pointer-events-none"
                                  style={{ left: `${nowPct}%` }}
                                />
                              )}
                            </div>
                          </div>

                          {/* Channel Timeline Rows */}
                          <div className="divide-y sv-border max-h-[62vh] overflow-y-auto">
                            {timelineRows.map((ch, rowIdx) => {
                              const thumb = resolveThumbForChannel(ch);
                              const info = currentProgramInfoMap.get(ch.id);
                              const progs = (info?.programs || []).filter(
                                (p) => p.stopMs > windowStartMs && p.startMs < windowEndMs,
                              );
                              const isCurrentCh = activeChannel?.id === ch.id;

                              return (
                                <div
                                  key={ch.id}
                                  className={`flex items-stretch min-h-[54px] ${
                                    isCurrentCh ? 'bg-blue-600/10' : ''
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onSelectChannel(ch);
                                      setLiveViewMode('player');
                                    }}
                                    className="w-48 sm:w-56 shrink-0 px-3 py-2 border-r sv-border flex items-center gap-2 text-left sv-hover transition-colors"
                                  >
                                    <span className="font-mono text-[11px] sv-text-muted tabular-nums w-6 shrink-0">
                                      {String(rowIdx + 1).padStart(2, '0')}
                                    </span>
                                    <div className="w-8 h-8 rounded-md sv-surface-alt border sv-border p-0.5 flex items-center justify-center shrink-0 overflow-hidden bg-black/35">
                                      {thumb.src ? (
                                        <img
                                          src={thumb.src}
                                          alt={ch.name}
                                          loading="lazy"
                                          referrerPolicy="no-referrer"
                                          className="w-full h-full object-contain"
                                        />
                                      ) : (
                                        <Tv className="w-3.5 h-3.5 sv-text-muted" />
                                      )}
                                    </div>
                                    <span className="text-xs font-medium sv-text truncate flex-1">
                                      {ch.name}
                                    </span>
                                  </button>

                                  <div className="flex-1 relative overflow-hidden bg-black/15">
                                    {showNowMarker && (
                                      <div
                                        className="absolute inset-y-0 w-0.5 bg-red-500/70 z-10 pointer-events-none"
                                        style={{ left: `${nowPct}%` }}
                                      />
                                    )}
                                    {progs.length === 0 ? (
                                      <div className="h-full flex items-center px-3 text-[11px] sv-text-muted">
                                        Nema EPG rasporeda u ovom terminu
                                      </div>
                                    ) : (
                                      progs.map((prog) => {
                                        const clampedStart = Math.max(windowStartMs, prog.startMs);
                                        const clampedEnd = Math.min(windowEndMs, prog.stopMs);
                                        const leftPct =
                                          ((clampedStart - windowStartMs) / windowDurationMs) * 100;
                                        const widthPct = Math.max(
                                          2,
                                          ((clampedEnd - clampedStart) / windowDurationMs) * 100,
                                        );
                                        const isLiveProg = nowMs >= prog.startMs && nowMs < prog.stopMs;

                                        return (
                                          <button
                                            key={prog.id}
                                            type="button"
                                            onClick={() =>
                                              setTimelineSelected({ channel: ch, program: prog })
                                            }
                                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                            title={`${prog.title} (${new Date(prog.startMs).toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })} – ${new Date(prog.stopMs).toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })})`}
                                            className={`absolute top-1 bottom-1 px-2 rounded-md border text-left overflow-hidden transition-colors ${
                                              isLiveProg
                                                ? 'sv-accent-soft border-blue-500/60 text-white'
                                                : 'sv-surface-alt sv-hover sv-border sv-text-secondary'
                                            }`}
                                          >
                                            <div className="text-[11px] font-medium truncate leading-tight">
                                              {prog.title}
                                            </div>
                                            <div className="text-[10px] sv-text-muted tabular-nums truncate">
                                              {new Date(prog.startMs).toLocaleTimeString('hr-HR', {
                                                hour: '2-digit',
                                                minute: '2-digit',
                                              })}
                                            </div>
                                          </button>
                                        );
                                      })
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()
            ) : (
              <>
            {(mode === 'live' ||
              catalogLayout === 'list' ||
              (catalogPlayerOpen && Boolean(activeChannel))) && (
            <VideoPlayer
              channel={
                mode === 'live' ||
                catalogPlayerOpen ||
                activeChannel?.contentType === mode
                  ? activeChannel
                  : null
              }
              channelNumber={activeChannelNumber}
              channelPicon={activeChannelPiconRaw}
              fallbackPicon={activeChannelFallbackPiconRaw}
              currentProgram={currentProgram}
              nextProgram={nextProgram}
              epgTimeline={epgOverlayPrograms}
              epgSourceName={activeEpgSourceName}
              epgDetailsOpen={mode === 'live' && epgOverlayOpen}
              quickChannels={quickDrawerChannels}
              onSelectQuickChannel={onSelectChannel}
              onCloseEpgDetails={() => {
                setEpgOverlayOpen(false);
                window.requestAnimationFrame(() => {
                  leftEpgCardRef.current?.focus();
                });
              }}
              onFocusDownFromPlayer={() => {
                if (mode === 'live') {
                  leftEpgCardRef.current?.focus();
                }
              }}
              onFocusLeftFromPlayer={() => {
                const targetRow =
                  (document.querySelector(
                    '[data-channel-row="true"][data-selected="true"]',
                  ) as HTMLElement | null) ||
                  (document.querySelector('[data-channel-row="true"]') as HTMLElement | null);
                targetRow?.focus();
              }}
              preferredFormat={preferredFormat}
              decoderMode={decoderMode}
              prefer4k={prefer4k}
              videoUpscaleMode={videoUpscaleMode}
              onChangeUpscaleMode={onChangeUpscaleMode}
              useStreamProxy={useStreamProxy}
              onToggleProxy={onToggleProxy}
              onPreviousChannel={() => handleStepChannel(-1)}
              onNextChannel={() => handleStepChannel(1)}
              onLoadTestStreams={onLoadTestStreams}
              onOpenSourcesTab={onOpenSourcesTab}
              onSeriesInfoLoaded={handleSeriesInfoLoaded}
            />
            )}

            {mode === 'live' ? (
          <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl p-3 sm:p-4 shrink-0">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div
                id="wizard-left-epg-card"
                ref={leftEpgCardRef}
                role="button"
                tabIndex={0}
                aria-label="Otvori cijeli opis trenutne i sljedećih EPG emisija"
                onClick={() => {
                  if (activeChannel) setEpgOverlayOpen(true);
                }}
                onKeyDown={(e) => {
                  const nativeKeyCode = (e.nativeEvent as KeyboardEvent).keyCode;
                  const isOkKey =
                    e.key === 'Enter' ||
                    e.key === 'Select' ||
                    e.key === 'NumpadEnter' ||
                    e.key === ' ' ||
                    nativeKeyCode === 23 ||
                    nativeKeyCode === 13;
                  if (isOkKey) {
                    e.preventDefault();
                    if (activeChannel) setEpgOverlayOpen(true);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    document.getElementById('wizard-video-player')?.focus();
                  } else if (e.key === 'ArrowLeft') {
                    const targetRow =
                      (document.querySelector(
                        '[data-channel-row="true"][data-selected="true"]',
                      ) as HTMLElement | null) ||
                      (document.querySelector('[data-channel-row="true"]') as HTMLElement | null);
                    if (targetRow) {
                      e.preventDefault();
                      targetRow.focus();
                    }
                  }
                }}
                className="space-y-2 rounded-lg p-2.5 -m-2.5 transition-all cursor-pointer sv-hover focus:outline-none focus:ring-2 focus:ring-[var(--sv-accent)] focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] focus:bg-white/[0.04]"
              >
                <div className="flex items-center justify-between gap-2 pb-1">
                  {activeChannel ? (
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg sv-surface-alt border sv-border p-0.5 flex items-center justify-center shrink-0 overflow-hidden bg-black/35">
                        {activeChannelCardThumb?.src ? (
                          <img
                            src={activeChannelCardThumb.src}
                            alt={activeChannel.name}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              handleListPiconError(
                                activeChannel.id,
                                activeChannelCardThumb.primaryRaw,
                                activeChannelCardThumb.epgRaw,
                                activeChannelCardThumb.stage,
                              )
                            }
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Tv className="w-4 h-4 sv-text-muted" />
                        )}
                      </div>
                      <span className="text-sm font-semibold sv-text truncate">
                        {activeChannel.name}
                      </span>
                    </div>
                  ) : (
                    <span className="text-xs font-medium sv-text-muted">EPG detalji</span>
                  )}
                  {activeChannel && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium sv-accent-text shrink-0 whitespace-nowrap">
                      <span>OK · Cijeli opis</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <div className="text-xs sv-text-muted tabular-nums">
                  Trenutno na programu
                  {currentProgram
                    ? ` · ${new Date(currentProgram.startMs).toLocaleTimeString('hr-HR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })} – ${new Date(currentProgram.stopMs).toLocaleTimeString('hr-HR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                  {activeEpgSourceName ? ` · ${activeEpgSourceName}` : ''}
                </div>
                <div className="text-sm font-semibold sv-text">
                  {currentProgram ? currentProgram.title : 'Nema aktivnog EPG zapisa'}
                </div>
                <p className="text-xs sv-text-muted leading-relaxed">
                  {currentProgram?.description ||
                    'Učitajte XMLTV izvor ili M3U listu s url-tvg oznakom za prikaz detalja emisije.'}
                </p>
              </div>

              <div className="space-y-2 md:border-l sv-border md:pl-4">
                <div className="text-xs font-medium sv-text-muted">
                  Sljedeće 4 emisije
                </div>
                {nextFourPrograms.length === 0 ? (
                  <div className="text-sm font-semibold sv-text">
                    Nema najavljenih emisija
                  </div>
                ) : (
                  <ul className="space-y-1.5">
                    {nextFourPrograms.map((prog, index) => (
                      <li
                        key={prog.id}
                        className="flex items-baseline gap-2.5 text-xs leading-snug"
                      >
                        <span className="font-mono font-medium sv-accent-text tabular-nums shrink-0">
                          {new Date(prog.startMs).toLocaleTimeString('hr-HR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span
                          className={`truncate ${
                            index === 0 ? 'font-semibold sv-text' : 'sv-text-secondary'
                          }`}
                        >
                          {prog.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : (
          (() => {
            const posterUrl =
              imdbMeta?.posterUrl || seriesInfoFallback?.cover || activeChannel?.logo;
            const resolvedPlot =
              imdbMeta?.plot || seriesInfoFallback?.plot || activeChannel?.plot;
            const resolvedShortPlot =
              imdbMeta?.shortPlot ||
              (resolvedPlot
                ? resolvedPlot.length > 220
                  ? `${resolvedPlot.slice(0, 217)}…`
                  : resolvedPlot
                : undefined);
            const resolvedRating =
              imdbMeta?.rating || seriesInfoFallback?.rating || activeChannel?.rating;
            const resolvedYear =
              imdbMeta?.year ||
              seriesInfoFallback?.releaseDate?.slice(0, 4) ||
              activeChannel?.year;
            const resolvedGenres =
              imdbMeta?.genres?.join(', ') ||
              seriesInfoFallback?.genre ||
              activeChannel?.genre;
            const parseCastNames = (primary?: string[], fallbackStr?: string): string[] => {
              if (primary && primary.length > 0) return primary;
              if (!fallbackStr) return [];
              return fallbackStr
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
                .slice(0, 8);
            };
            const castList = parseCastNames(
              imdbMeta?.cast,
              seriesInfoFallback?.cast || activeChannel?.cast,
            );
            const resolvedDirector =
              imdbMeta?.director || seriesInfoFallback?.director || activeChannel?.director;

            const downloadSingleVlc = () => {
              if (!activeChannel || !activeChannel.url) return;
              const safeName =
                activeChannel.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48) || 'vod';
              const content = `#EXTM3U\n#EXTINF:-1,${activeChannel.name}\n${activeChannel.url}\n`;
              const blob = new Blob([content], { type: 'audio/x-mpegurl;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = `${safeName}_vlc.m3u`;
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
              URL.revokeObjectURL(url);
            };

            const hasRecommendations =
              similarLocalChannels.length > 0 ||
              (imdbMeta?.similarTitles && imdbMeta.similarTitles.length > 0);

            const isCatalogGridBrowse =
              (mode === 'vod' || mode === 'series') &&
              catalogLayout === 'grid' &&
              !catalogPlayerOpen;

            return (
              <div className="space-y-5">
                {!isCatalogGridBrowse && (
                <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl p-5">
                  {!activeChannel ? (
                    <div className="space-y-1 min-w-0">
                      <h3 className="text-sm font-semibold sv-text">
                        {mode === 'vod'
                          ? 'VOD Videoteka — Odaberite film iz grupe'
                          : 'Serije — Odaberite seriju'}
                      </h3>
                      <p className="text-xs sv-text-muted leading-relaxed">
                        Prilikom odabira naslova automatski se dohvaća IMDb poster, ocjena, opis, kratak sadržaj, glavni glumci s biografijom i slične preporuke za VOD.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-5 items-start">
                      {/* IMDb / VOD Poster */}
                      <div className="w-28 sm:w-36 aspect-[2/3] rounded-lg sv-surface-alt border sv-border overflow-hidden shrink-0 flex items-center justify-center">
                        {posterUrl && !posterError ? (
                          <img
                            src={posterUrl}
                            alt={`Poster: ${imdbMeta?.title || activeChannel.name}`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                            onError={() => setPosterError(true)}
                          />
                        ) : (
                          <div className="p-3 text-center flex flex-col items-center justify-center gap-2 sv-text-muted">
                            {mode === 'series' ? (
                              <Clapperboard className="w-7 h-7 text-amber-500 dark:text-amber-400/80" />
                            ) : (
                              <Film className="w-7 h-7 text-sky-500 dark:text-sky-400/80" />
                            )}
                            <span className="text-[11px] leading-tight sv-text-muted line-clamp-3">
                              {imdbMeta?.title || activeChannel.name}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* IMDb Metadata, Description, Clickable Actors & Short Plot Summary */}
                      <div className="flex-1 min-w-0 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <h3 className="text-base font-semibold sv-text">
                                {imdbMeta?.title || activeChannel.name}
                              </h3>
                              {imdbMeta?.imdbUrl && (
                                <a
                                  href={imdbMeta.imdbUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400 hover:opacity-80 whitespace-nowrap"
                                >
                                  IMDb stranica
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sv-text-muted tabular-nums">
                              {resolvedRating && (
                                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300 font-medium">
                                  <Star className="w-3 h-3 fill-current" />
                                  IMDb ocjena: {resolvedRating}/10
                                </span>
                              )}
                              {resolvedYear && (
                                <>
                                  {resolvedRating && <span aria-hidden="true">·</span>}
                                  <span>
                                    Godina:{' '}
                                    <span className="sv-text-secondary">{resolvedYear}</span>
                                  </span>
                                </>
                              )}
                              {resolvedGenres && (
                                <>
                                  {(resolvedRating || resolvedYear) && (
                                    <span aria-hidden="true">·</span>
                                  )}
                                  <span>
                                    Žanrovi:{' '}
                                    <span className="sv-text-secondary">{resolvedGenres}</span>
                                  </span>
                                </>
                              )}
                              {imdbMeta?.runtime && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Trajanje:{' '}
                                    <span className="sv-text-secondary">{imdbMeta.runtime}</span>
                                  </span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              <span>
                                Izvor podataka:{' '}
                                <span className="sv-text-secondary">
                                  {imdbMeta?.sourceLabel || activeChannel.group}
                                </span>
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {activeChannel.url && (
                              <>
                                <a
                                  href={`vlc://${activeChannel.url}`}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-orange-600/15 hover:bg-orange-600/25 border border-orange-500/50 text-orange-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  Otvori u VLC
                                </a>
                                <button
                                  type="button"
                                  onClick={downloadSingleVlc}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                  <Download className="w-3.5 h-3.5 text-orange-400" />
                                  .m3u za VLC
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {imdbLoading ? (
                          <p className="text-xs sv-text-muted">
                            Dohvaćanje IMDb postera, opisa i kratkog sadržaja...
                          </p>
                        ) : resolvedPlot ? (
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t sv-border">
                            <div className="space-y-1">
                              <div className="text-xs font-medium sv-text-secondary">
                                Kratak sadržaj
                              </div>
                              <p className="text-xs sv-text-secondary leading-relaxed">
                                {resolvedShortPlot}
                              </p>
                            </div>
                            <div className="space-y-1">
                              <div className="text-xs font-medium sv-text-secondary">
                                Opis {mode === 'series' ? 'serije' : 'filma'}
                              </div>
                              <p className="text-xs sv-text-muted leading-relaxed line-clamp-5">
                                {resolvedPlot}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs sv-text-muted leading-relaxed pt-2 border-t sv-border">
                            IMDb opis nije pronađen za ovaj naziv ({activeChannel.name}). Provjerite točan naziv naslova u M3U ili Xtream izvoru.
                          </p>
                        )}

                        {resolvedDirector && (
                          <div className="text-xs sv-text-muted pt-1">
                            <span className="sv-text-secondary font-medium">Redatelj:</span>{' '}
                            {resolvedDirector}
                          </div>
                        )}

                        {castList.length > 0 && (
                          <div className="pt-2 border-t sv-border space-y-2">
                            <div className="text-xs font-medium sv-text-secondary">
                              Glavni glumci (kliknite na ime za biografiju i ostale filmove)
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {castList.map((actorName) => (
                                <button
                                  key={actorName}
                                  type="button"
                                  onClick={() => setSelectedActorName(actorName)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium sv-surface-alt sv-hover border sv-border hover:border-blue-500/60 sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                  <User className="w-3.5 h-3.5 sv-accent-text" />
                                  {actorName}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                )}

                {/* Similar Recommended Movies & Series in VOD / Catalog */}
                {!isCatalogGridBrowse && activeChannel && hasRecommendations && (
                  <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl p-5 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <h3 className="text-sm font-semibold sv-text">
                          {mode === 'series'
                            ? 'Preporučene serije slične tematike'
                            : 'Preporučeni filmovi slične tematike u VOD-u'}
                        </h3>
                        <p className="text-xs sv-text-muted">
                          {similarLocalChannels.length > 0
                            ? 'Kliknite na naslov iz vašeg VOD kataloga za izravnu reprodukciju ili pregledajte slične IMDb preporuke.'
                            : 'Slični naslovi odabrani prema temi, žanru i redatelju.'}
                        </p>
                      </div>
                    </div>

                    {similarLocalChannels.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="text-xs font-medium sv-text-secondary">
                          {mode === 'series'
                            ? 'Dostupno u vašim serijama'
                            : 'Dostupno u vašem VOD katalogu'}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                          {similarLocalChannels.map((rec) => {
                            const recThumb = rec.logo || posterCache[rec.id] || undefined;
                            return (
                              <button
                                key={rec.id}
                                type="button"
                                onClick={() => onSelectChannel(rec)}
                                className="flex items-center gap-3 p-2.5 rounded-lg sv-surface-alt sv-hover border sv-border hover:border-blue-500/60 text-left transition-colors group"
                              >
                                <div className="w-11 h-16 rounded-md sv-surface border sv-border overflow-hidden shrink-0 flex items-center justify-center">
                                  {recThumb && !failedLogos[rec.id] ? (
                                    <img
                                      src={recThumb}
                                      alt={rec.name}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                      onError={() =>
                                        setFailedLogos((prev) => ({ ...prev, [rec.id]: true }))
                                      }
                                    />
                                  ) : mode === 'series' ? (
                                    <Clapperboard className="w-4 h-4 text-amber-500 dark:text-amber-400" />
                                  ) : (
                                    <Film className="w-4 h-4 text-sky-500 dark:text-sky-400" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="text-xs font-semibold sv-text group-hover:text-blue-500 truncate">
                                    {rec.name}
                                  </div>
                                  <div className="text-[11px] sv-text-muted truncate tabular-nums">
                                    {rec.group} · <span className="font-mono uppercase">{rec.format}</span>
                                  </div>
                                  <div className="inline-flex items-center gap-1 text-[11px] font-medium sv-accent-text">
                                    <Play className="w-3 h-3 fill-current" />
                                    Pokreni odmah
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {imdbMeta?.similarTitles && imdbMeta.similarTitles.length > 0 && (
                      <div
                        className={`space-y-2.5 ${
                          similarLocalChannels.length > 0
                            ? 'pt-3 border-t sv-border'
                            : ''
                        }`}
                      >
                        <div className="text-xs font-medium sv-text-secondary">
                          Slični naslovi po tematici (IMDb)
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                          {imdbMeta.similarTitles.map((sim) => {
                            const matchedLocal = findMatchingLibraryChannel(sim.title);
                            if (matchedLocal) {
                              return (
                                <button
                                  key={`${sim.imdbId || sim.title}`}
                                  type="button"
                                  onClick={() => onSelectChannel(matchedLocal)}
                                  className="flex flex-col text-left rounded-lg sv-surface-alt sv-hover border sv-border hover:border-blue-500/60 overflow-hidden transition-colors group"
                                >
                                  <div className="w-full aspect-[2/3] sv-surface overflow-hidden flex items-center justify-center">
                                    {sim.posterUrl ? (
                                      <img
                                        src={sim.posterUrl}
                                        alt={sim.title}
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <Film className="w-6 h-6 text-sky-500/70" />
                                    )}
                                  </div>
                                  <div className="p-2.5 space-y-0.5 min-w-0">
                                    <div className="text-xs font-medium sv-text truncate">
                                      {sim.title}
                                    </div>
                                    <div className="text-[11px] text-emerald-600 dark:text-emerald-400 tabular-nums truncate">
                                      {sim.year ? `${sim.year} · ` : ''}U vašem VOD-u
                                    </div>
                                  </div>
                                </button>
                              );
                            }

                            return (
                              <a
                                key={`${sim.imdbId || sim.title}`}
                                href={
                                  sim.imdbUrl ||
                                  `https://www.imdb.com/find/?q=${encodeURIComponent(sim.title)}`
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex flex-col rounded-lg sv-surface-alt sv-hover border sv-border hover:border-amber-500/50 overflow-hidden transition-colors group"
                              >
                                <div className="w-full aspect-[2/3] sv-surface overflow-hidden flex items-center justify-center">
                                  {sim.posterUrl ? (
                                    <img
                                      src={sim.posterUrl}
                                      alt={sim.title}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : mode === 'series' ? (
                                    <Clapperboard className="w-6 h-6 text-amber-500/70" />
                                  ) : (
                                    <Film className="w-6 h-6 text-sky-500/70" />
                                  )}
                                </div>
                                <div className="p-2.5 space-y-0.5 min-w-0">
                                  <div className="text-xs font-medium sv-text truncate">
                                    {sim.title}
                                  </div>
                                  <div className="text-[11px] sv-text-muted tabular-nums truncate">
                                    {sim.year || 'IMDb'}
                                    {sim.genres && sim.genres.length > 0
                                      ? ` · ${sim.genres[0]}`
                                      : ''}
                                  </div>
                                </div>
                              </a>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* VOD / Series Poster Wall Grid (Primary Main-Screen View when browsing VOD / Serije) */}
                {isCatalogGridBrowse && (
                  <div className="sv-surface backdrop-blur-sm border sv-border rounded-xl p-4 sm:p-5 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold sv-text">
                        {mode === 'series' ? 'Serije — Poster galerija' : 'VOD — Poster galerija'}
                      </h3>
                      <span className="text-xs sv-text-muted tabular-nums">
                        Prikazano {visibleChannels.length} od {filteredChannels.length}
                      </span>
                    </div>

                    {filteredChannels.length === 0 ? (
                      <div className="py-10 text-center space-y-3">
                        <p className="text-sm sv-text-muted">
                          {scopeChannels.length === 0
                            ? emptyMessage
                            : `Nema naslova za traženi pojam u kategoriji "${activeOpenedGroup || 'Sve'}".`}
                        </p>
                        {scopeChannels.length === 0 && (
                          <div className="flex flex-wrap justify-center gap-2">
                            <button
                              type="button"
                              onClick={onOpenSourcesTab}
                              className="px-3.5 py-2 text-xs font-medium sv-accent-bg rounded-lg transition-colors"
                            >
                              Dodaj izvor
                            </button>
                            <button
                              type="button"
                              onClick={onLoadTestStreams}
                              className="px-3.5 py-2 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors"
                            >
                              Testni streamovi
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3.5">
                          {visibleChannels.map((ch) => {
                            const isSelected = activeChannel?.id === ch.id;
                            const isFav = favoritesSet.has(ch.id);
                            const thumb = resolveThumbForChannel(ch);
                            return (
                              <div
                                key={ch.id}
                                className={`group relative flex flex-col rounded-xl sv-surface-alt border transition-all overflow-hidden ${
                                  isSelected
                                    ? 'border-[var(--sv-accent)] ring-2 ring-[var(--sv-accent)]/40'
                                    : 'sv-border hover:border-blue-500/60'
                                }`}
                              >
                                <button
                                  type="button"
                                  data-poster-card="true"
                                  onClick={() => {
                                    onSelectChannel(ch);
                                    setCatalogPlayerOpen(true);
                                    window.requestAnimationFrame(() => {
                                      window.scrollTo({ top: 0, behavior: 'smooth' });
                                    });
                                  }}
                                  className="flex flex-col text-left flex-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] rounded-xl"
                                >
                                  <div className="relative w-full aspect-[2/3] bg-gradient-to-br from-slate-900 via-slate-950 to-black overflow-hidden flex items-center justify-center">
                                    {thumb.src ? (
                                      <img
                                        src={thumb.src}
                                        alt={ch.name}
                                        loading="lazy"
                                        referrerPolicy="no-referrer"
                                        onError={() =>
                                          handleListPiconError(
                                            ch.id,
                                            thumb.primaryRaw,
                                            thumb.epgRaw,
                                            thumb.stage,
                                          )
                                        }
                                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                      />
                                    ) : (
                                      <div className="p-3 text-center flex flex-col items-center justify-center gap-2">
                                        {mode === 'series' ? (
                                          <Clapperboard className="w-8 h-8 text-amber-400/80" />
                                        ) : (
                                          <Film className="w-8 h-8 text-sky-400/80" />
                                        )}
                                        <span className="text-[11px] text-slate-300 line-clamp-3 leading-snug">
                                          {ch.name}
                                        </span>
                                      </div>
                                    )}
                                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-start p-2.5">
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-white">
                                        <Play className="w-3.5 h-3.5 fill-current text-[var(--sv-accent-text)]" />
                                        Pokreni
                                      </span>
                                    </div>
                                  </div>

                                  <div className="p-2.5 space-y-1 min-w-0">
                                    <div
                                      className={`text-xs font-semibold truncate ${
                                        isSelected ? 'sv-accent-text' : 'sv-text'
                                      }`}
                                    >
                                      {ch.name}
                                    </div>
                                    <div className="text-[11px] sv-text-muted truncate tabular-nums">
                                      {ch.year ? `${ch.year}` : ch.group}
                                      {ch.rating ? ` · ★ ${ch.rating}` : ''}
                                    </div>
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleFavorite(ch.id);
                                  }}
                                  aria-label={isFav ? 'Ukloni iz favorita' : 'Dodaj u favorite'}
                                  className={`absolute top-2 right-2 p-1.5 rounded-lg bg-black/65 backdrop-blur-sm border border-white/10 transition-colors ${
                                    isFav ? 'text-amber-400' : 'text-slate-300 hover:text-amber-400'
                                  }`}
                                >
                                  <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                                </button>
                              </div>
                            );
                          })}
                        </div>

                        {filteredChannels.length > visibleChannels.length && (
                          <div className="pt-2 text-center">
                            <button
                              type="button"
                              onClick={() => setVisibleCount((prev) => prev + 100)}
                              className="px-5 py-2.5 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text rounded-lg transition-colors"
                            >
                              Prikaži još (+
                              {Math.min(100, filteredChannels.length - visibleChannels.length)} od{' '}
                              {filteredChannels.length - visibleChannels.length} preostalih)
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })()
        )}
            </>
            )}
          </>
        )}
      </section>

      {/* Actor Biography & Filmography Modal */}
      {selectedActorName && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Biografija glumca: ${selectedActorName}`}
          onClick={() => setSelectedActorName(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] sv-surface border sv-border rounded-xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b sv-border flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-base font-semibold sv-text truncate">
                  {actorProfile?.name || selectedActorName}
                </h3>
                <p className="text-xs sv-text-muted">
                  Biografija glumca i ostali filmovi u kojima je glumio
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedActorName(null)}
                aria-label="Zatvori biografiju glumca"
                className="p-1.5 rounded-lg sv-text-muted sv-hover transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto p-5 space-y-5">
              {actorLoading ? (
                <div className="py-10 flex items-center justify-center gap-2.5 text-sm sv-text-secondary">
                  <RefreshCw className="w-4 h-4 animate-spin sv-accent-text" />
                  Učitavanje biografije i filmografije...
                </div>
              ) : (
                <>
                  <div className="flex flex-col sm:flex-row gap-4 items-start">
                    <div className="w-24 sm:w-28 aspect-[2/3] rounded-lg sv-surface-alt border sv-border overflow-hidden shrink-0 flex items-center justify-center">
                      {actorProfile?.photoUrl && !actorPhotoError ? (
                        <img
                          src={actorProfile.photoUrl}
                          alt={actorProfile.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                          onError={() => setActorPhotoError(true)}
                        />
                      ) : (
                        <User className="w-8 h-8 sv-text-muted" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sv-text-muted tabular-nums">
                        {actorProfile?.birthDate && (
                          <span>
                            Rođenje:{' '}
                            <span className="sv-text-secondary">{actorProfile.birthDate}</span>
                          </span>
                        )}
                        {actorProfile?.birthPlace && (
                          <>
                            {actorProfile?.birthDate && <span aria-hidden="true">·</span>}
                            <span>
                              Mjesto:{' '}
                              <span className="sv-text-secondary">{actorProfile.birthPlace}</span>
                            </span>
                          </>
                        )}
                        {actorProfile?.imdbUrl && (
                          <>
                            {(actorProfile.birthDate || actorProfile.birthPlace) && (
                              <span aria-hidden="true">·</span>
                            )}
                            <a
                              href={actorProfile.imdbUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 hover:opacity-80 font-medium"
                            >
                              IMDb profil
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </>
                        )}
                      </div>

                      <div className="space-y-1">
                        <div className="text-xs font-medium sv-text-secondary">Kratka biografija</div>
                        <p className="text-xs sv-text-secondary leading-relaxed">
                          {actorProfile?.bio ||
                            'Kratka biografija za odabranog glumca trenutačno nije dostupna.'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t sv-border space-y-3">
                    <div className="text-xs font-semibold sv-text">
                      Ostali filmovi i serije u kojima je glumio
                    </div>
                    {actorProfile?.filmography && actorProfile.filmography.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {actorProfile.filmography.map((film) => {
                          const matchedInLibrary = findMatchingLibraryChannel(film.title);
                          if (matchedInLibrary) {
                            return (
                              <button
                                key={`${film.imdbId || film.title}`}
                                type="button"
                                onClick={() => {
                                  onSelectChannel(matchedInLibrary);
                                  setSelectedActorName(null);
                                }}
                                className="flex items-center gap-3 p-2 rounded-lg sv-surface-alt sv-hover border sv-border hover:border-blue-500/60 text-left transition-colors"
                              >
                                <div className="w-10 h-14 rounded sv-surface border sv-border overflow-hidden shrink-0 flex items-center justify-center">
                                  {film.posterUrl ? (
                                    <img
                                      src={film.posterUrl}
                                      alt={film.title}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <Film className="w-4 h-4 text-sky-500 dark:text-sky-400" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-medium sv-text truncate">
                                    {film.title}
                                  </div>
                                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                                    {film.year ? `${film.year} · ` : ''}Dostupno u VOD-u · Pokreni
                                  </div>
                                </div>
                              </button>
                            );
                          }

                          return (
                            <a
                              key={`${film.imdbId || film.title}`}
                              href={
                                film.imdbUrl ||
                                `https://www.imdb.com/find/?q=${encodeURIComponent(film.title)}`
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-3 p-2 rounded-lg sv-surface-alt sv-hover border sv-border hover:border-amber-500/50 transition-colors"
                            >
                              <div className="w-10 h-14 rounded sv-surface border sv-border overflow-hidden shrink-0 flex items-center justify-center">
                                {film.posterUrl ? (
                                  <img
                                    src={film.posterUrl}
                                    alt={film.title}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <Film className="w-4 h-4 sv-text-muted" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium sv-text truncate">
                                  {film.title}
                                </div>
                                <div className="text-[11px] sv-text-muted tabular-nums">
                                  {film.year || 'IMDb'}
                                </div>
                              </div>
                              <ExternalLink className="w-3.5 h-3.5 sv-text-muted shrink-0" />
                            </a>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs sv-text-muted">
                        Nema pronađenih dodatnih naslova za ovog glumca.
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
