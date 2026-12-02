import { useMemo, useState } from 'react';
import {
  Calendar,
  FileUp,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Tv,
} from 'lucide-react';
import type { Channel, EpgProgram, EpgSource } from '../types/iptv';
import {
  buildEpgIndex,
  resolveChannelPicon,
  resolvePiconImageSrc,
  selectBestEpgForChannel,
} from '../utils/epgMatcher';

interface SmartEpgSummary {
  matchedChannels: number;
  totalChannels: number;
  programCount: number;
  sourcesSucceeded: number;
}

interface EpgGuideViewProps {
  channels: Channel[];
  epgPrograms: EpgProgram[];
  epgSources: EpgSource[];
  defaultEpgUrl: string;
  isLoadingEpg: boolean;
  onAddEpgUrl: (url: string, name?: string) => Promise<void>;
  onRunSmartEpg: () => Promise<SmartEpgSummary | null>;
  onRefreshEpgSource: (epgSourceId: string) => Promise<void>;
  onRefreshAllEpgSources: () => Promise<void>;
  onToggleEpgSource: (epgSourceId: string) => void;
  onSetPrimaryEpgSource: (epgSourceId: string) => void;
  onDeleteEpgSource: (epgSourceId: string) => void;
  onUploadXmltvFile: (file: File) => Promise<void>;
  onTuneChannel: (channel: Channel) => void;
}

