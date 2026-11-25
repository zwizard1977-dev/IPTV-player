import { useState } from 'react';
import {
  FileUp,
  FolderOpen,
  Link2,
  Radio,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
import type {
  PlayerEngine,
  PlaylistSource,
  StreamFormat,
  UserSettings,
} from '../types/iptv';

interface SourcesSettingsViewProps {
  sources: PlaylistSource[];
  settings: UserSettings;
  isRefreshing: boolean;
  lastGlobalRefreshIso: string | null;
  onAddM3uUrl: (payload: {
    name: string;
    url: string;
    epgUrl?: string;
    autoRefresh: boolean;
  }) => Promise<void>;
  onUploadM3uFile: (file: File, name?: string) => Promise<void>;
  onAddXtream: (payload: {
    name: string;
    serverUrl: string;
    username: string;
    password: string;
    autoRefresh: boolean;
  }) => Promise<void>;
  onAddStalker: (payload: {
    name: string;
    portalUrl: string;
    macAddress: string;
    autoRefresh: boolean;
  }) => Promise<void>;
  onRefreshSingleSource: (sourceId: string) => Promise<void>;
  onRefreshAllSources: () => Promise<void>;
  onToggleSourceAutoRefresh: (sourceId: string) => void;
  onDeleteSource: (sourceId: string) => void;
  onUpdateSettings: (partial: Partial<UserSettings>) => void;
}

type SourceFormMode = 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker';

export function SourcesSettingsView({
  sources,
  settings,
  isRefreshing,
  lastGlobalRefreshIso,
  onAddM3uUrl,
  onUploadM3uFile,
  onAddXtream,
  onAddStalker,
  onRefreshSingleSource,
  onRefreshAllSources,
  onToggleSourceAutoRefresh,
  onDeleteSource,
  onUpdateSettings,
}: SourcesSettingsViewProps) {
  const [mode, setMode] = useState<SourceFormMode>('m3u_url');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // M3U URL form
  const [m3uName, setM3uName] = useState('');
  const [m3uUrl, setM3uUrl] = useState('');
  const [m3uEpgUrl, setM3uEpgUrl] = useState('');
  const [m3uAutoRefresh, setM3uAutoRefresh] = useState(true);

  // Local M3U File form
  const [localName, setLocalName] = useState('');

  // Xtream form
  const [xtName, setXtName] = useState('');
  const [xtServer, setXtServer] = useState('');
  const [xtUser, setXtUser] = useState('');
  const [xtPass, setXtPass] = useState('');
  const [xtAutoRefresh, setXtAutoRefresh] = useState(true);

  // Stalker form
  const [stName, setStName] = useState('');
  const [stPortal, setStPortal] = useState('');
  const [stMac, setStMac] = useState('00:1A:79:00:00:01');
  const [stAutoRefresh, setStAutoRefresh] = useState(true);

  const handleM3uSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      await onAddM3uUrl({
        name: m3uName.trim() || 'M3U Lista',
        url: m3uUrl.trim(),
        epgUrl: m3uEpgUrl.trim() || undefined,
        autoRefresh: m3uAutoRefresh,
      });
      setM3uName('');
      setM3uUrl('');
      setM3uEpgUrl('');
      setFeedback({ type: 'ok', text: 'M3U lista uspješno dodana i učitana.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Dodavanje M3U liste nije uspjelo.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleXtreamSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      await onAddXtream({
        name: xtName.trim() || 'Xtream Codes',
        serverUrl: xtServer.trim(),
        username: xtUser.trim(),
        password: xtPass.trim(),
        autoRefresh: xtAutoRefresh,
      });
      setXtName('');
      setXtServer('');
      setXtUser('');
      setXtPass('');
      setFeedback({ type: 'ok', text: 'Xtream Codes račun uspješno spojen.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Spajanje na Xtream API nije uspjelo.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStalkerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      await onAddStalker({
        name: stName.trim() || 'Stalker Portal',
        portalUrl: stPortal.trim(),
        macAddress: stMac.trim(),
        autoRefresh: stAutoRefresh,
      });
      setStName('');
      setStPortal('');
      setFeedback({ type: 'ok', text: 'Stalker Portal i MAC adresa uspješno spremljeni.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Spajanje na Stalker Portal nije uspjelo.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Add Source Forms */}
      <div className="lg:col-span-7 bg-[#121824] border border-slate-800 rounded-xl p-6 space-y-5">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Dodaj vlastiti IPTV izvor (Player Only)
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Ovo je isključivo player bez ugrađenih kanala: unesite svoj Xtream Codes login, M3U listu (URL ili lokalnu datoteku) ili Stalker/Ministra portal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => setMode('m3u_url')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'm3u_url'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            M3U URL
          </button>
          <button
            type="button"
            onClick={() => setMode('m3u_file')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'm3u_file'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Lokalna .m3u datoteka
          </button>
          <button
            type="button"
            onClick={() => setMode('xtream')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'xtream'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            Xtream Codes
          </button>
          <button
            type="button"
            onClick={() => setMode('stalker')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'stalker'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            Stalker / Ministra
          </button>
        </div>

        {mode === 'm3u_url' && (
          <form onSubmit={handleM3uSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Naziv liste</label>
                <input
                  type="text"
                  value={m3uName}
                  onChange={(e) => setM3uName(e.target.value)}
                  placeholder="Npr. Domaći TV Box kanali"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  EPG XMLTV URL (opcionalno)
                </label>
                <input
                  type="url"
                  value={m3uEpgUrl}
                  onChange={(e) => setM3uEpgUrl(e.target.value)}
                  placeholder="https://primjer.hr/epg.xml"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">M3U / M3U8 URL adresa</label>
              <input
                type="url"
                required
                value={m3uUrl}
                onChange={(e) => setM3uUrl(e.target.value)}
                placeholder="https://server.primjer.hr/playlist.m3u8"
                className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={m3uAutoRefresh}
                onChange={(e) => setM3uAutoRefresh(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B0F17] text-blue-600"
              />
              Automatski osvježi ovu listu pri pokretanju aplikacije
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Spajanje...' : 'Učitaj i spremi M3U URL'}
            </button>
          </form>
        )}

        {mode === 'm3u_file' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Naziv lokalne liste (opcionalno)
              </label>
              <input
                type="text"
                value={localName}
                onChange={(e) => setLocalName(e.target.value)}
                placeholder="Npr. USB Stick Lista"
                className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
              />
            </div>

            <label className="flex flex-col items-center justify-center gap-2.5 border border-dashed border-slate-700 hover:border-blue-500 rounded-xl p-8 bg-[#0B0F17] cursor-pointer transition-colors text-center">
              <FileUp className="w-6 h-6 text-blue-400" />
              <div className="space-y-1">
                <span className="block text-sm font-medium text-slate-200">
                  Odaberi .m3u ili .m3u8 datoteku s TV Boxa ili USB-a
                </span>
                <span className="block text-xs text-slate-400">
                  Datoteka se parsira lokalno bez slanja sadržaja na vanjski poslužitelj
                </span>
              </div>
              <input
                type="file"
                accept=".m3u,.m3u8"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setSubmitting(true);
                  setFeedback(null);
                  onUploadM3uFile(file, localName.trim() || undefined)
                    .then(() => {
                      setLocalName('');
                      setFeedback({
                        type: 'ok',
                        text: `Lokalna datoteka "${file.name}" uspješno učitana.`,
                      });
                    })
                    .catch((err) =>
                      setFeedback({
                        type: 'err',
                        text:
                          err instanceof Error
                            ? err.message
                            : 'Neuspješno učitavanje lokalne datoteke.',
                      }),
                    )
                    .finally(() => setSubmitting(false));
                }}
              />
            </label>
          </div>
        )}

        {mode === 'xtream' && (
          <form onSubmit={handleXtreamSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Naziv profila</label>
                <input
                  type="text"
                  value={xtName}
                  onChange={(e) => setXtName(e.target.value)}
                  placeholder="Npr. Xtream Glavni"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Poslužitelj (URL za player_api.php)
                </label>
                <input
                  type="url"
                  required
                  value={xtServer}
                  onChange={(e) => setXtServer(e.target.value)}
                  placeholder="http://xtream.primjer.hr:8080"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Korisničko ime</label>
                <input
                  type="text"
                  required
                  value={xtUser}
                  onChange={(e) => setXtUser(e.target.value)}
                  placeholder="korisnik"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Lozinka</label>
                <input
                  type="password"
                  required
                  value={xtPass}
                  onChange={(e) => setXtPass(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={xtAutoRefresh}
                onChange={(e) => setXtAutoRefresh(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B0F17] text-blue-600"
              />
              Automatski osvježi putem player_api.php pri ulasku u aplikaciju
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Autentifikacija...' : 'Spoji Xtream Codes API'}
            </button>
          </form>
        )}

        {mode === 'stalker' && (
          <form onSubmit={handleStalkerSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Naziv portala</label>
                <input
                  type="text"
                  value={stName}
                  onChange={(e) => setStName(e.target.value)}
                  placeholder="Npr. MAG TV Box Portal"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  MAC adresa uređaja
                </label>
                <input
                  type="text"
                  required
                  value={stMac}
                  onChange={(e) => setStMac(e.target.value)}
                  placeholder="00:1A:79:XX:XX:XX"
                  className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none uppercase"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Stalker / Ministra Portal URL (portal.php)
              </label>
              <input
                type="url"
                required
                value={stPortal}
                onChange={(e) => setStPortal(e.target.value)}
                placeholder="http://portal.primjer.hr/stalker_portal/c/portal.php"
                className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={stAutoRefresh}
                onChange={(e) => setStAutoRefresh(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B0F17] text-blue-600"
              />
              Automatski osvježi Stalker/Ministra kanale pri ulasku u aplikaciju
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Handshake...' : 'Spoji Stalker / Ministra Portal'}
            </button>
          </form>
        )}

        {feedback && (
          <div
            className={`text-xs px-3.5 py-2.5 rounded-lg border ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                : 'bg-red-950/40 border-red-800 text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Right: Refresh & Player Preferences + Saved Sources */}
      <div className="lg:col-span-5 space-y-6">
        <div className="bg-[#121824] border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-100">
              Postavke ažuriranja i playera
            </h2>
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onRefreshAllSources}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              {isRefreshing ? 'Osvježavanje...' : 'Ručno osvježi sve'}
            </button>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoRefreshOnStart}
                onChange={(e) =>
                  onUpdateSettings({ autoRefreshOnStart: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 bg-[#0B0F17] text-blue-600"
              />
              <div className="space-y-0.5">
                <span className="block text-sm font-medium text-slate-200">
                  Automatsko ažuriranje pri ulasku u aplikaciju
                </span>
                <span className="block text-xs text-slate-400">
                  Osvježava sve URL liste i XMLTV vodič prilikom svakog pokretanja i povratka u aplikaciju.
                </span>
              </div>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Preferirani format toka
                </label>
                <select
                  value={settings.preferredFormat}
                  onChange={(e) =>
                    onUpdateSettings({ preferredFormat: e.target.value as StreamFormat })
                  }
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                >
                  <option value="auto">Automatski (.m3u8 / .ts / .mp4)</option>
                  <option value="m3u8">HLS (.m3u8)</option>
                  <option value="ts">MPEG-TS (.ts)</option>
                  <option value="mp4">MP4 (.mp4)</option>
                  <option value="mkv">Matroska (.mkv)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Playback Engine (3 opcije)
                </label>
                <select
                  value={settings.playerEngine}
                  onChange={(e) =>
                    onUpdateSettings({ playerEngine: e.target.value as PlayerEngine })
                  }
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                >
                  <option value="media3_exoplayer">
                    ExoPlayer (Media3) — Trenutni Live TV
                  </option>
                  <option value="media_kit">
                    libmpv (FFmpeg) — Najšira kompatibilnost
                  </option>
                  <option value="vlc">
                    VLC Player (libVLC) — Eksterni i Android TV
                  </option>
                </select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  <span className="text-slate-200 font-medium">ExoPlayer (Media3)</span> pruža gotovo trenutačno prebacivanje Live TV kanala, <span className="text-slate-200 font-medium">libmpv (FFmpeg / media_kit)</span> osigurava najširu podršku za .mkv, .ts i HEVC, dok <span className="text-slate-200 font-medium">VLC Player (libVLC)</span> nudi izravno pokretanje i .m3u izvoz za VLC desktop/TV Box player.
                </p>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="block text-xs font-medium text-slate-300">
                  Naziv ovog uređaja
                </label>
                <input
                  type="text"
                  value={settings.activeDeviceName}
                  onChange={(e) =>
                    onUpdateSettings({ activeDeviceName: e.target.value })
                  }
                  placeholder="Npr. Dnevni TV Box"
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
                />
              </div>
            </div>

            {(settings.preferredFormat === 'ts' || settings.preferredFormat === 'mkv') && (
              <p className="text-xs text-amber-300/90 leading-relaxed">
                Format ili stream nije dostupan u pregledniku (za .mkv / .ts preporučujemo izvoz u Flutter media_kit player).
              </p>
            )}

            {lastGlobalRefreshIso && (
              <p className="text-xs text-slate-400 tabular-nums pt-1">
                Zadnje osvježavanje:{' '}
                {new Date(lastGlobalRefreshIso).toLocaleString('hr-HR')}
              </p>
            )}
          </div>
        </div>

        {/* Saved Sources List */}
        <div className="bg-[#121824] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Spremljeni izvori</h3>
            <span className="text-xs text-slate-400 tabular-nums">{sources.length}</span>
          </div>

          {sources.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Nema spremljenih IPTV izvora. Dodajte M3U, Xtream ili Stalker s lijeve strane.
            </div>
          ) : (
            <div className="divide-y divide-slate-800">
              {sources.map((src) => (
                <div key={src.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="text-sm font-medium text-slate-100 truncate">
                      {src.name}
                    </div>
                    <div className="text-xs text-slate-400 truncate tabular-nums">
                      <span className="font-mono uppercase">{src.sourceType}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{src.channelCount} kanala</span>
                      {src.macAddress && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono">{src.macAddress}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {src.sourceType !== 'm3u_file' && (
                      <>
                        <button
                          type="button"
                          onClick={() => onToggleSourceAutoRefresh(src.id)}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                            src.autoRefresh
                              ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                              : 'bg-[#0B0F17] border-slate-800 text-slate-400'
                          }`}
                        >
                          {src.autoRefresh ? 'Auto: DA' : 'Auto: NE'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRefreshSingleSource(src.id)}
                          aria-label="Osvježi izvor"
                          className="p-1.5 rounded-md bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 text-slate-300"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteSource(src.id)}
                      aria-label="Obriši izvor"
                      className="p-1.5 rounded-md bg-[#0B0F17] hover:bg-red-950/60 border border-slate-800 text-slate-400 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
