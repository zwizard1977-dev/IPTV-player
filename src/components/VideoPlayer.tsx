import { useEffect, useRef, useState } from 'react';
import * as dashjs from 'dashjs';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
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
  X,
} from 'lucide-react';
import type {
  Channel,
  DecoderMode,
  EpgProgram,
  StreamFormat,
} from '../types/iptv';
import { resolvePiconImageSrc } from '../utils/epgMatcher';
import { detectContentType } from '../utils/m3uParser';
import tvStandbyBackdrop from '../assets/images/tv_standby_backdrop_1795595635016.jpg';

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
  channelPicon?: string;
  fallbackPicon?: string;
  currentProgram: EpgProgram | null;
  epgTimeline?: EpgProgram[];
  epgSourceName?: string | null;
  epgDetailsOpen?: boolean;
  onCloseEpgDetails?: () => void;
  onFocusDownFromPlayer?: () => void;
  onFocusLeftFromPlayer?: () => void;
  preferredFormat: StreamFormat;
  decoderMode: DecoderMode;
  prefer4k: boolean;
  useStreamProxy: boolean;
  onToggleProxy: () => void;
  onPreviousChannel?: () => void;
  onNextChannel?: () => void;
  onLoadTestStreams: () => void;
  onOpenSourcesTab?: () => void;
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
  channelPicon,
  fallbackPicon,
  currentProgram,
  epgTimeline = [],
  epgSourceName = null,
  epgDetailsOpen = false,
  onCloseEpgDetails,
  onFocusDownFromPlayer,
  onFocusLeftFromPlayer,
  preferredFormat,
  decoderMode,
  prefer4k,
  useStreamProxy,
  onToggleProxy,
  onPreviousChannel,
  onNextChannel,
  onLoadTestStreams,
  onOpenSourcesTab,
  onSeriesInfoLoaded,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const epgOverlayRef = useRef<HTMLDivElement | null>(null);
  const epgDescRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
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
  const [hwCap, setHwCap] = useState<{ h264_4k: boolean; hevc_4k: boolean }>({
    h264_4k: true,
    hevc_4k: false,
  });
  const [retryNonce, setRetryNonce] = useState(0);
  const [effectiveUrlOverride, setEffectiveUrlOverride] = useState<string | null>(null);

  const [seriesEpisodes, setSeriesEpisodes] = useState<SeriesEpisode[]>([]);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [transcodeOffsetSec, setTranscodeOffsetSec] = useState(0);
  const [holdSeekPreview, setHoldSeekPreview] = useState<{
    direction: -1 | 1;
    totalDelta: number;
  } | null>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [osdVisible, setOsdVisible] = useState(false);
  const [piconStage, setPiconStage] = useState<'primary' | 'proxy' | 'epg' | 'none'>('primary');
  const [epgTick, setEpgTick] = useState(() => Date.now());
  const [epgDetailIndex, setEpgDetailIndex] = useState(0);

  const osdTimerRef = useRef<number | null>(null);
  const holdTimeoutRef = useRef<number | null>(null);
  const holdIntervalRef = useRef<number | null>(null);
  const holdPreviewClearRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const holdStateRef = useRef<{
    direction: -1 | 1;
    startedAt: number;
    totalDelta: number;
    isHold: boolean;
    initialBasePos: number;
    directSeek: boolean;
  } | null>(null);

  const clearHoldTimers = () => {
    if (holdTimeoutRef.current !== null) {
      window.clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    if (holdIntervalRef.current !== null) {
      window.clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
  };

  // Probe device Hardware (HW / HW+) MediaCapabilities for 4K H.264 & HEVC
  useEffect(() => {
    const mc = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : undefined;
    if (!mc || typeof mc.decodingInfo !== 'function') return;
    let cancelled = false;

    const probeCodec = async (contentType: string) => {
      try {
        const res = await mc.decodingInfo({
          type: 'media-source',
          video: {
            contentType,
            width: 3840,
            height: 2160,
            bitrate: 25_000_000,
            framerate: 60,
          },
        });
        return Boolean(res.supported && (res.powerEfficient || res.smooth));
      } catch {
        return false;
      }
    };

    Promise.all([
      probeCodec('video/mp4; codecs="avc1.640033"'),
      probeCodec('video/mp4; codecs="hvc1.1.6.L153.B0"'),
    ])
      .then(([h264_4k, hevc_4k]) => {
        if (!cancelled) {
          setHwCap({ h264_4k, hevc_4k });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const triggerOsd = (durationMs = 5500) => {
    setOsdVisible(true);
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
    }
    osdTimerRef.current = window.setTimeout(() => {
      setOsdVisible(false);
      osdTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    clearHoldTimers();
    holdStateRef.current = null;
    setHoldSeekPreview(null);
    setFormatOverride(null);
    setAutoProxyActive(false);
    setAutoTranscodeActive(false);
    setTranscodeFailed(false);
    setResolvedFormat(null);
    setRetryNonce(0);
    setEffectiveUrlOverride(null);
    setSeriesEpisodes([]);
    setSelectedEpisodeId(null);
    setCurrentTime(0);
    setDuration(0);
    setTranscodeOffsetSec(0);
    onSeriesInfoLoaded?.(null);
    if (channel) {
      triggerOsd(5500);
    } else {
      setOsdVisible(false);
    }
  }, [channel?.id, channel?.url, onSeriesInfoLoaded]);

  useEffect(() => {
    setPiconStage('primary');
  }, [channel?.id, channelPicon, fallbackPicon]);

  useEffect(() => {
    const timer = window.setInterval(() => setEpgTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!epgDetailsOpen) return;
    setEpgDetailIndex(0);
    window.requestAnimationFrame(() => {
      epgOverlayRef.current?.focus();
    });
  }, [epgDetailsOpen, channel?.id]);

  useEffect(() => {
    if (epgDetailIndex > 0 && epgDetailIndex >= epgTimeline.length) {
      setEpgDetailIndex(Math.max(0, epgTimeline.length - 1));
    }
  }, [epgDetailIndex, epgTimeline.length]);

  useEffect(() => {
    const onFsChange = () => {
      const fsEl = document.fullscreenElement;
      setIsNativeFullscreen(Boolean(fsEl && fsEl === containerRef.current));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    return () => {
      clearHoldTimers();
      if (holdPreviewClearRef.current !== null) {
        window.clearTimeout(holdPreviewClearRef.current);
      }
      if (osdTimerRef.current !== null) {
        window.clearTimeout(osdTimerRef.current);
      }
    };
  }, []);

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
        setErrorMsg('Format ili stream nije dostupan u ovom pregledniku.');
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

    const destroyDash = () => {
      const player = dashRef.current;
      if (!player) return;
      dashRef.current = null;
      try {
        player.reset();
      } catch {
        // ignore teardown errors
      }
    };

    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      destroyDash();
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
    const isRtspUrl = /^rtsps?:\/\//i.test(activeStreamUrl.trim());
    const shouldUseProxy =
      !isRtspUrl && (useStreamProxy || autoProxyActive || (isHttpsPage && isHttpStream));
    const shouldTranscode =
      ((userAllCodecs || autoTranscodeActive || decoderMode === 'sw' || isRtspUrl) &&
        !transcodeFailed);

    const startPlayback = async () => {
      setIsBuffering(true);

      let effectiveFormat: Channel['format'] =
        formatOverride && formatOverride !== 'auto'
          ? formatOverride
          : preferredFormat !== 'auto'
            ? preferredFormat
            : channel.format;

      if (isRtspUrl) {
        effectiveFormat = 'rtsp';
      }

      if (shouldTranscode) {
        const allowHevcCopy = decoderMode === 'hw_plus' && hwCap.hevc_4k;
        setResolvedFormat(effectiveFormat === 'unknown' ? 'mp4' : effectiveFormat);
        const transcodeUrl = `/api/iptv/transcode-stream?url=${encodeURIComponent(activeStreamUrl)}${
          transcodeOffsetSec > 0 ? `&ss=${transcodeOffsetSec}` : ''
        }${allowHevcCopy ? '&allowHevcCopy=1' : ''}`;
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
            isRtspUrl
              ? 'RTSP tok nije dostupan u pregledniku ili je poslužitelj nedostupan.'
              : 'Stream se trenutačno ne može reproducirati u pregledniku.',
          );
          setErrorDetail(
            'Dekoder nije mogao obraditi ovaj izvor (tok je nedostupan, kriptiran ili blokiran).',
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
            setErrorMsg('Stream trenutačno nije dostupan na izvornom poslužitelju.');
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
        if (lower.startsWith('rtsp://') || lower.startsWith('rtsps://')) effectiveFormat = 'rtsp';
        else if (lower.includes('.mpd')) effectiveFormat = 'dash';
        else if (lower.includes('.m3u8')) effectiveFormat = 'm3u8';
        else if (lower.includes('.mp4')) effectiveFormat = 'mp4';
        else if (lower.includes('.mkv')) effectiveFormat = 'mkv';
        else if (isMpegTsVerified) effectiveFormat = 'ts';
        else {
          setAutoTranscodeActive(true);
          return;
        }
      }

      setResolvedFormat(effectiveFormat);

      if (effectiveFormat === 'rtsp' && !transcodeFailed) {
        setAutoTranscodeActive(true);
        return;
      }

      // Native browser <video> cannot decode Matroska (.mkv) directly -> route through FFmpeg
      if (effectiveFormat === 'mkv' && !transcodeFailed) {
        setAutoTranscodeActive(true);
        return;
      }

      // If marked .ts but server probe did NOT confirm 0x47 MPEG-TS / FLV sync bytes, route through FFmpeg unless user forced .ts override
      if (effectiveFormat === 'ts' && !isMpegTsVerified && formatOverride !== 'ts' && !transcodeFailed) {
        setAutoTranscodeActive(true);
        return;
      }

      const playbackUrl = shouldUseProxy
        ? `/api/iptv/stream-proxy?url=${encodeURIComponent(activeStreamUrl)}`
        : activeStreamUrl;

      const failWithDetails = (detail: string, allowTranscodeFallback = true) => {
        if (cancelled) return;
        destroyDash();
        destroyMpegts();
        if (allowTranscodeFallback && !transcodeFailed && !autoTranscodeActive) {
          setAutoTranscodeActive(true);
          return;
        }
        if (!shouldUseProxy && !autoProxyActive && !isRtspUrl) {
          setAutoProxyActive(true);
          return;
        }
        setIsBuffering(false);
        setErrorMsg('Format ili stream trenutačno nije dostupan u pregledniku.');
        setErrorDetail(detail);
      };

      if (effectiveFormat === 'dash') {
        try {
          const dashPlayer = dashjs.MediaPlayer().create();
          dashRef.current = dashPlayer;
          dashPlayer.updateSettings({
            streaming: {
              buffer: {
                fastSwitchEnabled: true,
                bufferTimeAtTopQuality: prefer4k ? 20 : 12,
                bufferTimeAtTopQualityLongForm: prefer4k ? 40 : 25,
              },
              abr: {
                autoSwitchBitrate: { video: true, audio: true },
                limitBitrateByPortal: !prefer4k,
              },
            },
          });
          dashPlayer.on(dashjs.MediaPlayer.events.ERROR, (ev: unknown) => {
            const msg =
              typeof ev === 'object' && ev !== null && 'error' in ev
                ? String((ev as { error?: { message?: string } }).error?.message || 'DASH pogreška')
                : 'MPEG-DASH manifest ili segment nije dostupan.';
            destroyDash();
            failWithDetails(msg, true);
          });
          dashPlayer.on(dashjs.MediaPlayer.events.CAN_PLAY, () => {
            if (cancelled) return;
            setIsBuffering(false);
            video
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => setIsPlaying(false));
          });
          dashPlayer.initialize(video, playbackUrl, true);
        } catch {
          failWithDetails('Preglednik nije mogao pokrenuti MPEG-DASH (.mpd) MSE player.', true);
        }
        return;
      }

      if (effectiveFormat === 'm3u8') {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: false,
            lowLatencyMode: decoderMode !== 'hw_plus',
            capLevelToPlayerSize: !prefer4k,
            maxBufferLength: prefer4k ? 35 : 24,
            maxMaxBufferLength: prefer4k ? 60 : 45,
            maxBufferSize: prefer4k ? 120 * 1000 * 1000 : 60 * 1000 * 1000,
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
                if (probe.format === 'dash' && formatOverride !== 'dash') {
                  setFormatOverride('dash');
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
              stashInitialSize: decoderMode === 'hw_plus' || prefer4k ? 512 : 192,
              liveBufferLatencyChasing: false,
              autoCleanupSourceBuffer: true,
              autoCleanupMaxBackwardDuration: 20,
              autoCleanupMinBackwardDuration: 10,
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
    decoderMode,
    effectiveUrlOverride,
    formatOverride,
    hwCap.hevc_4k,
    loadingEpisodes,
    prefer4k,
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

  const formatSeekDelta = (delta: number): string => {
    const sign = delta < 0 ? '-' : '+';
    const abs = Math.abs(Math.round(delta));
    if (abs >= 60) {
      const mins = Math.floor(abs / 60);
      const secs = abs % 60;
      return secs > 0 ? `${sign}${mins} min ${secs} s` : `${sign}${mins} min`;
    }
    return `${sign}${abs} s`;
  };

  const applyDirectPosition = (targetSec: number) => {
    const video = videoRef.current;
    if (!video) return;
    const maxPos =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : video.seekable && video.seekable.length > 0
          ? video.seekable.end(video.seekable.length - 1)
          : Infinity;
    const clamped = Math.max(0, Math.min(maxPos, targetSec));
    try {
      video.currentTime = clamped;
      setCurrentTime(clamped);
    } catch {
      // ignore unbuffered direct seek error
    }
  };

  const startHoldSeek = (direction: -1 | 1, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const video = videoRef.current;
    if (!video || !channel) return;

    clearHoldTimers();
    if (holdPreviewClearRef.current !== null) {
      window.clearTimeout(holdPreviewClearRef.current);
      holdPreviewClearRef.current = null;
    }
    suppressNextClickRef.current = false;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // pointer capture optional
    }

    const directSeek =
      !transcodeActive &&
      ((Number.isFinite(video.duration) && video.duration > 0) ||
        Boolean(video.seekable && video.seekable.length > 0));
    const initialBasePos = directSeek
      ? Number.isFinite(video.currentTime)
        ? video.currentTime
        : 0
      : transcodeOffsetSec + (Number.isFinite(video.currentTime) ? video.currentTime : 0);

    holdStateRef.current = {
      direction,
      startedAt: Date.now(),
      totalDelta: 0,
      isHold: false,
      initialBasePos,
      directSeek,
    };

    const advanceStep = () => {
      const st = holdStateRef.current;
      if (!st) return;
      const elapsed = Date.now() - st.startedAt;
      const step = elapsed < 1200 ? 15 : elapsed < 2500 ? 30 : 60;
      st.totalDelta += st.direction * step;
      setHoldSeekPreview({ direction: st.direction, totalDelta: st.totalDelta });
      if (st.directSeek) {
        applyDirectPosition(st.initialBasePos + st.totalDelta);
      }
    };

    holdTimeoutRef.current = window.setTimeout(() => {
      const st = holdStateRef.current;
      if (!st) return;
      st.isHold = true;
      advanceStep();
      holdIntervalRef.current = window.setInterval(advanceStep, 220);
    }, 300);
  };

  const stopHoldSeek = (commit: boolean) => {
    clearHoldTimers();
    const st = holdStateRef.current;
    if (!st) return;
    holdStateRef.current = null;
    suppressNextClickRef.current = true;

    if (st.isHold) {
      if (commit && !st.directSeek && transcodeActive) {
        const nextOffset = Math.max(0, Math.floor(st.initialBasePos + st.totalDelta));
        setTranscodeOffsetSec(nextOffset);
        setCurrentTime(0);
      }
      holdPreviewClearRef.current = window.setTimeout(() => {
        setHoldSeekPreview(null);
      }, 450);
    } else if (commit) {
      handleSeekRelative(st.direction * 10);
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

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  const enterFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof el.requestFullscreen === 'function') {
      el.requestFullscreen().catch(() => {
        setIsPseudoFullscreen(true);
      });
    } else {
      setIsPseudoFullscreen(true);
    }
    triggerOsd(5000);
  };

  const exitFullscreen = () => {
    setIsPseudoFullscreen(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    triggerOsd(4000);
  };

  const handleFullscreen = () => {
    if (isFullscreen) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  };

  const contentType = channel
    ? channel.contentType || detectContentType(channel.group, channel.url, channel.name)
    : 'live';
  const transcodeActive = (userAllCodecs || autoTranscodeActive || decoderMode === 'sw') && !transcodeFailed;
  const activeStreamUrl = effectiveUrlOverride || channel?.url || '';

  // Fire TV & Android TV Remote Media Key bindings
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (epgDetailsOpen) {
        if (e.key === 'Escape' || e.key === 'Backspace') {
          e.preventDefault();
          onCloseEpgDetails?.();
        }
        return;
      }
      if (isFullscreen && (e.key === 'ArrowUp' || e.key === 'ChannelUp' || e.key === 'PageUp')) {
        if (onPreviousChannel) {
          e.preventDefault();
          onPreviousChannel();
          triggerOsd(5500);
        }
        return;
      }
      if (isFullscreen && (e.key === 'ArrowDown' || e.key === 'ChannelDown' || e.key === 'PageDown')) {
        if (onNextChannel) {
          e.preventDefault();
          onNextChannel();
          triggerOsd(5500);
        }
        return;
      }
      if (isPseudoFullscreen && (e.key === 'Escape' || e.key === 'Backspace')) {
        e.preventDefault();
        exitFullscreen();
        return;
      }
      if (e.key === 'MediaPlayPause' || e.key === 'MediaPlay' || e.key === 'MediaPause') {
        e.preventDefault();
        togglePlay();
        triggerOsd();
      } else if (e.key === 'MediaStop') {
        e.preventDefault();
        handleStop();
      } else if (e.key === 'ChannelUp' || e.key === 'PageUp') {
        if (onPreviousChannel) {
          e.preventDefault();
          onPreviousChannel();
          triggerOsd(5500);
        }
      } else if (e.key === 'ChannelDown' || e.key === 'PageDown') {
        if (onNextChannel) {
          e.preventDefault();
          onNextChannel();
          triggerOsd(5500);
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        handleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
        triggerOsd();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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

  const resolvedPrimaryPicon = channelPicon
    ? resolvePiconImageSrc(channelPicon, false)
    : undefined;
  const resolvedProxyPicon =
    channelPicon && /^https?:\/\//i.test(channelPicon)
      ? resolvePiconImageSrc(channelPicon, true)
      : undefined;
  const resolvedFallbackPicon =
    fallbackPicon && fallbackPicon !== channelPicon
      ? resolvePiconImageSrc(fallbackPicon, false)
      : undefined;

  let activePiconSrc: string | undefined;
  if (piconStage === 'primary') {
    activePiconSrc = resolvedPrimaryPicon || resolvedFallbackPicon;
  } else if (piconStage === 'proxy') {
    activePiconSrc = resolvedProxyPicon || resolvedFallbackPicon;
  } else if (piconStage === 'epg') {
    activePiconSrc = resolvedFallbackPicon;
  }

  const handlePiconError = () => {
    if (piconStage === 'primary') {
      if (resolvedProxyPicon && resolvedProxyPicon !== resolvedPrimaryPicon) {
        setPiconStage('proxy');
        return;
      }
      if (resolvedFallbackPicon) {
        setPiconStage('epg');
        return;
      }
      setPiconStage('none');
      return;
    }
    if (piconStage === 'proxy') {
      if (resolvedFallbackPicon) {
        setPiconStage('epg');
        return;
      }
      setPiconStage('none');
      return;
    }
    setPiconStage('none');
  };

  const epgProgressPct =
    currentProgram && currentProgram.stopMs > currentProgram.startMs
      ? Math.max(
          0,
          Math.min(
            100,
            ((epgTick - currentProgram.startMs) /
              (currentProgram.stopMs - currentProgram.startMs)) *
              100,
          ),
        )
      : 0;

  const showControlsOverlay =
    osdVisible || !isPlaying || Boolean(holdSeekPreview) || contentType !== 'live';

  return (
    <div
      id="wizard-video-player"
      ref={containerRef}
      tabIndex={channel ? 0 : -1}
      onPointerMove={() => {
        if (channel) triggerOsd(4500);
      }}
      onTouchStart={() => {
        if (channel) triggerOsd(5000);
      }}
      onFocus={() => {
        if (channel) triggerOsd(4500);
      }}
      onKeyDown={(e) => {
        if (!channel || epgDetailsOpen) return;
        const nativeKeyCode = (e.nativeEvent as KeyboardEvent).keyCode;
        const isOkKey =
          e.key === 'Enter' ||
          e.key === ' ' ||
          e.key === 'NumpadEnter' ||
          e.key === 'Select' ||
          nativeKeyCode === 23 ||
          nativeKeyCode === 13;
        const isContainerTarget = e.target === e.currentTarget || (e.target as HTMLElement)?.tagName === 'VIDEO';
        if (!isFullscreen && isContainerTarget && e.key === 'ArrowDown' && onFocusDownFromPlayer) {
          e.preventDefault();
          onFocusDownFromPlayer();
          return;
        }
        if (!isFullscreen && isContainerTarget && e.key === 'ArrowLeft' && onFocusLeftFromPlayer) {
          e.preventDefault();
          onFocusLeftFromPlayer();
          return;
        }
        if (!isFullscreen && isContainerTarget && isOkKey) {
          e.preventDefault();
          enterFullscreen();
          return;
        }
        if (isFullscreen && isContainerTarget && isOkKey) {
          e.preventDefault();
          togglePlay();
          triggerOsd(4500);
        }
      }}
      className={
        isPseudoFullscreen
          ? 'fixed inset-0 z-50 w-screen h-screen bg-black overflow-hidden group outline-none'
          : 'relative w-full aspect-video bg-[#080B12] border sv-border rounded-xl overflow-hidden group outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)]'
      }
    >
      {!channel ? (
        <div className="relative w-full h-full flex items-center justify-center">
          <img
            src={tvStandbyBackdrop}
            alt="Wizard IPTV pozadina"
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17]/65 to-transparent" />
          <div className="relative z-10 max-w-xl text-center px-4 sm:px-6 space-y-3 sm:space-y-4">
            <div className="mx-auto w-12 h-12 rounded-xl bg-slate-900/90 border border-slate-700 flex items-center justify-center text-blue-400">
              <Tv className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base sm:text-lg font-semibold text-slate-100">
                Wizard IPTV — Unesite vlastite izvore
              </h3>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                Povežite vlastitu M3U listu, Xtream Codes račun ili Stalker/Ministra portal putem aplikacije ili MAC web sučelja.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
              {onOpenSourcesTab && (
                <button
                  type="button"
                  onClick={onOpenSourcesTab}
                  className="px-4 py-2.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Dodaj vlastiti izvor
                </button>
              )}
              <button
                type="button"
                onClick={onLoadTestStreams}
                className="px-4 py-2.5 text-xs sm:text-sm font-medium bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Učitaj testne streamove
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
            onClick={() => triggerOsd(5000)}
            onDoubleClick={handleFullscreen}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              if (Number.isFinite(t)) setCurrentTime(t);
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              const d = v.duration;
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
                {loadingEpisodes ? 'Učitavanje epizoda...' : 'Učitavanje toka...'}
              </div>
            </div>
          )}

          {holdSeekPreview && !errorMsg && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
              <div className="px-4 py-2 rounded-lg bg-black/80 border border-slate-600/80 text-white text-sm font-semibold tabular-nums">
                {holdSeekPreview.direction < 0 ? '« ' : ''}
                {formatSeekDelta(holdSeekPreview.totalDelta)}
                {holdSeekPreview.direction > 0 ? ' »' : ''}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0B0F17]/92 p-4 sm:p-6">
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
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border bg-emerald-600/20 border-emerald-500/60 text-emerald-200 hover:bg-emerald-600/30 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Pokušaj ponovno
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
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      (formatOverride || resolvedFormat) === 'm3u8'
                        ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    HLS (.m3u8)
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
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      (formatOverride || resolvedFormat) === 'ts'
                        ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    MPEG-TS (.ts)
                  </button>
                  <button
                    type="button"
                    onClick={onToggleProxy}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Shield className="w-3.5 h-3.5 text-blue-400" />
                    {useStreamProxy ? 'Isključi Proxy' : 'Uključi Proxy'}
                  </button>
                  {activeStreamUrl && (
                    <>
                      <a
                        href={`vlc://${activeStreamUrl}`}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-orange-600/25 hover:bg-orange-600/35 border border-orange-500/60 text-orange-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Otvori u VLC
                      </a>
                      <button
                        type="button"
                        onClick={downloadVlcM3u}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5 text-orange-400" />
                        .m3u za VLC
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Clean OSD bar: channel picon + name + full-width current EPG with start/end times */}
          <div
            className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 sm:px-5 pt-10 pb-3 sm:pb-4 flex flex-col gap-2.5 transition-opacity duration-200 ${
              showControlsOverlay
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto'
            }`}
          >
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

            <div className="flex items-center gap-3 sm:gap-4 w-full min-w-0">
              {/* Channel Picon */}
              <div className="w-11 h-11 sm:w-14 sm:h-14 rounded-xl bg-black/70 border border-white/15 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                {activePiconSrc ? (
                  <img
                    src={activePiconSrc}
                    alt={channel.name}
                    referrerPolicy="no-referrer"
                    onError={handlePiconError}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <Tv className="w-5 h-5 sm:w-6 sm:h-6 text-slate-300" />
                )}
              </div>

              {/* Channel Name + Full-Width Current EPG with Start & End Times */}
              <div className="flex-1 min-w-0 space-y-1">
                <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                  {channel.name}
                </h2>

                {contentType === 'live' && currentProgram ? (
                  <div className="space-y-1 w-full">
                    <div className="flex items-center justify-between gap-3 text-xs sm:text-sm text-slate-200 min-w-0">
                      <span className="truncate font-medium">{currentProgram.title}</span>
                      <span className="font-mono text-xs text-slate-100 tabular-nums shrink-0">
                        {formatTime(currentProgram.startMs)} – {formatTime(currentProgram.stopMs)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full bg-[var(--sv-accent)] transition-all duration-500"
                        style={{ width: `${epgProgressPct}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-300 truncate">{channel.group}</p>
                )}
              </div>

              {/* Minimal Playback & Fullscreen Controls */}
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {(contentType === 'vod' || contentType === 'series') && (
                  <button
                    type="button"
                    onPointerDown={(e) => startHoldSeek(-1, e)}
                    onPointerUp={() => stopHoldSeek(true)}
                    onPointerCancel={() => stopHoldSeek(true)}
                    onClick={() => {
                      if (suppressNextClickRef.current) {
                        suppressNextClickRef.current = false;
                        return;
                      }
                      handleSeekRelative(-10);
                    }}
                    aria-label="Premotaj nazad 10s"
                    className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[40px] rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 select-none touch-none"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">-10s</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pauza' : 'Reproduciraj'}
                  className="p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                </button>
                {(contentType === 'vod' || contentType === 'series') && (
                  <>
                    <button
                      type="button"
                      onClick={handleStop}
                      aria-label="Zaustavi"
                      className="p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-slate-900/85 hover:bg-red-950/70 border border-slate-700 text-white transition-colors"
                    >
                      <Square className="w-4 h-4 fill-current" />
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => startHoldSeek(1, e)}
                      onPointerUp={() => stopHoldSeek(true)}
                      onPointerCancel={() => stopHoldSeek(true)}
                      onClick={() => {
                        if (suppressNextClickRef.current) {
                          suppressNextClickRef.current = false;
                          return;
                        }
                        handleSeekRelative(10);
                      }}
                      aria-label="Premotaj naprijed 10s"
                      className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[40px] rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 select-none touch-none"
                    >
                      <span className="hidden sm:inline">+10s</span>
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Uključi zvuk' : 'Isključi zvuk'}
                  className="p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={handleFullscreen}
                  aria-label={isFullscreen ? 'Izađi iz cijelog zaslona' : 'Cijeli zaslon'}
                  className="p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-white transition-colors"
                >
                  {isFullscreen ? (
                    <Minimize2 className="w-4 h-4" />
                  ) : (
                    <Maximize2 className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Full EPG Description & Upcoming Shows Overlay on Main Screen */}
          {epgDetailsOpen && channel && (() => {
            const safeIdx = Math.min(epgDetailIndex, Math.max(0, epgTimeline.length - 1));
            const selectedProg = epgTimeline[safeIdx] || currentProgram || null;
            const isLiveProg = Boolean(
              selectedProg &&
                epgTick >= selectedProg.startMs &&
                epgTick < selectedProg.stopMs,
            );
            const livePct =
              isLiveProg && selectedProg && selectedProg.stopMs > selectedProg.startMs
                ? Math.max(
                    0,
                    Math.min(
                      100,
                      ((epgTick - selectedProg.startMs) /
                        (selectedProg.stopMs - selectedProg.startMs)) *
                        100,
                    ),
                  )
                : 0;
            const durationMins =
              selectedProg && selectedProg.stopMs > selectedProg.startMs
                ? Math.max(1, Math.round((selectedProg.stopMs - selectedProg.startMs) / 60000))
                : 0;
            const nextPreview =
              safeIdx + 1 < epgTimeline.length ? epgTimeline[safeIdx + 1] : null;

            return (
              <div
                id="wizard-epg-overlay"
                ref={epgOverlayRef}
                tabIndex={0}
                role="dialog"
                aria-modal="true"
                aria-label={`EPG opis za kanal ${channel.name}`}
                onKeyDown={(e) => {
                  const nativeKeyCode = (e.nativeEvent as KeyboardEvent).keyCode;
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEpgDetailIndex((prev) =>
                      Math.min(Math.max(0, epgTimeline.length - 1), prev + 1),
                    );
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEpgDetailIndex((prev) => Math.max(0, prev - 1));
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.stopPropagation();
                    epgDescRef.current?.scrollBy({ top: 72, behavior: 'smooth' });
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    e.stopPropagation();
                    epgDescRef.current?.scrollBy({ top: -72, behavior: 'smooth' });
                  } else if (e.key === 'Escape' || e.key === 'Backspace') {
                    e.preventDefault();
                    e.stopPropagation();
                    onCloseEpgDetails?.();
                  } else if (
                    (e.key === 'Enter' ||
                      e.key === 'Select' ||
                      e.key === 'NumpadEnter' ||
                      nativeKeyCode === 23 ||
                      nativeKeyCode === 13) &&
                    e.target === e.currentTarget
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    onCloseEpgDetails?.();
                  }
                }}
                className={`${
                  isFullscreen ? 'absolute inset-0 z-30' : 'fixed inset-3 z-50 sm:absolute sm:inset-0 sm:z-30'
                } bg-[#070B12]/94 backdrop-blur-md border sm:border-0 border-slate-700/80 rounded-xl sm:rounded-none flex flex-col justify-between p-4 sm:p-6 outline-none`}
              >
                {/* Header: Channel Picon, Name & Close */}
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/10 shrink-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-black/70 border border-white/15 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                      {activePiconSrc ? (
                        <img
                          src={activePiconSrc}
                          alt={channel.name}
                          referrerPolicy="no-referrer"
                          onError={handlePiconError}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <Tv className="w-5 h-5 text-slate-300" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm sm:text-base font-semibold text-white truncate">
                          {channel.name}
                        </span>
                        {epgTimeline.length > 0 && (
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/10 text-slate-200 tabular-nums shrink-0">
                            {isLiveProg ? 'UŽIVO' : 'SLJEDEĆE'} · {safeIdx + 1}/{epgTimeline.length}
                          </span>
                        )}
                      </div>
                      {epgSourceName && (
                        <div className="text-[11px] text-slate-400 truncate">
                          EPG izvor: {epgSourceName}
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onCloseEpgDetails?.()}
                    aria-label="Zatvori opis EPG-a"
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 transition-colors shrink-0"
                  >
                    <X className="w-4 h-4" />
                    <span className="hidden sm:inline">Zatvori</span>
                  </button>
                </div>

                {/* Body: Selected Program Time, Title & Full Scrollable Description */}
                <div
                  ref={epgDescRef}
                  className="flex-1 min-h-0 overflow-y-auto py-3 sm:py-4 space-y-2.5 sm:space-y-3"
                >
                  {selectedProg ? (
                    <>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-slate-300 tabular-nums">
                        <span className="font-mono font-semibold text-[var(--sv-accent)]">
                          {formatTime(selectedProg.startMs)} – {formatTime(selectedProg.stopMs)}
                        </span>
                        {durationMins > 0 && (
                          <span className="text-slate-400">({durationMins} min)</span>
                        )}
                        {selectedProg.category && (
                          <span className="px-2 py-0.5 rounded bg-white/10 text-xs text-slate-200">
                            {selectedProg.category}
                          </span>
                        )}
                      </div>

                      {isLiveProg && (
                        <div className="w-full max-w-md h-1.5 rounded-full bg-white/15 overflow-hidden">
                          <div
                            className="h-full bg-[var(--sv-accent)] transition-all duration-500"
                            style={{ width: `${livePct}%` }}
                          />
                        </div>
                      )}

                      <h3 className="text-base sm:text-xl font-bold text-white leading-snug">
                        {selectedProg.title}
                      </h3>

                      <p className="text-xs sm:text-sm text-slate-200 leading-relaxed whitespace-pre-line">
                        {selectedProg.description?.trim() ||
                          'Detaljan opis za ovu emisiju nije dostupan u EPG izvoru.'}
                      </p>
                    </>
                  ) : (
                    <div className="py-6 space-y-1.5">
                      <h3 className="text-base font-semibold text-white">
                        Nema aktivnog EPG zapisa
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                        Za odabrani kanal trenutačno nema učitanih EPG podataka. Provjerite EPG izvore u postavkama.
                      </p>
                    </div>
                  )}
                </div>

                {/* Footer: Previous / Next Show Navigation (ArrowLeft / ArrowRight) */}
                <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-2 sm:gap-3 shrink-0">
                  <button
                    type="button"
                    disabled={safeIdx <= 0}
                    onClick={() => setEpgDetailIndex((prev) => Math.max(0, prev - 1))}
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[42px] rounded-lg bg-slate-900/90 hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none border border-slate-700 text-xs sm:text-sm font-medium text-white transition-colors shrink-0"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Prethodna</span>
                  </button>

                  <div className="min-w-0 flex-1 text-center px-1">
                    {nextPreview ? (
                      <div className="text-[11px] sm:text-xs text-slate-300 truncate">
                        <span className="text-slate-400">Sljedeća: </span>
                        <span className="font-mono text-[var(--sv-accent)]">
                          {formatTime(nextPreview.startMs)}
                        </span>{' '}
                        <span className="font-medium text-slate-100">{nextPreview.title}</span>
                      </div>
                    ) : (
                      <div className="text-[11px] sm:text-xs text-slate-400 truncate">
                        Tipke ◀ ▶ za emisije · OK / Back za izlaz
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={safeIdx >= epgTimeline.length - 1}
                    onClick={() =>
                      setEpgDetailIndex((prev) =>
                        Math.min(Math.max(0, epgTimeline.length - 1), prev + 1),
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[42px] rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-35 disabled:pointer-events-none text-xs sm:text-sm font-medium text-white transition-colors shrink-0"
                  >
                    <span>Sljedeća</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