function formatHour(ms: number): string {
  return new Date(ms).toLocaleTimeString('hr-HR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function EpgGuideView({
  channels,
  epgPrograms,
  epgSources,
  defaultEpgUrl,
  isLoadingEpg,
  onAddEpgUrl,
  onRunSmartEpg,
  onRefreshEpgSource,
  onRefreshAllEpgSources,
  onToggleEpgSource,
  onSetPrimaryEpgSource,
  onDeleteEpgSource,
  onUploadXmltvFile,
  onTuneChannel,
}: EpgGuideViewProps) {
  const [epgUrlInput, setEpgUrlInput] = useState('');
  const [epgNameInput, setEpgNameInput] = useState('');
  const [epgSearch, setEpgSearch] = useState('');
  const [visibleChannels, setVisibleChannels] = useState(50);
  const [selectedProgram, setSelectedProgram] = useState<EpgProgram | null>(null);
  const [epgError, setEpgError] = useState<string | null>(null);
  const [smartEpgNotice, setSmartEpgNotice] = useState<string | null>(null);
  const [refreshingSourceId, setRefreshingSourceId] = useState<string | null>(null);
  const [piconStageByKey, setPiconStageByKey] = useState<
    Record<string, 'direct' | 'proxy' | 'none'>
  >({});

  const epgIndex = useMemo(
    () => buildEpgIndex(epgPrograms, epgSources),
    [epgPrograms, epgSources],
  );

  const groupedByChannel = useMemo(() => {
    const rows: Array<{
      key: string;
      label: string;
      piconRaw?: string;
      channelObj?: Channel;
      programs: EpgProgram[];
      chosenSourceName: string | null;
      isPrimarySource: boolean;
    }> = [];

    const matchedEpgChannelKeys = new Set<string>();
    const seenPlaylistKeys = new Set<string>();
    const nowCutoff = Date.now() - 2 * 60 * 60 * 1000;

    for (const ch of channels) {
      if (ch.contentType === 'vod' || ch.contentType === 'series') continue;
      const dedupeKey = `${ch.sourceId}_${(ch.tvgId || ch.name).toLowerCase()}`;
      if (seenPlaylistKeys.has(dedupeKey)) continue;
      seenPlaylistKeys.add(dedupeKey);

      const best = selectBestEpgForChannel(ch, epgIndex);
      if (best.programs.length > 0 && best.sourceId) {
        const chIdInEpg = (best.programs[0]?.channelId || '').toLowerCase();
        matchedEpgChannelKeys.add(`${best.sourceId}::${chIdInEpg}`);
      }

      const currentOrUpcoming = best.programs.filter((p) => p.stopMs >= nowCutoff);
      const piconRaw =
        resolveChannelPicon(ch, epgIndex) ||
        best.programs.find((p) => Boolean(p.channelIcon))?.channelIcon;
      rows.push({
        key: ch.id,
        label: ch.name || '',
        piconRaw,
        channelObj: ch,
        programs: currentOrUpcoming.length > 0 ? currentOrUpcoming : best.programs,
        chosenSourceName: best.sourceName,
        isPrimarySource: best.isPrimarySource,
      });
    }

    // Also include remaining enabled EPG channels that didn't match a playlist channel
    const unmatchedBuckets = new Map<
      string,
      {
        label: string;
        piconRaw?: string;
        sourceName: string | null;
        isPrimary: boolean;
        programs: EpgProgram[];
      }
    >();
    const disabledIds = new Set(epgSources.filter((s) => !s.enabled).map((s) => s.id));
    const primaryIds = new Set(epgSources.filter((s) => s.isPrimary).map((s) => s.id));

    for (const prog of epgPrograms) {
      if (!prog || typeof prog !== 'object') continue;
      const srcId = prog.epgSourceId || 'default';
      if (disabledIds.has(srcId)) continue;
      if (prog.stopMs < nowCutoff) continue;
      const progChanId = typeof prog.channelId === 'string' ? prog.channelId : '';
      const key = `${srcId}::${progChanId.toLowerCase()}`;
      if (matchedEpgChannelKeys.has(key)) continue;
      const existing = unmatchedBuckets.get(key);
      if (existing) {
        existing.programs.push(prog);
        if (!existing.piconRaw && prog.channelIcon) {
          existing.piconRaw = prog.channelIcon;
        }
      } else {
        unmatchedBuckets.set(key, {
          label: prog.channelName || progChanId || 'Nepoznat kanal',
          piconRaw: prog.channelIcon,
          sourceName: prog.epgSourceName || null,
          isPrimary: primaryIds.has(srcId),
          programs: [prog],
        });
      }
    }

    unmatchedBuckets.forEach((entry, bucketKey) => {
      if (rows.length >= 1500) return;
      rows.push({
        key: bucketKey,
        label: entry.label,
        piconRaw: entry.piconRaw,
        programs: entry.programs.sort((a, b) => a.startMs - b.startMs),
        chosenSourceName: entry.sourceName,
        isPrimarySource: entry.isPrimary,
      });
    });

    const q = epgSearch.trim().toLowerCase();
    return rows
      .filter((entry) => {
        if (entry.programs.length === 0 && !entry.channelObj) return false;
        if (!q) return true;
        return (
          entry.label.toLowerCase().includes(q) ||
          (entry.chosenSourceName || '').toLowerCase().includes(q) ||
          entry.programs.some((p) => p.title.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const aPlay = a.channelObj ? 1 : 0;
        const bPlay = b.channelObj ? 1 : 0;
        if (aPlay !== bPlay) return bPlay - aPlay;
        const aHas = a.programs.length > 0 ? 1 : 0;
        const bHas = b.programs.length > 0 ? 1 : 0;
        return bHas - aHas;
      });
  }, [channels, epgIndex, epgPrograms, epgSearch, epgSources]);

  const handleAddUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epgUrlInput.trim()) return;
    setEpgError(null);
    try {
      await onAddEpgUrl(epgUrlInput.trim(), epgNameInput.trim() || undefined);
      setEpgUrlInput('');
      setEpgNameInput('');
    } catch (err) {
      setEpgError(err instanceof Error ? err.message : 'Greška pri dodavanju XMLTV izvora.');
    }
  };

  const now = Date.now();
  const visibleRows = groupedByChannel.slice(0, visibleChannels);
  const liveChannels = channels.filter((c) => c.contentType !== 'vod' && c.contentType !== 'series');
  const matchedLiveCount = groupedByChannel.filter(
    (r) => Boolean(r.channelObj) && r.programs.length > 0,
  ).length;

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="sv-surface border rounded-xl p-4 sm:p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold sv-text">
              XMLTV & Višestruki EPG Izvori (.xml / .xml.gz)
            </h2>
            <p className="text-xs sv-text-muted">
              Primarni EPG liste (<span className="font-mono sv-text-secondary">xmltv.php?...&amp;type=xml_plus</span>) ima prednost, a za svaki kanal automatski se odabire najpotpuniji EPG izvor ({matchedLiveCount}/{liveChannels.length} TV kanala upareno · {epgPrograms.length} emisija).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium sv-surface-alt sv-hover border sv-border-strong sv-text-secondary rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0">
              <FileUp className="w-4 h-4 sv-accent-text" />
              Učitaj XMLTV (.xml / .xml.gz)
              <input
                type="file"
                accept=".xml,.xmltv,.gz,.xml.gz"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setEpgError(null);
                    onUploadXmltvFile(file).catch((err) =>
                      setEpgError(
                        err instanceof Error ? err.message : 'Neuspješno čitanje XMLTV datoteke.',
                      ),
                    );
                    e.target.value = '';
                  }
                }}
              />
            </label>

            <button
              type="button"
              disabled={isLoadingEpg || liveChannels.length === 0}
              onClick={() => {
                setEpgError(null);
                setSmartEpgNotice(null);
                onRunSmartEpg()
                  .then((summary) => {
                    if (summary) {
                      setSmartEpgNotice(
                        `Pametni Auto-EPG: upareno ${summary.matchedChannels}/${summary.totalChannels} kanala (${summary.programCount} emisija iz ${summary.sourcesSucceeded} izvora).`,
                      );
                    }
                  })
                  .catch((err) =>
                    setEpgError(
                      err instanceof Error ? err.message : 'Pametni Auto-EPG nije uspio.',
                    ),
                  );
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className={`w-3.5 h-3.5 ${isLoadingEpg ? 'animate-pulse' : ''}`} />
              Pametni Auto-EPG
            </button>

            <button
              type="button"
              disabled={isLoadingEpg || (epgSources.length === 0 && !defaultEpgUrl)}
              onClick={() => {
                setEpgError(null);
                onRefreshAllEpgSources().catch((err) =>
                  setEpgError(
                    err instanceof Error ? err.message : 'Osvježavanje EPG izvora nije uspjelo.',
                  ),
                );
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingEpg ? 'animate-spin' : ''}`} />
              Osvježi sve EPG izvore
            </button>
          </div>
        </div>

        {smartEpgNotice && (
          <div className="px-3.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-700 dark:text-emerald-300">
            {smartEpgNotice}
          </div>
        )}

        {/* Add additional EPG source form */}
        <form onSubmit={handleAddUrl} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={epgNameInput}
            onChange={(e) => setEpgNameInput(e.target.value)}
            placeholder="Naziv EPG izvora (npr. Hrvatski EPG)"
            className="sm:col-span-3 sv-surface-alt border rounded-lg px-3 py-2 text-sm sv-text placeholder:opacity-60 outline-none"
          />
          <input
            type="url"
            required
            value={epgUrlInput}
            onChange={(e) => setEpgUrlInput(e.target.value)}
            placeholder="https://primjer.hr/epg/guide.xml.gz"
            className="sm:col-span-7 sv-surface-alt border rounded-lg px-3.5 py-2 text-sm font-mono sv-text placeholder:opacity-60 outline-none"
          />
          <button
            type="submit"
            disabled={isLoadingEpg}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Dodaj EPG
          </button>
        </form>

        {/* Configured EPG Sources List */}
        {epgSources.length > 0 && (
          <div className="sv-surface-alt border rounded-xl divide-y sv-border">
            <div className="px-4 py-2.5 flex items-center justify-between text-xs sv-text-muted">
              <span className="font-semibold sv-text-secondary">
                Aktivni EPG izvori ({epgSources.filter((s) => s.enabled).length}/{epgSources.length})
              </span>
              <span>Automatski odabir najboljeg izvora po kanalu</span>
            </div>
            {epgSources.map((src) => {
              const isRowLoading = refreshingSourceId === src.id;
              return (
                <div
                  key={src.id}
                  className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    src.enabled ? '' : 'opacity-60'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium sv-text truncate">
                        {src.name}
                      </span>
                      {src.isPrimary && (
                        <span className="text-[11px] font-semibold sv-accent-text">
                          · Primarni EPG
                        </span>
                      )}
                      {src.kind === 'playlist_primary' && !src.isPrimary && (
                        <span className="text-[11px] sv-text-muted">· EPG s liste</span>
                      )}
                      {src.kind === 'smart_auto' && !src.isPrimary && (
                        <span className="text-[11px] text-emerald-600 dark:text-emerald-400">· Pametni indeks</span>
                      )}
                      {src.kind === 'file' && (
                        <span className="text-[11px] sv-text-muted">· Lokalna datoteka</span>
                      )}
                    </div>
                    {src.url && (
                      <div className="text-[11px] font-mono sv-text-muted truncate max-w-2xl">
                        {src.url}
                      </div>
                    )}
                    <div className="text-[11px] sv-text-muted tabular-nums">
                      {src.programCount} emisija
                      {src.lastFetchedIso
                        ? ` · Osvježeno ${new Date(src.lastFetchedIso).toLocaleTimeString('hr-HR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : ''}
                      {src.errorMsg && (
                        <span className="text-red-600 dark:text-red-400"> · {src.errorMsg}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!src.isPrimary && (
                      <button
                        type="button"
                        onClick={() => onSetPrimaryEpgSource(src.id)}
                        title="Postavi kao primarni EPG"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium sv-surface sv-hover border sv-border-strong sv-text-secondary rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <Star className="w-3 h-3 text-amber-500 dark:text-amber-400" />
                        Postavi primarni
                      </button>
                    )}

                    <button
                      type="button"
                      role="switch"
                      aria-checked={src.enabled}
                      onClick={() => onToggleEpgSource(src.id)}
                      title={src.enabled ? 'Onemogući ovaj EPG izvor' : 'Omogući ovaj EPG izvor'}
                      className={`inline-flex items-center gap-2 px-2.5 py-1.5 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        src.enabled
                          ? 'bg-emerald-500/15 border-emerald-600/60 text-emerald-700 dark:text-emerald-300'
                          : 'sv-surface border sv-border-strong sv-text-muted'
                      }`}
                    >
                      <span
                        className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                          src.enabled ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                            src.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                      <span>{src.enabled ? 'Omogućen' : 'Onemogućen'}</span>
                    </button>

                    {(src.url || src.kind === 'smart_auto') && (
                      <button
                        type="button"
                        disabled={isLoadingEpg}
                        onClick={() => {
                          setEpgError(null);
                          setRefreshingSourceId(src.id);
                          const task =
                            src.kind === 'smart_auto'
                              ? onRunSmartEpg().then(() => undefined)
                              : onRefreshEpgSource(src.id);
                          task
                            .catch((err) =>
                              setEpgError(
                                err instanceof Error
                                  ? err.message
                                  : 'Osvježavanje EPG izvora nije uspjelo.',
                              ),
                            )
                            .finally(() => setRefreshingSourceId(null));
                        }}
                        aria-label="Osvježi EPG izvor"
                        className="p-1.5 rounded-md sv-surface sv-hover border sv-text-secondary disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isRowLoading ? 'animate-spin' : ''}`}
                        />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onDeleteEpgSource(src.id)}
                      aria-label="Obriši EPG izvor"
                      className="p-1.5 rounded-md sv-surface hover:bg-red-500/15 border sv-text-muted hover:text-red-600 dark:hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="relative">
          <Search className="w-4 h-4 sv-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={epgSearch}
            onChange={(e) => {
              setEpgSearch(e.target.value);
              setVisibleChannels(50);
            }}
            placeholder="Pretraži TV kanal, naziv emisije ili EPG izvor..."
            className="w-full sv-surface-alt border rounded-lg pl-9 pr-3 py-2 text-sm sv-text placeholder:opacity-60 outline-none"
          />
        </div>

        {epgError && <p className="text-xs text-red-600 dark:text-red-400">{epgError}</p>}
      </div>

      {selectedProgram && (
        <div className="sv-surface border sv-border-strong rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs sv-accent-text tabular-nums">
              {selectedProgram.channelName || selectedProgram.channelId} ·{' '}
              {formatHour(selectedProgram.startMs)} – {formatHour(selectedProgram.stopMs)}
              {selectedProgram.category ? ` · ${selectedProgram.category}` : ''}
              {selectedProgram.epgSourceName ? ` · ${selectedProgram.epgSourceName}` : ''}
            </div>
            <h3 className="text-sm font-semibold sv-text">{selectedProgram.title}</h3>
            <p className="text-xs sv-text-secondary leading-relaxed">
              {selectedProgram.description || 'Nema dodatnog opisa emisije.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSelectedProgram(null)}
            className="px-3 py-1.5 text-xs font-medium sv-surface-alt sv-hover border sv-border-strong sv-text-secondary rounded-lg whitespace-nowrap shrink-0"
          >
            Zatvori opis
          </button>
        </div>
      )}

      <div className="sv-surface border rounded-xl overflow-hidden">
        {visibleRows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Calendar className="w-7 h-7 sv-text-muted mx-auto" />
            <h3 className="text-sm font-semibold sv-text-secondary">
              Nema učitanih EPG podataka
            </h3>
            <p className="text-xs sv-text-muted max-w-md mx-auto">
              Dodajte XMLTV URL (.xml / .xml.gz) ili učitajte M3U / Xtream listu s automatskim xml_plus vodičem.
            </p>
          </div>
        ) : (
          <>
            <div className="divide-y sv-border">
              {visibleRows.map((row, idx) => {
                const pStage = piconStageByKey[row.key] || 'direct';
                const piconSrc =
                  pStage === 'none'
                    ? undefined
                    : resolvePiconImageSrc(row.piconRaw, pStage === 'proxy');

                return (
                <div
                  key={`${row.key}_${idx}`}
                  className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 items-center"
                >
                  <div className="md:col-span-3 flex items-center justify-between gap-2.5 pr-1">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-lg sv-surface-alt border sv-border p-0.5 flex items-center justify-center shrink-0 overflow-hidden bg-black/35">
                        {piconSrc ? (
                          <img
                            src={piconSrc}
                            alt={row.label}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() => {
                              setPiconStageByKey((prev) => {
                                if (
                                  pStage === 'direct' &&
                                  row.piconRaw &&
                                  /^https?:\/\//i.test(row.piconRaw)
                                ) {
                                  const proxyUrl = resolvePiconImageSrc(row.piconRaw, true);
                                  if (proxyUrl && proxyUrl !== piconSrc) {
                                    return { ...prev, [row.key]: 'proxy' };
                                  }
                                }
                                return { ...prev, [row.key]: 'none' };
                              });
                            }}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Tv className="w-4 h-4 sv-text-muted" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium sv-text truncate">
                          {row.label}
                        </div>
                        {row.chosenSourceName && (
                          <div className="text-[11px] sv-text-muted truncate">
                            {row.isPrimarySource ? 'Primarni: ' : 'Auto odabir: '}
                            {row.chosenSourceName}
                          </div>
                        )}
                      </div>
                    </div>
                    {row.channelObj && (
                      <button
                        type="button"
                        onClick={() => onTuneChannel(row.channelObj!)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium sv-accent-soft rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3 h-3" />
                        Gledaj
                      </button>
                    )}
                  </div>

                  <div className="md:col-span-9 flex items-stretch gap-2 overflow-x-auto pb-1">
                    {row.programs.length === 0 ? (
                      <span className="text-xs sv-text-muted">
                        Nema rasporeda za ovaj kanal
                      </span>
                    ) : (
                      row.programs.slice(0, 10).map((prog) => {
                        const isLive = now >= prog.startMs && now < prog.stopMs;
                        return (
                          <button
                            key={prog.id}
                            type="button"
                            onClick={() => setSelectedProgram(prog)}
                            className={`text-left min-w-[200px] max-w-[260px] p-2.5 rounded-lg border transition-colors shrink-0 ${
                              isLive
                                ? 'sv-accent-soft sv-border-strong'
                                : 'sv-surface-alt sv-hover'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] sv-text-muted tabular-nums">
                              <span>
                                {formatHour(prog.startMs)} – {formatHour(prog.stopMs)}
                              </span>
                              {isLive && (
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                  UŽIVO
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-medium sv-text truncate mt-1">
                              {prog.title}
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

            {groupedByChannel.length > visibleRows.length && (
              <div className="p-4 border-t sv-border text-center">
                <button
                  type="button"
                  onClick={() => setVisibleChannels((prev) => prev + 50)}
                  className="px-4 py-2 text-xs font-medium sv-surface-alt sv-hover border sv-border-strong sv-text-secondary rounded-lg transition-colors"
                >
                  Prikaži još kanala ({groupedByChannel.length - visibleRows.length} preostalo)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
