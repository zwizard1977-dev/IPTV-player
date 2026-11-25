import { useMemo, useState } from 'react';
import { Calendar, FileUp, Play, RefreshCw } from 'lucide-react';
import type { Channel, EpgProgram } from '../types/iptv';

interface EpgGuideViewProps {
  channels: Channel[];
  epgPrograms: EpgProgram[];
  defaultEpgUrl: string;
  isLoadingEpg: boolean;
  onFetchEpgUrl: (url: string) => Promise<void>;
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
  defaultEpgUrl,
  isLoadingEpg,
  onFetchEpgUrl,
  onUploadXmltvFile,
  onTuneChannel,
}: EpgGuideViewProps) {
  const [epgInput, setEpgInput] = useState(defaultEpgUrl);
  const [selectedProgram, setSelectedProgram] = useState<EpgProgram | null>(null);
  const [epgError, setEpgError] = useState<string | null>(null);

  const groupedByChannel = useMemo(() => {
    const map = new Map<
      string,
      { label: string; channelObj?: Channel; programs: EpgProgram[] }
    >();

    for (const ch of channels) {
      const key = (ch.tvgId || ch.name).toLowerCase();
      if (!map.has(key)) {
        map.set(key, { label: ch.name, channelObj: ch, programs: [] });
      }
    }

    for (const prog of epgPrograms) {
      const key = prog.channelId.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.programs.push(prog);
      } else {
        map.set(key, {
          label: prog.channelName || prog.channelId,
          programs: [prog],
        });
      }
    }

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        programs: entry.programs.sort((a, b) => a.startMs - b.startMs),
      }))
      .filter((entry) => entry.programs.length > 0 || entry.channelObj);
  }, [channels, epgPrograms]);

  const handleLoadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epgInput.trim()) return;
    setEpgError(null);
    try {
      await onFetchEpgUrl(epgInput.trim());
    } catch (err) {
      setEpgError(err instanceof Error ? err.message : 'Greška pri učitavanju XMLTV vodiča.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#121824] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-100">
              XMLTV & M3U EPG TV vodič
            </h2>
            <p className="text-xs text-slate-400">
              Učitajte XMLTV URL adresu ili lokalnu .xml datoteku s TV rasporedom uživo ({epgPrograms.length} emisija u memoriji).
            </p>
          </div>

          <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0">
            <FileUp className="w-4 h-4 text-blue-400" />
            Učitaj lokalni XMLTV (.xml)
            <input
              type="file"
              accept=".xml,.xmltv"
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
                }
              }}
            />
          </label>
        </div>

        <form onSubmit={handleLoadUrl} className="flex flex-col sm:flex-row gap-3">
          <input
            type="url"
            value={epgInput}
            onChange={(e) => setEpgInput(e.target.value)}
            placeholder="https://primjer.hr/epg/guide.xml"
            className="flex-1 bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3.5 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-500 outline-none"
          />
          <button
            type="submit"
            disabled={isLoadingEpg}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${isLoadingEpg ? 'animate-spin' : ''}`} />
            {isLoadingEpg ? 'Učitavanje...' : 'Dohvati XMLTV EPG'}
          </button>
        </form>

        {epgError && <p className="text-xs text-red-400">{epgError}</p>}
      </div>

      {selectedProgram && (
        <div className="bg-[#121824] border border-slate-700 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs text-blue-400 tabular-nums">
              {selectedProgram.channelName || selectedProgram.channelId} ·{' '}
              {formatHour(selectedProgram.startMs)} – {formatHour(selectedProgram.stopMs)}
              {selectedProgram.category ? ` · ${selectedProgram.category}` : ''}
            </div>
            <h3 className="text-sm font-semibold text-slate-100">{selectedProgram.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              {selectedProgram.description || 'Nema dodatnog opisa emisije.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSelectedProgram(null)}
            className="px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-lg whitespace-nowrap shrink-0"
          >
            Zatvori opis
          </button>
        </div>
      )}

      <div className="bg-[#121824] border border-slate-800 rounded-xl overflow-hidden">
        {groupedByChannel.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Calendar className="w-7 h-7 text-slate-500 mx-auto" />
            <h3 className="text-sm font-semibold text-slate-200">
              Nema učitanih EPG podataka
            </h3>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Unesite XMLTV URL, učitajte M3U listu s ugrađenim url-tvg atributom ili pokrenite testne streamove u pregledu TV Uživo.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {groupedByChannel.map((row, idx) => {
              const now = Date.now();
              return (
                <div
                  key={`${row.label}_${idx}`}
                  className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 items-center"
                >
                  <div className="md:col-span-3 flex items-center justify-between gap-2 pr-2">
                    <span className="text-sm font-medium text-slate-100 truncate">
                      {row.label}
                    </span>
                    {row.channelObj && (
                      <button
                        type="button"
                        onClick={() => onTuneChannel(row.channelObj!)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-blue-600/15 hover:bg-blue-600/25 text-blue-300 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3 h-3" />
                        Gledaj
                      </button>
                    )}
                  </div>

                  <div className="md:col-span-9 flex items-stretch gap-2 overflow-x-auto pb-1">
                    {row.programs.length === 0 ? (
                      <span className="text-xs text-slate-500">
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
                                ? 'bg-blue-600/15 border-blue-500/50 text-slate-100'
                                : 'bg-[#0B0F17] border-slate-800 hover:border-slate-700 text-slate-300'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
                              <span>
                                {formatHour(prog.startMs)} – {formatHour(prog.stopMs)}
                              </span>
                              {isLive && (
                                <span className="text-emerald-400 font-semibold">UŽIVO</span>
                              )}
                            </div>
                            <div className="text-xs font-medium text-slate-100 truncate mt-1">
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
        )}
      </div>
    </div>
  );
}
