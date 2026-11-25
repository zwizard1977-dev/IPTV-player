import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Shield,
  Square,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Channel, EpgProgram, PlayerEngine, StreamFormat } from '../types/iptv';
import { detectContentType } from '../utils/m3uParser';

mpegts.LoggingControl.applyConfig({
  enableAll: false,
  enableDebug: false,
  enableVerbose: false,
  enableInfo: false,
  enableWarn: false,
  enableError: false,
});

interface SeriesEpisode {
  id: string;
  season: number;
  episodeNum: number;
  title: string;
  url: string;
  format: Channel['format'];
}

interface SeriesInfoFallback {
  plot?: string;
  cover?: string;
  rating?: string;
  genre?: string;
  cast?: string;
  director?: string;
  releaseDate?: string;
}

interface VideoPlayerProps {
  channel: Channel | null;
  currentProgram: EpgProgram | null;
  nextProgram: EpgProgram | null;
  preferredFormat: StreamFormat;
  playerEngine: PlayerEngine;
  useStreamProxy: boolean;
  onToggleProxy: () => void;
  onToggleEngine: () => void;
  onLoadTestStreams: () => void;
  onOpenSourcesTab?: () => void;
  onOpenFlutterTab?: () => void;
  onSeriesInfoLoaded?: (info: SeriesInfoFallback | null) => void;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('hr-HR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatMediaClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const sec = Math.floor(totalSeconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function VideoPlayer({
  channel,
  currentProgram,
  nextProgram,
  preferredFormat,
  playerEngine,
  useStreamProxy,
  onToggleProxy,
  onToggleEngine,
  onLoadTestStreams,
  onOpenSourcesTab,
  onOpenFlutterTab,
  onSeriesInfoLoaded,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [formatOverride, setFormatOverride] = useState<StreamFormat | null>(null);
  const [autoProxyActive, setAutoProxyActive] = useState(false);
  const [userAllCodecs, setUserAllCodecs] = useState(false);
  const [autoTranscodeActive, setAutoTranscodeActive] = useState(false);
  const [transcodeFailed, setTranscodeFailed] = useState(false);
  const [resolvedFormat, setResolvedFormat] = useState<Channel['format'] | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [effectiveUrlOverride, setEffectiveUrlOverride] = useState<string | null>(null);

  const [seriesEpisodes, setSeriesEpisodes] = useState<SeriesEpisode[]>([]);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [transcodeOffsetSec, setTranscodeOffsetSec] = useState(0);

  useEffect(() => {
    setFormatOverride(null);
    setAutoProxyActive(false);
    setAutoTranscodeActive(false);
    setTranscodeFailed(false);
    setResolvedFormat(null);
    setRetryNonce(0);
    setEffectiveUrlOverride(null);
    setSeriesEpisodes([]);
    setSelectedEpisodeId(null);
    setCopiedUrl(false);
    setCurrentTime(0);
    setDuration(0);
    setTranscodeOffsetSec(0);
    onSeriesInfoLoaded?.(null);
  }, [channel?.id, channel?.url, onSeriesInfoLoaded]);

  // Fetch Xtream series episodes when a series channel with seriesMeta is selected
  useEffect(() => {
    const meta = channel?.seriesMeta;
    if (!meta) return;
    let cancelled = false;
    setLoadingEpisodes(true);
    setErrorMsg(null);
    setErrorDetail(null);

    fetch('/api/iptv/xtream-series-episodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta),
    })
      .then(async (res) => {
        const data = (await res.json()) as {
          episodes?: SeriesEpisode[];
          seriesInfo?: SeriesInfoFallback;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'Dohvaćanje epizoda nije uspjelo.');
        return data;
      })
      .then((data) => {
        if (cancelled) return;
        const eps = data.episodes || [];
        setSeriesEpisodes(eps);
        onSeriesInfoLoaded?.(data.seriesInfo || null);
        if (eps.length > 0) {
          setSelectedEpisodeId(eps[0].id);
          setEffectiveUrlOverride(eps[0].url);
        } else {
          setErrorMsg('Za ovu seriju nisu pronađene dostupne epizode.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(
          'Format ili stream nije dostupan u pregledniku (za .mkv / .ts preporučujemo izvoz u Flutter media_kit player).',
        );
        setErrorDetail(err instanceof Error ? err.message : 'Dohvaćanje epizoda serije nije uspjelo.');
      })
      .finally(() => {
        if (!cancelled) setLoadingEpisodes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [channel?.id, channel?.seriesMeta, onSeriesInfoLoaded]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    const destroyMpegts = () => {
      const player = mpegtsRef.current;
      if (!player) return;
      mpegtsRef.current = null;
      try {
        player.pause();
      } catch {
        // ignore teardown errors
      }
      try {
        player.unload();
      } catch {
        // ignore teardown errors
      }
      try {
        player.detachMediaElement();
      } catch {
        // ignore teardown errors
      }
      try {
        player.destroy();
      } catch {
        // ignore teardown errors
      }
    };

    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      destroyMpegts();
      video.oncanplay = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };

    cleanup();
    setErrorMsg(null);
    setErrorDetail(null);

    if (!channel) {
      setIsPlaying(false);
      setIsBuffering(false);
      return;
    }

    const activeStreamUrl = effectiveUrlOverride || channel.url;
    if (!activeStreamUrl) {
      setIsPlaying(false);
      setIsBuffering(loadingEpisodes);
      return;
    }

    const isHttpsPage =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isHttpStream = activeStreamUrl.trim().toLowerCase().startsWith('http://');
    const shouldUseProxy = useStreamProxy || autoProxyActive || (isHttpsPage && isHttpStream);
    const shouldTranscode = (userAllCodecs || autoTranscodeActive) && !transcodeFailed;

    const startPlayback = async () => {
      setIsBuffering(true);

      let effectiveFormat: Channel['format'] =
        formatOverride && formatOverride !== 'auto'
          ? formatOverride
          : preferredFormat !== 'auto'
            ? preferredFormat
            : channel.format;

      if (shouldTranscode) {
        setResolvedFormat(effectiveFormat === 'unknown' ? 'mp4' : effectiveFormat);
        const transcodeUrl = `/api/iptv/transcode-stream?url=${encodeURIComponent(activeStreamUrl)}${
          transcodeOffsetSec > 0 ? `&ss=${transcodeOffsetSec}` : ''
        }`;
        video.src = transcodeUrl;
        video.oncanplay = () => {
          if (!cancelled) setIsBuffering(false);
        };
        video.onerror = () => {
          if (cancelled) return;
          setIsBuffering(false);
          setTranscodeFailed(true);
          setAutoTranscodeActive(false);
          setErrorMsg(
            'Format ili stream nije dostupan u pregledniku (za .mkv / .ts preporučujemo izvoz u Flutter media_kit player).',
          );
          setErrorDetail(
            'FFmpeg univerzalni transkoder nije mogao obraditi ovaj izvor (tok je nedostupan, kriptiran ili blokiran).',
          );
        };
        video
          .play()
          .then(() => {
            if (!cancelled) {
              setIsBuffering(false);
              setIsPlaying(true);
            }
          })
          .catch(() => {
            if (!cancelled) setIsBuffering(false);
          });
        return;
      }

      let isMpegTsVerified = false;
      if (effectiveFormat === 'unknown' || effectiveFormat === 'ts') {
        try {
          const probeRes = await fetch(
            `/api/iptv/probe-stream?url=${encodeURIComponent(activeStreamUrl)}`,
          );
          if (cancelled) return;
          const probe = (await probeRes.json()) as {
            ok?: boolean;
            status?: number;
            format?: Channel['format'];
            isMpegTsVerified?: boolean;
            error?: string;
          };
          if (probe.ok === false && probe.status && probe.status >= 400) {
            setIsBuffering(false);
            setErrorMsg(
              'Format ili stream nije dostupan u pregledniku (za .mkv / .ts preporučujemo izvoz u Flutter media_kit player).',
            );
            setErrorDetail(
              probe.error || `Izvorni poslužitelj vratio je HTTP status ${probe.status}.`,
            );
            return;
          }
          isMpegTsVerified = Boolean(probe.isMpegTsVerified);
          if (probe.format && probe.format !== 'unknown') {
            effectiveFormat = probe.format;
          }
        } catch {
          // Nastavi s fallback detekcijom ako probe ne odgovori
        }
      }

      if (cancelled) return;

      if (effectiveFormat === 'unknown') {
        const lower = activeStreamUrl.toLowerCase();
        if (lower.includes('.m3u8')) effectiveFormat = 'm3u8';
        else if (lower.includes('.mp4')) effectiveFormat = 'mp4';
        else if (lower.includes('.mkv')) effectiveFormat = 'mkv';
        else if (isMpegTsVerified) effectiveFormat = 'ts';
        else {
          // Unknown binary / non-TS stream -> route straight through FFmpeg instead of feeding mpegts.js non-TS bytes
          setAutoTranscodeActive(true);
          return;
        }
      }

      setResolvedFormat(effectiveFormat);

      // Native browser <video> cannot decode Matroska (.mkv) / AVI directly -> route immediately through FFmpeg
      if (effectiveFormat === 'mkv' && !transcodeFailed) {
        setAutoTranscodeActive(true);
        return;
      }

      // If marked .ts but server probe did NOT confirm 0x47 MPEG-TS / FLV sync bytes, route through FFmpeg
      if (effectiveFormat === 'ts' && !isMpegTsVerified && !transcodeFailed) {
        setAutoTranscodeActive(true);
        return;
      }

      const playbackUrl = shouldUseProxy
        ? `/api/iptv/stream-proxy?url=${encodeURIComponent(activeStreamUrl)}`
        : activeStreamUrl;

      const failWithDetails = (detail: string, allowTranscodeFallback = true) => {
        if (cancelled) return;
        destroyMpegts();
        if (allowTranscodeFallback && !transcodeFailed && !autoTranscodeActive) {
          setAutoTranscodeActive(true);
          return;
        }
        if (!shouldUseProxy && !autoProxyActive) {
          setAutoProxyActive(true);
          return;
        }
        setIsBuffering(false);
        setErrorMsg(
          'Format ili stream nije dostupan u pregledniku (za .mkv / .ts preporučujemo izvoz u Flutter media_kit player).',
        );
        setErrorDetail(detail);
      };

      if (effectiveFormat === 'm3u8') {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: false,
            lowLatencyMode: true,
          });
          hlsRef.current = hls;
          hls.loadSource(playbackUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (cancelled) return;
            setIsBuffering(false);
            video
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => setIsPlaying(false));
          });
          hls.on(Hls.Events.ERROR, async (_event, data) => {
            if (!data.fatal || cancelled) return;
            if (hlsRef.current) {
              hlsRef.current.destroy();
              hlsRef.current = null;
            }
            const detailsStr = String(data.details || '');
            const code = data.response?.code;

            if (
              detailsStr.includes('manifestParsingError') ||
              detailsStr.includes('manifestLoadError')
            ) {
              try {
                const probeRes = await fetch(
                  `/api/iptv/probe-stream?url=${encodeURIComponent(activeStreamUrl)}`,
                );
                if (cancelled) return;
                const probe = (await probeRes.json()) as {
                  ok?: boolean;
                  status?: number;
                  format?: Channel['format'];
                  error?: string;
                };
                if (probe.format === 'ts' && formatOverride !== 'ts') {
                  setFormatOverride('ts');
                  return;
                }
                if (
                  !effectiveUrlOverride &&
                  /\.m3u8(\?.*)?$/i.test(activeStreamUrl) &&
                  formatOverride !== 'ts'
                ) {
                  const tsCandidate = activeStreamUrl.replace(/\.m3u8(\?.*)?$/i, '.ts$1');
                  const tsProbeRes = await fetch(
                    `/api/iptv/probe-stream?url=${encodeURIComponent(tsCandidate)}`,
                  );
                  if (cancelled) return;
                  const tsProbe = (await tsProbeRes.json()) as {
                    ok?: boolean;
                    format?: Channel['format'];
                  };
                  if (tsProbe.ok !== false && tsProbe.format === 'ts') {
                    setEffectiveUrlOverride(tsCandidate);
                    setFormatOverride('ts');
                    return;
                  }
                }
                if (probe.error) {
                  failWithDetails(probe.error, false);
                  return;
                }
              } catch {
                // Fall through to standard error reporting
              }
            }

            const reason = code
              ? `HLS poslužitelj vratio je HTTP ${code} (${detailsStr}).`
              : `HLS pogreška (${detailsStr}) ili nepodržan kodek (npr. HEVC/AC-3).`;
            failWithDetails(reason, !code || code < 400);
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = playbackUrl;
          video.oncanplay = () => {
            if (!cancelled) setIsBuffering(false);
          };
          video.onerror = () =>
            failWithDetails('Nativna HLS reprodukcija nije uspjela za ovaj stream.');
          video
            .play()
            .then(() => setIsPlaying(true))
            .catch(() => setIsBuffering(false));
        } else {
          failWithDetails('Preglednik ne podržava HLS MSE reprodukciju.');
        }
        return;
      }

      if (effectiveFormat === 'ts') {
        if (mpegts.getFeatureList().mseLivePlayback) {
          const player = mpegts.createPlayer(
            {
              type: 'mpegts',
              isLive: true,
              url: playbackUrl,
            },
            {
              enableWorker: false,
              enableStashBuffer: true,
              stashInitialSize: 128,
              liveBufferLatencyChasing: false,
            },
          );
          mpegtsRef.current = player;
          player.on(mpegts.Events.ERROR, (errorType, errorDetailCode) => {
            destroyMpegts();
            failWithDetails(
              `MPEG-TS MSE nije mogao dekodirati tok (${String(errorType)}: ${String(errorDetailCode)}). Mogući HEVC/H.265 video ili AC-3 zvuk.`,
              true,
            );
          });
          player.attachMediaElement(video);
          player.load();
          video.oncanplay = () => {
            if (!cancelled) setIsBuffering(false);
          };
          video
            .play()
            .then(() => {
              if (!cancelled) {
                setIsBuffering(false);
                setIsPlaying(true);
              }
            })
            .catch(() => setIsBuffering(false));
        } else {
          failWithDetails('Preglednik ne podržava MSE reprodukciju za .ts streamove.', true);
        }
        return;
      }

      video.src = playbackUrl;
      video.oncanplay = () => {
        if (!cancelled) setIsBuffering(false);
      };
      video.onerror = () => {
        const detail =
          'Video element nije mogao dekodirati stream (mogući HEVC/AC-3/DTS kodek ili CORS).';
        failWithDetails(detail, true);
      };
      video
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          if (!cancelled) {
            setIsBuffering(false);
          }
        });
    };

    startPlayback();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [
    autoProxyActive,
    autoTranscodeActive,
    channel,
    effectiveUrlOverride,
    formatOverride,
    loadingEpisodes,
    preferredFormat,
    retryNonce,
    transcodeFailed,
    transcodeOffsetSec,
    useStreamProxy,
    userAllCodecs,
  ]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || !channel) return;
    if (video.paused) {
      video
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {});
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleStop = () => {
    const video = videoRef.current;
    if (!video || !channel) return;
    video.pause();
    setIsPlaying(false);
    try {
      if (video.seekable && video.seekable.length > 0) {
        video.currentTime = 0;
      } else if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = 0;
      }
    } catch {
      // ignore if underlying MSE buffer does not permit immediate rewind
    }
    setCurrentTime(0);
  };

  const handleSeekRelative = (deltaSeconds: number) => {
    const video = videoRef.current;
    if (!video || !channel) return;
    const canSeekDirect =
      !transcodeActive &&
      ((Number.isFinite(video.duration) && video.duration > 0) ||
        (video.seekable && video.seekable.length > 0));

    if (canSeekDirect) {
      const maxPos =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : video.seekable.end(video.seekable.length - 1);
      const next = Math.max(0, Math.min(maxPos, video.currentTime + deltaSeconds));
      try {
        video.currentTime = next;
        setCurrentTime(next);
      } catch {
        // ignore seek error on unbuffered segment
      }
      return;
    }

    if (transcodeActive) {
      const basePos = transcodeOffsetSec + (Number.isFinite(video.currentTime) ? video.currentTime : 0);
      const nextOffset = Math.max(0, Math.floor(basePos + deltaSeconds));
      setTranscodeOffsetSec(nextOffset);
      setCurrentTime(0);
    }
  };

  const handleSeekBarChange = (nextSeconds: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.max(0, Math.min(duration, nextSeconds));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const handleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      containerRef.current.requestFullscreen().catch(() => {});
    }
  };

  const contentType = channel
    ? channel.contentType || detectContentType(channel.group, channel.url, channel.name)
    : 'live';
  const transcodeActive = (userAllCodecs || autoTranscodeActive) && !transcodeFailed;
  const activeStreamUrl = effectiveUrlOverride || channel?.url || '';
  const engineLabel =
    playerEngine === 'media3_exoplayer'
      ? 'ExoPlayer (Media3)'
      : playerEngine === 'media_kit'
        ? 'libmpv (FFmpeg)'
        : 'VLC (libVLC)';

  const downloadVlcM3u = () => {
    if (!channel || !activeStreamUrl) return;
    const safeName = channel.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48) || 'stream';
    const content = `#EXTM3U\n#EXTINF:-1,${channel.name}\n${activeStreamUrl}\n`;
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

  const copyStreamUrl = () => {
    if (!activeStreamUrl || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(activeStreamUrl)
      .then(() => {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full aspect-video bg-[#080B12] border border-slate-800 rounded-xl overflow-hidden group"
    >
      {!channel ? (
        <div className="relative w-full h-full flex items-center justify-center">
          <img
            src="/src/assets/images/tv_standby_backdrop_1795595635016.jpg"
            alt="TV Studio kalibracijska pozadina"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17]/65 to-transparent" />
          <div className="relative z-10 max-w-xl text-center px-6 space-y-4">
            <div className="mx-auto w-12 h-12 rounded-xl bg-slate-900/90 border border-slate-700 flex items-center justify-center text-blue-400">
              <Tv className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-lg font-semibold text-slate-100">
                Isključivo IPTV Player — Unesite vlastite izvore
              </h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                Aplikacija ne sadrži kanale: povežite vlastiti Xtream login, M3U listu (URL ili lokalnu datoteku) ili Stalker/Ministra portal.
              </p>
              <p className="text-xs text-slate-400 leading-relaxed">
                Tri playback enginea: <span className="text-slate-200 font-medium">ExoPlayer (Media3)</span> za brzi Live TV, <span className="text-slate-200 font-medium">libmpv (FFmpeg)</span> za najširu kompatibilnost i <span className="text-slate-200 font-medium">VLC (libVLC)</span> za izravno vanjsko pokretanje i .m3u izvoz.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {onOpenSourcesTab && (
                <button
                  type="button"
                  onClick={onOpenSourcesTab}
                  className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Dodaj vlastiti izvor
                </button>
              )}
              <button
                type="button"
                onClick={onLoadTestStreams}
                className="px-4 py-2 text-sm font-medium bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Učitaj javne testne streamove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <video
            ref={videoRef}
            className="w-full h-full object-contain bg-black"
            playsInline
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              if (Number.isFinite(t)) setCurrentTime(t);
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) && d > 0 ? d : 0);
            }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) && d > 0 ? d : 0);
            }}
          />

          {(isBuffering || loadingEpisodes) && !errorMsg && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/50 pointer-events-none">
              <div className="flex items-center gap-2.5 px-4 py-2 bg-slate-900/90 border border-slate-700 rounded-lg text-sm text-slate-200">
                <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
                {loadingEpisodes
                  ? 'Dohvaćanje epizoda serije...'
                  : transcodeActive
                    ? 'FFmpeg konverzija kodeka (H.264/AAC)...'
                    : 'Učitavanje toka...'}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0B0F17]/92 p-6">
              <div className="max-w-lg text-center space-y-3">
                <p className="text-sm font-medium text-red-400">{errorMsg}</p>
                {errorDetail && (
                  <p className="text-xs text-slate-400 leading-relaxed">{errorDetail}</p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setTranscodeFailed(false);
                      setAutoTranscodeActive(true);
                      setUserAllCodecs(true);
                      setRetryNonce((n) => n + 1);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border bg-emerald-600/20 border-emerald-500/60 text-emerald-200 hover:bg-emerald-600/30 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    Svi kodeci (FFmpeg)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTranscodeFailed(false);
                      setAutoTranscodeActive(false);
                      setUserAllCodecs(false);
                      setFormatOverride('m3u8');
                      setRetryNonce((n) => n + 1);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      (formatOverride || resolvedFormat) === 'm3u8'
                        ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    Probaj kao HLS (.m3u8)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTranscodeFailed(false);
                      setAutoTranscodeActive(false);
                      setUserAllCodecs(false);
                      setFormatOverride('ts');
                      setRetryNonce((n) => n + 1);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      (formatOverride || resolvedFormat) === 'ts'
                        ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    Probaj kao MPEG-TS (.ts)
                  </button>
                  <button
                    type="button"
                    onClick={onToggleProxy}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Shield className="w-3.5 h-3.5 text-blue-400" />
                    {useStreamProxy ? 'Isključi Stream Proxy' : 'Uključi Stream Proxy'}
                  </button>
                  {activeStreamUrl && (
                    <>
                      <a
                        href={`vlc://${activeStreamUrl}`}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-orange-600/25 hover:bg-orange-600/35 border border-orange-500/60 text-orange-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Otvori u VLC
                      </a>
                      <button
                        type="button"
                        onClick={downloadVlcM3u}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5 text-orange-400" />
                        .m3u za VLC
                      </button>
                    </>
                  )}
                  {onOpenFlutterTab && (
                    <button
                      type="button"
                      onClick={onOpenFlutterTab}
                      className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                      Izvezi u Flutter media_kit
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Measured contrast scrim overlay */}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-4 flex flex-col gap-3 transition-opacity duration-150">
            {seriesEpisodes.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {seriesEpisodes.slice(0, 30).map((ep) => {
                  const activeEp = selectedEpisodeId === ep.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => {
                        setSelectedEpisodeId(ep.id);
                        setEffectiveUrlOverride(ep.url);
                        setTranscodeFailed(false);
                        setAutoTranscodeActive(false);
                        setTranscodeOffsetSec(0);
                        setCurrentTime(0);
                        setDuration(0);
                        setRetryNonce((n) => n + 1);
                      }}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                        activeEp
                          ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                          : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      S{String(ep.season).padStart(2, '0')}E{String(ep.episodeNum).padStart(2, '0')}
                    </button>
                  );
                })}
              </div>
            )}

            {(contentType === 'vod' || contentType === 'series') && (
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono text-slate-300 tabular-nums shrink-0">
                  {formatMediaClock(transcodeActive ? transcodeOffsetSec + currentTime : currentTime)}
                </span>
                {duration > 0 ? (
                  <input
                    type="range"
                    min={0}
                    max={duration}
                    step={1}
                    value={Math.min(currentTime, duration)}
                    onChange={(e) => handleSeekBarChange(Number(e.target.value))}
                    aria-label="Pozicija reprodukcije"
                    className="w-full h-1.5 accent-blue-500 bg-slate-700/80 rounded-lg cursor-pointer"
                  />
                ) : (
                  <div className="w-full h-1 bg-slate-800/90 rounded-full overflow-hidden">
                    <div
                      className={`h-full bg-blue-500/70 transition-all ${
                        isPlaying ? 'w-1/3' : 'w-0'
                      }`}
                    />
                  </div>
                )}
                <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                  {duration > 0 ? formatMediaClock(duration) : 'VOD'}
                </span>
              </div>
            )}

            <div className="flex items-end justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-300 tabular-nums">
                  {contentType === 'series' ? (
                    <span className="font-medium text-amber-400">SERIJE</span>
                  ) : contentType === 'vod' ? (
                    <span className="font-medium text-sky-400">VOD</span>
                  ) : (
                    <span className="font-medium text-emerald-400">UŽIVO</span>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{channel.group}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono uppercase">{resolvedFormat || channel.format}</span>
                  {transcodeActive && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-300 font-medium">
                        FFmpeg Svi kodeci (H.264/AAC)
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{engineLabel}</span>
                </div>
                <h2 className="text-base font-semibold text-white truncate mt-0.5">
                  {channel.name}
                </h2>
                {currentProgram && (
                  <p className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                    {formatTime(currentProgram.startMs)}–{formatTime(currentProgram.stopMs)} ·{' '}
                    {currentProgram.title}
                    {nextProgram ? ` · Slijedi: ${nextProgram.title}` : ''}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {playerEngine === 'vlc' && activeStreamUrl && (
                  <>
                    <a
                      href={`vlc://${activeStreamUrl}`}
                      title="Otvori ovaj tok izravno u VLC Playeru (zahtijeva instalirani VLC)"
                      className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-orange-600/25 border-orange-500/60 text-orange-200 hover:bg-orange-600/35 transition-colors whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Otvori u VLC
                    </a>
                    <button
                      type="button"
                      onClick={downloadVlcM3u}
                      title="Preuzmi .m3u datoteku za otvaranje u VLC Playeru"
                      className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-slate-900/80 border-slate-700 text-slate-200 hover:text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5 text-orange-400" />
                      .m3u VLC
                    </button>
                    <button
                      type="button"
                      onClick={copyStreamUrl}
                      title="Kopiraj stream URL za VLC Mrežni tok"
                      className="hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-slate-900/80 border-slate-700 text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      {copiedUrl ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedUrl ? 'Kopirano' : 'Kopiraj URL'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const next = !transcodeActive;
                    setTranscodeFailed(false);
                    setUserAllCodecs(next);
                    setAutoTranscodeActive(next);
                    setRetryNonce((n) => n + 1);
                  }}
                  title="Transkodiraj HEVC/H.265, MPEG-2, AC-3, E-AC-3, MP2, DTS i .mkv putem FFmpeg-a"
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    transcodeActive
                      ? 'bg-emerald-600/25 border-emerald-500/60 text-emerald-200'
                      : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5" />
                  Svi kodeci
                </button>
                <button
                  type="button"
                  onClick={onToggleEngine}
                  title="Prebaci playback engine (ExoPlayer Media3 / libmpv FFmpeg / VLC libVLC)"
                  className={`hidden sm:inline-flex px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    playerEngine === 'vlc'
                      ? 'bg-orange-600/20 border-orange-500/50 text-orange-200'
                      : 'bg-slate-900/80 border-slate-700 text-slate-200 hover:text-white'
                  }`}
                >
                  {engineLabel}
                </button>
                <button
                  type="button"
                  onClick={onToggleProxy}
                  title="Prebaci kroz lokalni SSRF-zaštićeni Stream Proxy"
                  className={`hidden sm:inline-flex px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    useStreamProxy || autoProxyActive
                      ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                      : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  {useStreamProxy
                    ? 'Proxy aktivan'
                    : autoProxyActive
                      ? 'Auto-Proxy'
                      : 'Direktni tok'}
                </button>
                {(contentType === 'vod' || contentType === 'series') && (
                  <button
                    type="button"
                    onClick={() => handleSeekRelative(-10)}
                    aria-label="Premotaj nazad 10 sekundi"
                    title="Premotaj nazad (-10s)"
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>-10s</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pauza' : 'Reproduciraj'}
                  title={isPlaying ? 'Pauza' : 'Reproduciraj'}
                  className="p-2 rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                </button>
                {(contentType === 'vod' || contentType === 'series') && (
                  <>
                    <button
                      type="button"
                      onClick={handleStop}
                      aria-label="Zaustavi (Stop)"
                      title="Stop (zaustavi i vrati na početak)"
                      className="p-2 rounded-lg bg-slate-900/85 hover:bg-red-950/70 border border-slate-700 hover:border-red-500/50 text-white transition-colors"
                    >
                      <Square className="w-4 h-4 fill-current" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSeekRelative(10)}
                      aria-label="Premotaj naprijed 10 sekundi"
                      title="Premotaj naprijed (+10s)"
                      className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>+10s</span>
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Uključi zvuk' : 'Isključi zvuk'}
                  className="p-2 rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={handleFullscreen}
                  aria-label="Cijeli zaslon"
                  className="p-2 rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
