import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ChevronRight,
  Clapperboard,
  Download,
  ExternalLink,
  Film,
  Search,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type {
  Channel,
  EpgProgram,
  ImdbMetadata,
  PlayerEngine,
  StreamFormat,
} from '../types/iptv';
import {
  CATEGORY_ORDER,
  detectContentType,
  normalizeChannelCategory,
} from '../utils/m3uParser';
import { VideoPlayer } from './VideoPlayer';

interface LiveTvViewProps {
  mode: 'live' | 'vod' | 'series';
  channels: Channel[];
  epgPrograms: EpgProgram[];
  activeChannel: Channel | null;
  favorites: string[];
  preferredFormat: StreamFormat;
  playerEngine: PlayerEngine;
  useStreamProxy: boolean;
  onSelectChannel: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
  onToggleProxy: () => void;
  onToggleEngine: () => void;
  onLoadTestStreams: () => void;
  onOpenEpgTab: () => void;
  onOpenSourcesTab: () => void;
  onOpenFlutterTab: () => void;
}

function findNowNext(channel: Channel | null, programs: EpgProgram[]) {
  if (!channel || programs.length === 0) return { current: null, next: null };
  const now = Date.now();
  const keyId = (channel.tvgId || '').toLowerCase();
  const keyName = (channel.tvgName || channel.name).toLowerCase();

  const matching = programs
    .filter((p) => {
      const pId = p.channelId.toLowerCase();
      const pName = (p.channelName || '').toLowerCase();
      return (keyId && pId === keyId) || pId === keyName || (pName && pName === keyName);
    })
    .sort((a, b) => a.startMs - b.startMs);

  const current = matching.find((p) => now >= p.startMs && now < p.stopMs) || null;
  const next = matching.find((p) => p.startMs >= (current ? current.stopMs : now)) || null;
  return { current, next };
}

export function LiveTvView({
  mode,
  channels,
  epgPrograms,
  activeChannel,
  favorites,
  preferredFormat,
  playerEngine,
  useStreamProxy,
  onSelectChannel,
  onToggleFavorite,
  onToggleProxy,
  onToggleEngine,
  onLoadTestStreams,
  onOpenEpgTab,
  onOpenSourcesTab,
  onOpenFlutterTab,
}: LiveTvViewProps) {
  const [search, setSearch] = useState('');
  const [openedGroup, setOpenedGroup] = useState<string | null>('Sve');
  const [failedLogos, setFailedLogos] = useState<Record<string, boolean>>({});
  const [imdbMeta, setImdbMeta] = useState<ImdbMetadata | null>(null);
  const [imdbLoading, setImdbLoading] = useState(false);
  const [posterError, setPosterError] = useState(false);
  const [seriesInfoFallback, setSeriesInfoFallback] = useState<{
    plot?: string;
    cover?: string;
    rating?: string;
    genre?: string;
    cast?: string;
    director?: string;
    releaseDate?: string;
  } | null>(null);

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

  const categorizedChannels = useMemo(() => {
    return channels.map((c) => {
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
  }, [channels]);

  const scopeChannels = useMemo(() => {
    return categorizedChannels.filter((c) => c.contentType === mode);
  }, [categorizedChannels, mode]);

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

  const activeOpenedGroup = useMemo(() => {
    if (!openedGroup) return null;
    if (groups.list.includes(openedGroup)) return openedGroup;
    return 'Sve';
  }, [groups.list, openedGroup]);

  const filteredChannels = useMemo(() => {
    if (!activeOpenedGroup) return [];
    const q = search.trim().toLowerCase();
    return scopeChannels.filter((c) => {
      if (activeOpenedGroup === 'Favoriti' && !favorites.includes(c.id)) return false;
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
  }, [activeOpenedGroup, favorites, scopeChannels, search]);

  const { current: currentProgram, next: nextProgram } = useMemo(
    () => findNowNext(activeChannel, epgPrograms),
    [activeChannel, epgPrograms],
  );

  const sidebarTitle =
    mode === 'vod' ? 'VOD grupe' : mode === 'series' ? 'Serije · grupe' : 'TV kategorije i grupe';

  const emptyMessage =
    mode === 'vod'
      ? 'Nema učitanih VOD filmova. Učitajte M3U/Xtream/Stalker listu s VOD grupom ili testne streamove.'
      : mode === 'series'
        ? 'Nema učitanih serija. Povežite Xtream račun (get_series) ili M3U listu sa serijama (npr. S01E01).'
        : 'Nema učitanih TV kanala. Dodajte M3U, Xtream ili Stalker izvor ili učitajte testne kanale.';

  const renderCategoryButton = (group: string, count: number) => {
    const isOpen = activeOpenedGroup === group;
    return (
      <button
        key={group}
        type="button"
        onClick={() => {
          setOpenedGroup(group);
          setSearch('');
        }}
        aria-current={isOpen ? 'true' : undefined}
        className={`w-full min-h-[40px] px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
          isOpen
            ? 'bg-blue-600 text-white font-medium'
            : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
        }`}
      >
        <span className="truncate">{group}</span>
        <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums text-xs">
          <span className={isOpen ? 'text-blue-100' : 'text-slate-500'}>{count}</span>
          <ChevronRight
            className={`w-3.5 h-3.5 transition-transform ${
              isOpen ? 'text-white translate-x-0.5' : 'text-slate-500'
            }`}
          />
        </span>
      </button>
    );
  };

  return (
    <div className="flex flex-col lg:flex-row gap-5 items-start">
      {/* Left Master-Detail Browser: Categories/Groups on the left + Channels beside it when opened */}
      <aside className="w-full lg:w-auto shrink-0 bg-[#121824] border border-slate-800 rounded-xl overflow-hidden flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-slate-800 max-h-[680px]">
        {/* Column 1: Categories & Groups */}
        <div className="w-full sm:w-[230px] xl:w-[245px] flex flex-col min-h-0 max-h-[300px] sm:max-h-[680px]">
          <div className="px-3.5 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100 whitespace-nowrap truncate">
              {sidebarTitle}
            </h2>
            <span className="text-xs text-slate-400 tabular-nums shrink-0">
              {groups.sortedGroups.length}
            </span>
          </div>

          <nav
            aria-label={sidebarTitle}
            className="overflow-y-auto flex-1 p-2 space-y-1"
          >
            {renderCategoryButton('Sve', scopeChannels.length)}
            {renderCategoryButton(
              'Favoriti',
              scopeChannels.filter((c) => favorites.includes(c.id)).length,
            )}

            {groups.sortedGroups.length > 0 && (
              <div className="pt-2 space-y-1">
                <div className="px-3 py-1 text-[11px] font-medium text-slate-500">
                  Kategorije
                </div>
                {groups.sortedGroups.map((group) =>
                  renderCategoryButton(group, groups.counts.get(group) || 0),
                )}
              </div>
            )}
          </nav>
        </div>

        {/* Column 2: Side Channel List for the opened category */}
        {activeOpenedGroup !== null && (
          <div className="w-full sm:flex-1 lg:w-[290px] xl:w-[315px] flex flex-col min-h-0 max-h-[400px] sm:max-h-[680px]">
            <div className="p-3.5 border-b border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-baseline gap-2">
                  <h3 className="text-sm font-semibold text-slate-100 truncate">
                    {activeOpenedGroup}
                  </h3>
                  <span className="text-xs text-slate-400 tabular-nums shrink-0">
                    {filteredChannels.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setOpenedGroup(null)}
                  aria-label="Zatvori popis kanala"
                  title="Zatvori popis kanala"
                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Pretraži u "${activeOpenedGroup}"...`}
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition-colors"
                />
              </div>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-800/70 flex-1">
              {filteredChannels.length === 0 ? (
                <div className="p-6 text-center space-y-3">
                  <p className="text-sm text-slate-400 leading-relaxed">
                    {scopeChannels.length === 0
                      ? emptyMessage
                      : `Nema stavki za traženi pojam u kategoriji "${activeOpenedGroup}".`}
                  </p>
                  {scopeChannels.length === 0 && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={onOpenSourcesTab}
                        className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Dodaj izvor
                      </button>
                      <button
                        type="button"
                        onClick={onLoadTestStreams}
                        className="px-3.5 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Testni streamovi
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                filteredChannels.map((ch) => {
                  const isSelected = activeChannel?.id === ch.id;
                  const isFav = favorites.includes(ch.id);
                  return (
                    <div
                      key={ch.id}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectChannel(ch);
                        }
                      }}
                      className={`flex items-center justify-between gap-2 px-3.5 py-2.5 min-h-[52px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-slate-800/80 ${
                        isSelected ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                      }`}
                      onClick={() => onSelectChannel(ch)}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-[#0B0F17] border border-slate-800 flex items-center justify-center shrink-0 overflow-hidden">
                          {ch.logo && !failedLogos[ch.id] ? (
                            <img
                              src={ch.logo}
                              alt={ch.name}
                              referrerPolicy="no-referrer"
                              className={`w-full h-full ${
                                ch.contentType === 'vod' || ch.contentType === 'series'
                                  ? 'object-cover'
                                  : 'object-contain p-0.5'
                              }`}
                              onError={() =>
                                setFailedLogos((prev) => ({ ...prev, [ch.id]: true }))
                              }
                            />
                          ) : ch.contentType === 'series' ? (
                            <Clapperboard className="w-4 h-4 text-amber-400" />
                          ) : ch.contentType === 'vod' ? (
                            <Film className="w-4 h-4 text-sky-400" />
                          ) : (
                            <Tv className="w-4 h-4 text-slate-500" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div
                            className={`text-sm font-medium truncate ${
                              isSelected ? 'text-blue-300' : 'text-slate-100'
                            }`}
                          >
                            {ch.name}
                          </div>
                          <div className="text-xs text-slate-400 truncate">
                            <span>{ch.group}</span>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono uppercase">{ch.format}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(ch.id);
                        }}
                        aria-label={isFav ? 'Ukloni iz favorita' : 'Dodaj u favorite'}
                        className={`p-2 rounded-md transition-colors shrink-0 ${
                          isFav
                            ? 'text-amber-400 hover:text-amber-300'
                            : 'text-slate-600 hover:text-slate-300'
                        }`}
                      >
                        <Star className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Main Video + EPG / VOD / Series Details Strip */}
      <section className="flex-1 min-w-0 w-full space-y-5">
        <VideoPlayer
          channel={activeChannel}
          currentProgram={currentProgram}
          nextProgram={nextProgram}
          preferredFormat={preferredFormat}
          playerEngine={playerEngine}
          useStreamProxy={useStreamProxy}
          onToggleProxy={onToggleProxy}
          onToggleEngine={onToggleEngine}
          onLoadTestStreams={onLoadTestStreams}
          onOpenSourcesTab={onOpenSourcesTab}
          onOpenFlutterTab={onOpenFlutterTab}
          onSeriesInfoLoaded={handleSeriesInfoLoaded}
        />

        {mode === 'live' ? (
          <div className="bg-[#121824] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-slate-100">
                  EPG program uživo za odabrani kanal
                </h3>
                <p className="text-xs text-slate-400">
                  Podrška za XMLTV i M3U tvg-id raspored emisija · FFmpeg transkodiranje za HEVC, AC-3, MP2 i .mkv/.ts
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenEpgTab}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Calendar className="w-3.5 h-3.5 text-blue-400" />
                Otvori cijeli EPG vodič
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
              <div className="space-y-1">
                <div className="text-xs text-slate-400 tabular-nums">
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
                </div>
                <div className="text-sm font-semibold text-slate-100">
                  {currentProgram ? currentProgram.title : 'Nema aktivnog EPG zapisa'}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {currentProgram?.description ||
                    'Učitajte XMLTV izvor ili M3U listu s url-tvg oznakom za prikaz detalja emisije.'}
                </p>
              </div>

              <div className="space-y-1 md:border-l md:border-slate-800 md:pl-4">
                <div className="text-xs text-slate-400 tabular-nums">
                  Sljedeća emisija
                  {nextProgram
                    ? ` · ${new Date(nextProgram.startMs).toLocaleTimeString('hr-HR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })} – ${new Date(nextProgram.stopMs).toLocaleTimeString('hr-HR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                </div>
                <div className="text-sm font-semibold text-slate-100">
                  {nextProgram ? nextProgram.title : 'Nema najavljene emisije'}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {nextProgram?.description ||
                    'Raspored se automatski sinkronizira prema lokalnoj vremenskoj zoni.'}
                </p>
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
            const resolvedCast =
              imdbMeta?.cast?.join(', ') || seriesInfoFallback?.cast || activeChannel?.cast;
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

            return (
              <div className="bg-[#121824] border border-slate-800 rounded-xl p-5">
                {!activeChannel ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <h3 className="text-sm font-semibold text-slate-100">
                        {mode === 'vod'
                          ? 'VOD Videoteka — Odaberite film iz grupe s lijeve strane'
                          : 'Serije — Odaberite seriju s lijeve strane'}
                      </h3>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Prilikom odabira naslova automatski se dohvaća IMDb poster, ocjena, opis i kratak sadržaj filma ili serije, uz podršku za VLC Player, FFmpeg sve kodeke i Flutter izvoz.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenFlutterTab}
                      className="px-3.5 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      Flutter TV Box izvoz
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-5 items-start">
                    {/* IMDb / VOD Poster */}
                    <div className="w-28 sm:w-36 aspect-[2/3] rounded-lg bg-[#0B0F17] border border-slate-800 overflow-hidden shrink-0 flex items-center justify-center">
                      {posterUrl && !posterError ? (
                        <img
                          src={posterUrl}
                          alt={`Poster: ${imdbMeta?.title || activeChannel.name}`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                          onError={() => setPosterError(true)}
                        />
                      ) : (
                        <div className="p-3 text-center flex flex-col items-center justify-center gap-2 text-slate-500">
                          {mode === 'series' ? (
                            <Clapperboard className="w-7 h-7 text-amber-400/80" />
                          ) : (
                            <Film className="w-7 h-7 text-sky-400/80" />
                          )}
                          <span className="text-[11px] leading-tight text-slate-400 line-clamp-3">
                            {imdbMeta?.title || activeChannel.name}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* IMDb Metadata, Description & Short Plot Summary */}
                    <div className="flex-1 min-w-0 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <h3 className="text-base font-semibold text-white">
                              {imdbMeta?.title || activeChannel.name}
                            </h3>
                            {imdbMeta?.imdbUrl && (
                              <a
                                href={imdbMeta.imdbUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-amber-400 hover:text-amber-300 whitespace-nowrap"
                              >
                                IMDb
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 tabular-nums">
                            {resolvedRating && (
                              <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
                                <Star className="w-3 h-3 fill-current" />
                                {resolvedRating}/10
                              </span>
                            )}
                            {resolvedYear && (
                              <>
                                {resolvedRating && <span aria-hidden="true">·</span>}
                                <span>{resolvedYear}</span>
                              </>
                            )}
                            {resolvedGenres && (
                              <>
                                {(resolvedRating || resolvedYear) && (
                                  <span aria-hidden="true">·</span>
                                )}
                                <span>{resolvedGenres}</span>
                              </>
                            )}
                            {imdbMeta?.runtime && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{imdbMeta.runtime}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>
                              {imdbMeta?.sourceLabel || activeChannel.group}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {activeChannel.url && (
                            <>
                              <a
                                href={`vlc://${activeChannel.url}`}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-orange-600/20 hover:bg-orange-600/30 border border-orange-500/50 text-orange-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                Otvori u VLC
                              </a>
                              <button
                                type="button"
                                onClick={downloadSingleVlc}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                              >
                                <Download className="w-3.5 h-3.5 text-orange-400" />
                                .m3u za VLC
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={onOpenFlutterTab}
                            className="px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            Flutter TV Box izvoz
                          </button>
                        </div>
                      </div>

                      {imdbLoading ? (
                        <p className="text-xs text-slate-400">
                          Dohvaćanje IMDb postera, opisa i kratkog sadržaja...
                        </p>
                      ) : resolvedPlot ? (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
                          <div className="space-y-1">
                            <div className="text-xs font-medium text-slate-300">
                              Kratak sadržaj
                            </div>
                            <p className="text-xs text-slate-300 leading-relaxed">
                              {resolvedShortPlot}
                            </p>
                          </div>
                          <div className="space-y-1">
                            <div className="text-xs font-medium text-slate-300">
                              Opis {mode === 'series' ? 'serije' : 'filma'}
                            </div>
                            <p className="text-xs text-slate-400 leading-relaxed line-clamp-5">
                              {resolvedPlot}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs text-slate-400 leading-relaxed pt-2 border-t border-slate-800/80">
                          IMDb opis nije pronađen za ovaj naziv ({activeChannel.name}). Provjerite točan naziv naslova u M3U ili Xtream izvoru.
                        </p>
                      )}

                      {(resolvedCast || resolvedDirector) && (
                        <div className="text-xs text-slate-400 leading-relaxed pt-1">
                          {resolvedDirector && (
                            <span>
                              <span className="text-slate-300 font-medium">Redatelj:</span>{' '}
                              {resolvedDirector}
                              {resolvedCast ? ' · ' : ''}
                            </span>
                          )}
                          {resolvedCast && (
                            <span>
                              <span className="text-slate-300 font-medium">Uloge:</span>{' '}
                              {resolvedCast}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()
        )}
      </section>
    </div>
  );
}
