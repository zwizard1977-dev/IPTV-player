import { useEffect, useRef, useState } from 'react';
import * as dashjs from 'dashjs';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import shaka from 'shaka-player';
import {
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  List,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Shield,
  Sparkles,
  Square,
  Star,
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
  VideoUpscaleMode,
} from '../types/iptv';
import { resolvePiconImageSrc } from '../utils/epgMatcher';
import { createSafeMpegtsPlayer, destroySafeMpegtsPlayer } from '../utils/mpegtsSafe';
import { detectContentType } from '../utils/m3uParser';
import {
  getCachedStreamFormat,
  invalidateCachedStreamFormat,
  setCachedStreamFormat,
} from '../utils/streamFormatCache';
import {
  attachVideoUpscaler,
  UPSCALE_MODE_META,
  UPSCALE_MODE_ORDER,
  type VideoUpscalerHandle,
} from '../utils/videoUpscaler';
import tvStandbyBackdrop from '../assets/images/tv_standby_backdrop_1795595635016.jpg';

type PlayerEngineMode = 'auto' | 'ffmpeg' | 'shaka' | 'native';

const PLAYER_ENGINE_STORAGE_KEY = 'wizard_player_engine_v2';
const PLAYER_ENGINE_ORDER: PlayerEngineMode[] = ['auto', 'ffmpeg', 'shaka', 'native'];
const PLAYER_ENGINE_META: Record<
  PlayerEngineMode,
  { shortLabel: string; label: string }
> = {
  auto: {
    shortLabel: 'Auto',
    label: 'Auto (hls.js / mpegts / FFmpeg)',
  },
  ffmpeg: {
    shortLabel: 'FFmpeg',
    label: 'FFmpeg Svi Kodeci (HEVC, AC-3, DTS, MKV, TS)',
  },
  shaka: {
    shortLabel: 'Shaka',
    label: 'Google Shaka Player (HLS / DASH)',
  },
  native: {
    shortLabel: 'Izvorni',
    label: 'Izvorni Browser (<video>)',
  },
};

let shakaPolyfillsInstalled = false;

try {
  mpegts?.LoggingControl?.applyConfig?.({
    enableAll: false,
    enableDebug: false,
    enableVerbose: false,
    enableInfo: false,
    enableWarn: false,
    enableError: false,
  });
} catch {
  // ignore mpegts logging init issues in constrained browsers
}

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

export interface QuickDrawerChannelItem {
  channel: Channel;
  channelNumber: number;
  currentTitle?: string | null;
  progressPct?: number;
  isFavorite?: boolean;
}

interface WizardAndroidNativeBridge {
  getPlatform?: () => string;
  playNativeStream?: (
    url: string,
    title: string,
    channelNum: number,
    formatHint: string,
    epgNow: string,
    epgNext: string,
    isLive: boolean,
  ) => void;
  updateNativeStreamMeta?: (
    title: string,
    channelNum: number,
    epgNow: string,
    epgNext: string,
  ) => void;
  stopNativeStream?: () => void;
  retryNativeStream?: () => void;
  setNativePlayerBounds?: (
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    visible: boolean,
  ) => void;
  setNativeFullscreen?: (fullscreen: boolean) => void;
  toggleNativePlayPause?: () => void;
  setNativeMuted?: (muted: boolean) => void;
  seekNativeToMs?: (positionMs: number) => void;
  seekNativeRelativeMs?: (deltaMs: number) => void;
}

interface NativePlayerStatePayload {
  active?: boolean;
  url?: string;
  isPlaying?: boolean;
  isBuffering?: boolean;
  isFullscreen?: boolean;
  isMuted?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  currentTimeSec?: number;
  durationSec?: number;
  error?: string;
}

function getNativeBridge(): WizardAndroidNativeBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & { WizardAndroidTV?: WizardAndroidNativeBridge };
  return win.WizardAndroidTV ?? null;
}

interface VideoPlayerProps {
  channel: Channel | null;
  channelNumber?: number;
  channelPicon?: string;
  fallbackPicon?: string;
  currentProgram: EpgProgram | null;
  nextProgram?: EpgProgram | null;
  epgTimeline?: EpgProgram[];
  epgSourceName?: string | null;
  epgDetailsOpen?: boolean;
  quickChannels?: QuickDrawerChannelItem[];
  onSelectQuickChannel?: (channel: Channel) => void;
  onCloseEpgDetails?: () => void;
  onFocusDownFromPlayer?: () => void;
  onFocusLeftFromPlayer?: () => void;
  preferredFormat: StreamFormat;
  decoderMode: DecoderMode;
  prefer4k: boolean;
  videoUpscaleMode?: VideoUpscaleMode;
  onChangeUpscaleMode?: (mode: VideoUpscaleMode) => void;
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

function formatResolutionBadge(width: number, height: number): string | null {
  if (width <= 0 || height <= 0) return null;
  if (width >= 3800 || height >= 2100) return '4K UHD';
  if (width >= 1900 || height >= 1060) return 'FHD 1080p';
  if (width >= 1260 || height >= 700) return 'HD 720p';
  return 'SD';
}

export function VideoPlayer({
  channel,
  channelNumber,
  channelPicon,
  fallbackPicon,
  currentProgram,
  nextProgram = null,
  epgTimeline = [],
  epgSourceName = null,
  epgDetailsOpen = false,
  quickChannels = [],
  onSelectQuickChannel,
  onCloseEpgDetails,
  onFocusDownFromPlayer,
  onFocusLeftFromPlayer,
  preferredFormat,
  decoderMode,
  prefer4k,
  videoUpscaleMode,
  onChangeUpscaleMode,
  useStreamProxy,
  onToggleProxy,
  onPreviousChannel,
  onNextChannel,
  onLoadTestStreams,
  onOpenSourcesTab,
  onSeriesInfoLoaded,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const freezeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const upscalerRef = useRef<VideoUpscalerHandle | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nativeSurfaceRef = useRef<HTMLDivElement | null>(null);
  const epgOverlayRef = useRef<HTMLDivElement | null>(null);
  const epgDescRef = useRef<HTMLDivElement | null>(null);
  const quickDrawerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const hasNativeExoPlayer = Boolean(getNativeBridge()?.playNativeStream);

  const [playbackChannel, setPlaybackChannel] = useState<Channel | null>(channel);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasFreezeFrame, setHasFreezeFrame] = useState(false);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const stallRecoveryTimerRef = useRef<number | null>(null);
  const bufferingIndicatorTimerRef = useRef<number | null>(null);
  const [quickDrawerOpen, setQuickDrawerOpen] = useState(false);
  const [quickDrawerFocusIdx, setQuickDrawerFocusIdx] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [formatOverride, setFormatOverride] = useState<StreamFormat | null>(null);
  const [playerEngine, setPlayerEngine] = useState<PlayerEngineMode>(() => {
    try {
      const saved = window.localStorage.getItem(PLAYER_ENGINE_STORAGE_KEY);
      if (saved === 'auto' || saved === 'ffmpeg' || saved === 'shaka' || saved === 'native') {
        return saved;
      }
    } catch {
      // ignore storage access issues
    }
    return 'auto';
  });
  const [autoProxyActive, setAutoProxyActive] = useState(false);
  const [userAllCodecs, setUserAllCodecs] = useState(false);
  const [autoTranscodeActive, setAutoTranscodeActive] = useState(false);
  const [transcodeFailed, setTranscodeFailed] = useState(false);
  const transcodeFailedRef = useRef(false);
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
  const [nativeAndroidFullscreen, setNativeAndroidFullscreen] = useState(false);
  const [osdVisible, setOsdVisible] = useState(false);
  const [piconStage, setPiconStage] = useState<'primary' | 'proxy' | 'epg' | 'none'>('primary');
  const [epgTick, setEpgTick] = useState(() => Date.now());
  const [epgDetailIndex, setEpgDetailIndex] = useState(0);
  const [localUpscaleMode, setLocalUpscaleMode] = useState<VideoUpscaleMode>(
    videoUpscaleMode ?? 'cas',
  );
  const [upscalerDrawing, setUpscalerDrawing] = useState(false);
  const [upscaleProxyBypassed, setUpscaleProxyBypassed] = useState(false);
  const [upscaleToast, setUpscaleToast] = useState<string | null>(null);

  const activeUpscaleMode: VideoUpscaleMode = videoUpscaleMode ?? localUpscaleMode;

  const osdTimerRef = useRef<number | null>(null);
  const upscaleToastTimerRef = useRef<number | null>(null);
  const zapTimerRef = useRef<number | null>(null);
  const freezeTimeoutRef = useRef<number | null>(null);
  const lastZapSwitchAtRef = useRef<number>(0);
  const failedDirectTsUrlsRef = useRef<Set<string>>(new Set());
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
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

  const FULLSCREEN_OSD_MS = 12_000;
  const WINDOWED_OSD_MS = 5_500;

  const triggerOsd = (durationMs?: number) => {
    const ms =
      durationMs ?? (isNativeFullscreen || isPseudoFullscreen ? FULLSCREEN_OSD_MS : WINDOWED_OSD_MS);
    setOsdVisible(true);
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
    }
    osdTimerRef.current = window.setTimeout(() => {
      setOsdVisible(false);
      osdTimerRef.current = null;
    }, ms);
  };

  const captureFreezeFrame = () => {
    const freezeCanvas = freezeCanvasRef.current;
    const video = videoRef.current;
    const upCanvas = canvasRef.current;
    if (!freezeCanvas || !video) return false;
    const vw = video.videoWidth || upCanvas?.width || 0;
    const vh = video.videoHeight || upCanvas?.height || 0;
    if (vw <= 0 || vh <= 0) return false;
    try {
      const targetW = Math.min(1280, Math.max(320, freezeCanvas.clientWidth || vw));
      const targetH = Math.min(720, Math.max(180, freezeCanvas.clientHeight || vh));
      freezeCanvas.width = targetW;
      freezeCanvas.height = targetH;
      const ctx = freezeCanvas.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, targetW, targetH);
      const srcEl = upscalerDrawing && upCanvas && upCanvas.width > 0 ? upCanvas : video;
      const srcW = srcEl === upCanvas ? upCanvas!.width : video.videoWidth;
      const srcH = srcEl === upCanvas ? upCanvas!.height : video.videoHeight;
      if (srcW <= 0 || srcH <= 0) return false;
      const scale = Math.min(targetW / srcW, targetH / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (targetW - drawW) / 2;
      const dy = (targetH - drawH) / 2;
      ctx.drawImage(srcEl, dx, dy, drawW, drawH);
      setHasFreezeFrame(true);
      if (freezeTimeoutRef.current !== null) {
        window.clearTimeout(freezeTimeoutRef.current);
      }
      freezeTimeoutRef.current = window.setTimeout(() => {
        setHasFreezeFrame(false);
        freezeTimeoutRef.current = null;
      }, 2400);
      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    clearHoldTimers();
    holdStateRef.current = null;
    setHoldSeekPreview(null);
    setFormatOverride(null);
    setAutoProxyActive(false);
    setUpscaleProxyBypassed(false);
    setAutoTranscodeActive(false);
    setUserAllCodecs(false);
    transcodeFailedRef.current = false;
    setTranscodeFailed(false);
    setResolvedFormat(null);
    setVideoDims(null);
    setRetryNonce(0);
    setEffectiveUrlOverride(null);
    setSeriesEpisodes([]);
    setSelectedEpisodeId(null);
    setCurrentTime(0);
    setDuration(0);
    setTranscodeOffsetSec(0);
    onSeriesInfoLoaded?.(null);

    if (zapTimerRef.current !== null) {
      window.clearTimeout(zapTimerRef.current);
      zapTimerRef.current = null;
    }

    if (!channel) {
      setHasFreezeFrame(false);
      setPlaybackChannel(null);
      setOsdVisible(false);
      setQuickDrawerOpen(false);
      return;
    }

    captureFreezeFrame();
    triggerOsd(isNativeFullscreen || isPseudoFullscreen ? FULLSCREEN_OSD_MS : WINDOWED_OSD_MS);

    const now = Date.now();
    const isRapidZap = now - lastZapSwitchAtRef.current < 360;
    lastZapSwitchAtRef.current = now;

    if (isRapidZap) {
      zapTimerRef.current = window.setTimeout(() => {
        setPlaybackChannel(channel);
        zapTimerRef.current = null;
      }, 190);
    } else {
      setPlaybackChannel(channel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      const active = Boolean(fsEl && fsEl === containerRef.current);
      setIsNativeFullscreen(active);
      if (!active && !isPseudoFullscreen) {
        setQuickDrawerOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [isPseudoFullscreen]);

  useEffect(() => {
    if (!hasNativeExoPlayer) return;
    const onNativeState = (ev: Event) => {
      const detail = (ev as CustomEvent<NativePlayerStatePayload>).detail;
      if (!detail || typeof detail !== 'object') return;
      setIsPlaying(Boolean(detail.isPlaying));
      setIsBuffering(Boolean(detail.isBuffering));
      setNativeAndroidFullscreen(Boolean(detail.isFullscreen));
      if (typeof detail.isMuted === 'boolean') setIsMuted(detail.isMuted);
      if (
        typeof detail.videoWidth === 'number' &&
        typeof detail.videoHeight === 'number' &&
        detail.videoWidth > 0 &&
        detail.videoHeight > 0
      ) {
        setVideoDims({ width: detail.videoWidth, height: detail.videoHeight });
      }
      if (typeof detail.currentTimeSec === 'number' && Number.isFinite(detail.currentTimeSec)) {
        setCurrentTime(detail.currentTimeSec);
      }
      if (typeof detail.durationSec === 'number' && Number.isFinite(detail.durationSec)) {
        setDuration(detail.durationSec);
      }
      if (detail.error) {
        setErrorMsg('Stream trenutačno nije dostupan na uređaju.');
        setErrorDetail(detail.error);
      } else {
        setErrorMsg(null);
        setErrorDetail(null);
      }
    };
    window.addEventListener('wizard-native-player-state', onNativeState);
    return () => {
      window.removeEventListener('wizard-native-player-state', onNativeState);
      getNativeBridge()?.stopNativeStream?.();
    };
  }, [hasNativeExoPlayer]);

  useEffect(() => {
    if (!hasNativeExoPlayer || !channel) return;
    getNativeBridge()?.updateNativeStreamMeta?.(
      channel.name,
      channelNumber || 0,
      currentProgram?.title || '',
      nextProgram?.title || '',
    );
  }, [channel, channelNumber, currentProgram?.title, hasNativeExoPlayer, nextProgram?.title]);

  useEffect(() => {
    if (!hasNativeExoPlayer) return;
    const bridge = getNativeBridge();
    if (!bridge?.setNativePlayerBounds) return;

    const syncBounds = () => {
      const el = nativeSurfaceRef.current;
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      if (!el || !channel || epgDetailsOpen || quickDrawerOpen || modalOpen || loadingEpisodes) {
        bridge.setNativePlayerBounds?.(0, 0, 0, 0, false);
        return;
      }
      const rect = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      const l = Math.round(rect.left * dpr);
      const t = Math.round(rect.top * dpr);
      const inViewport = rect.bottom > 0 && rect.top < window.innerHeight && w > 24 && h > 24;
      bridge.setNativePlayerBounds?.(l, t, w, h, inViewport);
    };

    syncBounds();
    const raf = window.requestAnimationFrame(syncBounds);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nativeSurfaceRef.current) {
      ro = new ResizeObserver(syncBounds);
      ro.observe(nativeSurfaceRef.current);
    }
    const mut = new MutationObserver(syncBounds);
    mut.observe(document.body, { childList: true, subtree: false });

    window.addEventListener('resize', syncBounds);
    document.addEventListener('scroll', syncBounds, true);
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      mut.disconnect();
      window.removeEventListener('resize', syncBounds);
      document.removeEventListener('scroll', syncBounds, true);
    };
  }, [channel, epgDetailsOpen, hasNativeExoPlayer, loadingEpisodes, quickDrawerOpen, seriesEpisodes.length]);

  useEffect(() => {
    return () => {
      clearHoldTimers();
      if (holdPreviewClearRef.current !== null) {
        window.clearTimeout(holdPreviewClearRef.current);
      }
      if (osdTimerRef.current !== null) {
        window.clearTimeout(osdTimerRef.current);
      }
      if (upscaleToastTimerRef.current !== null) {
        window.clearTimeout(upscaleToastTimerRef.current);
      }
      if (zapTimerRef.current !== null) {
        window.clearTimeout(zapTimerRef.current);
      }
      if (freezeTimeoutRef.current !== null) {
        window.clearTimeout(freezeTimeoutRef.current);
      }
      if (stallRecoveryTimerRef.current !== null) {
        window.clearTimeout(stallRecoveryTimerRef.current);
      }
      if (bufferingIndicatorTimerRef.current !== null) {
        window.clearTimeout(bufferingIndicatorTimerRef.current);
      }
    };
  }, []);

  // Real-time WebGL GPU video upscaling & de-graining lifecycle
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const isPackagedAndroidTv =
      typeof window !== 'undefined' &&
      Boolean((window as Window & { WizardAndroidTV?: unknown }).WizardAndroidTV);

    if (!channel || !video || !canvas || activeUpscaleMode === 'off' || isPackagedAndroidTv) {
      upscalerRef.current?.destroy();
      upscalerRef.current = null;
      setUpscalerDrawing(false);
      return;
    }

    let handle: VideoUpscalerHandle | null = null;
    try {
      handle = attachVideoUpscaler(
        video,
        canvas,
        activeUpscaleMode,
        setUpscalerDrawing,
      );
      upscalerRef.current = handle;
    } catch {
      upscalerRef.current = null;
      setUpscalerDrawing(false);
    }

    return () => {
      try {
        handle?.destroy();
      } catch {
        // ignore cleanup errors
      }
      if (upscalerRef.current === handle) {
        upscalerRef.current = null;
      }
      setUpscalerDrawing(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel?.id, activeUpscaleMode]);

  useEffect(() => {
    upscalerRef.current?.updateMode(activeUpscaleMode);
  }, [activeUpscaleMode]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      upscalerRef.current?.forceRedraw();
    }, 80);
    return () => window.clearTimeout(t);
  }, [isNativeFullscreen, isPseudoFullscreen]);

  useEffect(() => {
    if ((isNativeFullscreen || isPseudoFullscreen) && channel) {
      triggerOsd(FULLSCREEN_OSD_MS);
    }
  }, [isNativeFullscreen, isPseudoFullscreen]);

  // Fetch Xtream series episodes when a series channel with seriesMeta is selected
  useEffect(() => {
    const meta = playbackChannel?.seriesMeta;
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
  }, [playbackChannel?.id, playbackChannel?.seriesMeta, onSeriesInfoLoaded]);

  const upscaleProxyWanted = activeUpscaleMode !== 'off';

  useEffect(() => {
    if (hasNativeExoPlayer) {
      const bridge = getNativeBridge();
      setErrorMsg(null);
      setErrorDetail(null);
      if (!playbackChannel) {
        setIsPlaying(false);
        setIsBuffering(false);
        bridge?.stopNativeStream?.();
        return;
      }
      const streamUrl = effectiveUrlOverride || playbackChannel.url;
      if (!streamUrl) {
        setIsPlaying(false);
        setIsBuffering(loadingEpisodes);
        bridge?.stopNativeStream?.();
        return;
      }
      const kind =
        playbackChannel.contentType ||
        detectContentType(playbackChannel.group, playbackChannel.url, playbackChannel.name);
      const hint =
        formatOverride && formatOverride !== 'auto'
          ? formatOverride
          : preferredFormat !== 'auto'
            ? preferredFormat
            : playbackChannel.format;
      setResolvedFormat(hint);
      setIsBuffering(true);
      bridge?.playNativeStream?.(
        streamUrl,
        playbackChannel.name,
        channelNumber || 0,
        hint,
        currentProgram?.title || '',
        nextProgram?.title || '',
        kind === 'live',
      );
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    const destroyMpegts = () => {
      const player = mpegtsRef.current;
      if (!player) return;
      mpegtsRef.current = null;
      destroySafeMpegtsPlayer(player);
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

    const destroyShaka = () => {
      const player = shakaRef.current;
      if (!player) return;
      shakaRef.current = null;
      player.destroy().catch(() => {});
    };

    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      destroyDash();
      destroyMpegts();
      destroyShaka();
      video.oncanplay = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };

    cleanup();
    setErrorMsg(null);
    setErrorDetail(null);

    if (!playbackChannel) {
      setIsPlaying(false);
      setIsBuffering(false);
      return;
    }

    const activeStreamUrl = effectiveUrlOverride || playbackChannel.url;
    if (!activeStreamUrl) {
      setIsPlaying(false);
      setIsBuffering(loadingEpisodes);
      return;
    }

    const isHttpsPage =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isHttpStream = activeStreamUrl.trim().toLowerCase().startsWith('http://');
    const isRtspUrl = /^rtsps?:\/\//i.test(activeStreamUrl.trim());
    const needsMixedContentProxy = isHttpsPage && isHttpStream;
    const isDirectVodFile =
      (playbackChannel.contentType === 'vod' || playbackChannel.contentType === 'series') &&
      /\.(mp4|m4v|mov|webm)(\?.*)?$/i.test(activeStreamUrl.trim());
    const shouldTranscode =
      (playerEngine === 'ffmpeg' ||
        userAllCodecs ||
        autoTranscodeActive ||
        (playerEngine === 'auto' && decoderMode === 'sw') ||
        isRtspUrl) &&
      !transcodeFailedRef.current;

    const startPlayback = async () => {
      setIsBuffering(true);

      let effectiveFormat: Channel['format'] =
        formatOverride && formatOverride !== 'auto'
          ? formatOverride
          : preferredFormat !== 'auto'
            ? preferredFormat
            : playbackChannel.format;

      if (isRtspUrl) {
        effectiveFormat = 'rtsp';
      }

      if (shouldTranscode) {
        const allowHevcCopy = decoderMode === 'hw_plus' && hwCap.hevc_4k;
        const isVodOrSeries =
          playbackChannel.contentType === 'vod' || playbackChannel.contentType === 'series';
        const useTsMseTranscode =
          !isVodOrSeries &&
          transcodeOffsetSec === 0 &&
          mpegts.getFeatureList().mseLivePlayback;

        setResolvedFormat(effectiveFormat === 'unknown' ? (useTsMseTranscode ? 'ts' : 'mp4') : effectiveFormat);

        const startFmp4Transcode = () => {
          if (cancelled) return;
          const fmp4Url = `/api/iptv/transcode-stream?url=${encodeURIComponent(activeStreamUrl)}${
            transcodeOffsetSec > 0 ? `&ss=${transcodeOffsetSec}` : ''
          }${allowHevcCopy ? '&allowHevcCopy=1' : ''}`;
          video.src = fmp4Url;
          video.oncanplay = () => {
            if (!cancelled) {
              setIsBuffering(false);
              setHasFreezeFrame(false);
            }
          };
          video.onerror = () => {
            if (cancelled) return;
            setIsBuffering(false);
            setHasFreezeFrame(false);
            transcodeFailedRef.current = true;
            setTranscodeFailed(true);
            setErrorMsg(
              isRtspUrl
                ? 'RTSP tok nije dostupan u pregledniku ili je poslužitelj nedostupan.'
                : 'FFmpeg nije mogao reproducirati ovaj stream u pregledniku.',
            );
            setErrorDetail(
              'Izvorni poslužitelj streama ne odgovara, odbija vezu (HTTP 403/429) ili je tok privremeno nedostupan. Pokušajte ponovno ili otvorite u VLC-u.',
            );
          };
          video
            .play()
            .then(() => {
              if (!cancelled) {
                setIsBuffering(false);
                setIsPlaying(true);
                setHasFreezeFrame(false);
              }
            })
            .catch(() => {
              if (!cancelled) setIsBuffering(false);
            });
        };

        if (useTsMseTranscode) {
          const tsTranscodeUrl = `/api/iptv/transcode-stream?url=${encodeURIComponent(activeStreamUrl)}&container=ts`;
          try {
            const player = createSafeMpegtsPlayer(
              {
                type: 'mpegts',
                isLive: true,
                url: tsTranscodeUrl,
              },
              {
                enableWorker: false,
                enableStashBuffer: true,
                stashInitialSize: prefer4k ? 512 : 256,
                liveBufferLatencyChasing: false,
                fixAudioTimestampGap: true,
                lazyLoad: false,
                autoCleanupSourceBuffer: true,
                autoCleanupMaxBackwardDuration: 25,
                autoCleanupMinBackwardDuration: 12,
              },
            );
            mpegtsRef.current = player;
            player.on(mpegts.Events.ERROR, (errorType, _errorDetailCode, errorInfo) => {
              if (cancelled) return;
              destroyMpegts();
              const info = errorInfo as { code?: number; msg?: string } | undefined;
              const isNetworkFail =
                String(errorType) === String(mpegts.ErrorTypes.NETWORK_ERROR) ||
                info?.code === 429 ||
                info?.code === 502;
              if (isNetworkFail) {
                setIsBuffering(false);
                setHasFreezeFrame(false);
                transcodeFailedRef.current = true;
                setTranscodeFailed(true);
                setErrorMsg(
                  info?.code === 429
                    ? 'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429).'
                    : 'FFmpeg nije mogao dohvatiti ili obraditi ovaj stream.',
                );
                setErrorDetail(
                  info?.code === 429
                    ? 'Pričekajte nekoliko sekundi pa pokušajte ponovno ili otvorite stream u VLC-u.'
                    : 'Izvorni poslužitelj je nedostupan, odbija vezu ili je tok kriptiran.',
                );
                return;
              }
              startFmp4Transcode();
            });
            player.attachMediaElement(video);
            player.load();
            video.oncanplay = () => {
              if (!cancelled) {
                setIsBuffering(false);
                setHasFreezeFrame(false);
              }
            };
            video
              .play()
              .then(() => {
                if (!cancelled) {
                  setIsBuffering(false);
                  setIsPlaying(true);
                  setHasFreezeFrame(false);
                }
              })
              .catch(() => {
                if (!cancelled) setIsBuffering(false);
              });
          } catch {
            destroyMpegts();
            startFmp4Transcode();
          }
          return;
        }

        startFmp4Transcode();
        return;
      }

      let isMpegTsVerified = false;
      const cachedFmt = getCachedStreamFormat(activeStreamUrl, playbackChannel.sourceId);
      const hasExplicitTsSignal =
        formatOverride === 'ts' ||
        /\.ts(\?.*)?$/i.test(activeStreamUrl) ||
        /[?&](?:type|output|format)=(?:ts|mpegts)(?:&|$)/i.test(activeStreamUrl);
      const canFastSkipProbe =
        (effectiveFormat === 'ts' &&
          (formatOverride === 'ts' ||
            ((cachedFmt?.format === 'ts' && cachedFmt.isMpegTsVerified) ||
              hasExplicitTsSignal)) &&
          !failedDirectTsUrlsRef.current.has(activeStreamUrl)) ||
        (effectiveFormat === 'unknown' && Boolean(cachedFmt)) ||
        playerEngine === 'native';

      if (canFastSkipProbe) {
        if (effectiveFormat === 'unknown' && cachedFmt) {
          effectiveFormat = cachedFmt.format;
          isMpegTsVerified = cachedFmt.isMpegTsVerified;
        } else if (effectiveFormat === 'ts') {
          isMpegTsVerified = true;
        }
      } else if (effectiveFormat === 'unknown' || effectiveFormat === 'ts') {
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
            // If Cloud Run IP hit HTTP 429 on an HTTPS stream, try direct browser playback instead of blocking
            if (probe.status === 429 && !isHttpStream) {
              effectiveFormat = probe.format && probe.format !== 'unknown' ? probe.format : 'm3u8';
            } else {
              setIsBuffering(false);
              setHasFreezeFrame(false);
              setErrorMsg(
                probe.status === 429
                  ? 'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429).'
                  : 'Stream trenutačno nije dostupan na izvornom poslužitelju.',
              );
              setErrorDetail(
                probe.error || `Izvorni poslužitelj vratio je HTTP status ${probe.status}.`,
              );
              return;
            }
          } else {
            isMpegTsVerified = Boolean(probe.isMpegTsVerified);
            if (probe.format && probe.format !== 'unknown') {
              effectiveFormat = probe.format;
              setCachedStreamFormat(
                activeStreamUrl,
                effectiveFormat,
                isMpegTsVerified,
                playbackChannel.sourceId,
              );
            }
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
        else if (playerEngine === 'shaka') effectiveFormat = 'm3u8';
        else if (playerEngine !== 'native') {
          setAutoTranscodeActive(true);
          return;
        }
      }

      setResolvedFormat(effectiveFormat);

      if (effectiveFormat === 'rtsp' && !transcodeFailedRef.current) {
        setAutoTranscodeActive(true);
        return;
      }

      // Native browser <video> cannot decode Matroska (.mkv) directly -> route through FFmpeg
      if (effectiveFormat === 'mkv' && playerEngine === 'auto' && !transcodeFailedRef.current) {
        setAutoTranscodeActive(true);
        return;
      }

      // If marked .ts but server probe did NOT confirm 0x47 MPEG-TS / FLV sync bytes, route through FFmpeg unless user forced .ts override
      if (
        playerEngine === 'auto' &&
        effectiveFormat === 'ts' &&
        !isMpegTsVerified &&
        formatOverride !== 'ts' &&
        !transcodeFailedRef.current
      ) {
        setAutoTranscodeActive(true);
        return;
      }

      // Compute proxy requirement AFTER format resolution so HTTPS .m3u8/.ts/.dash go direct from browser IP
      const isMseStream =
        effectiveFormat === 'm3u8' ||
        effectiveFormat === 'ts' ||
        effectiveFormat === 'dash' ||
        /\.(m3u8|ts|mpd)(\?.*)?$/i.test(activeStreamUrl.trim());
      const needsUpscaleProxy =
        upscaleProxyWanted &&
        !upscaleProxyBypassed &&
        !isDirectVodFile &&
        !isMseStream &&
        /^https?:\/\//i.test(activeStreamUrl.trim());
      const shouldUseProxy =
        !isRtspUrl &&
        (useStreamProxy || autoProxyActive || needsMixedContentProxy || needsUpscaleProxy);

      const playbackUrl = shouldUseProxy
        ? `/api/iptv/stream-proxy?url=${encodeURIComponent(activeStreamUrl)}`
        : activeStreamUrl;

      const failWithDetails = (
        detail: string,
        allowTranscodeFallback = true,
        allowProxyFallback = true,
      ) => {
        if (cancelled) return;
        destroyDash();
        destroyMpegts();
        destroyShaka();
        if (needsUpscaleProxy && !useStreamProxy && !autoProxyActive && !needsMixedContentProxy) {
          setUpscaleProxyBypassed(true);
          return;
        }
        if (allowTranscodeFallback && !transcodeFailedRef.current && !autoTranscodeActive) {
          setAutoTranscodeActive(true);
          return;
        }
        if (allowProxyFallback && !shouldUseProxy && !autoProxyActive && !isRtspUrl) {
          setAutoProxyActive(true);
          return;
        }
        setIsBuffering(false);
        setHasFreezeFrame(false);
        setErrorMsg('Format ili stream trenutačno nije dostupan u pregledniku.');
        setErrorDetail(detail);
      };

      if (playerEngine === 'shaka') {
        if (shaka.Player.isBrowserSupported()) {
          try {
            if (!shakaPolyfillsInstalled) {
              shaka.polyfill.installAll();
              shakaPolyfillsInstalled = true;
            }
            const shakaPlayer = new shaka.Player();
            shakaRef.current = shakaPlayer;
            shakaPlayer.configure({
              streaming: {
                bufferingGoal: prefer4k ? 40 : 25,
                rebufferingGoal: 2,
                bufferBehind: 30,
                retryParameters: {
                  maxAttempts: 2,
                  baseDelay: 1000,
                  backoffFactor: 2,
                  fuzzFactor: 0.3,
                  timeout: 15000,
                },
              },
              manifest: {
                retryParameters: {
                  maxAttempts: 2,
                  baseDelay: 1000,
                  backoffFactor: 2,
                  fuzzFactor: 0.3,
                  timeout: 12000,
                },
              },
            });
            shakaPlayer.addEventListener('error', (event: unknown) => {
              if (cancelled) return;
              const detail = (
                event as { detail?: { code?: number; category?: number; data?: unknown[] } }
              )?.detail;
              const errData = Array.isArray(detail?.data) ? detail.data : [];
              const has429 = errData.some((item) => item === 429 || String(item).includes('429'));
              destroyShaka();
              if (has429) {
                failWithDetails(
                  'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429). Pričekajte nekoliko sekundi ili uključite FFmpeg / Proxy.',
                  false,
                  false,
                );
                return;
              }
              failWithDetails(
                `Shaka Player nije mogao reproducirati tok (kod ${detail?.code ?? 'nepoznat'}). Pokušajte FFmpeg dekoder za HEVC/AC-3/TS kanale.`,
                true,
                true,
              );
            });
            await shakaPlayer.attach(video);
            if (cancelled) {
              destroyShaka();
              return;
            }
            const mimeHint =
              effectiveFormat === 'dash'
                ? 'application/dash+xml'
                : effectiveFormat === 'm3u8'
                  ? 'application/x-mpegurl'
                  : undefined;
            await shakaPlayer.load(playbackUrl, undefined, mimeHint);
            if (cancelled) {
              destroyShaka();
              return;
            }
            setIsBuffering(false);
            setHasFreezeFrame(false);
            video
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => setIsPlaying(false));
          } catch (err) {
            destroyShaka();
            const msg = err instanceof Error ? err.message : String(err || '');
            if (msg.includes('429')) {
              failWithDetails(
                'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429).',
                false,
                false,
              );
            } else {
              failWithDetails(
                'Shaka Player nije podržao ovaj stream format ili kodek. Pokušajte FFmpeg dekoder.',
                true,
                true,
              );
            }
          }
          return;
        }
      }

      if (playerEngine === 'native') {
        video.src = playbackUrl;
        video.oncanplay = () => {
          if (!cancelled) {
            setIsBuffering(false);
            setHasFreezeFrame(false);
          }
        };
        video.onerror = () => {
          setHasFreezeFrame(false);
          failWithDetails(
            'Izvorni browser player nije mogao dekodirati ovaj tok. Prebacite na FFmpeg (Svi kodeci) ili Auto.',
            true,
            true,
          );
        };
        video
          .play()
          .then(() => {
            setIsPlaying(true);
            setHasFreezeFrame(false);
          })
          .catch(() => {
            if (!cancelled) setIsBuffering(false);
          });
        return;
      }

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
            lowLatencyMode: false,
            startFragPrefetch: true,
            capLevelToPlayerSize: !prefer4k,
            abrEwmaDefaultEstimate: prefer4k ? 12_000_000 : 5_000_000,
            maxBufferLength: prefer4k ? 45 : 30,
            maxMaxBufferLength: prefer4k ? 90 : 60,
            backBufferLength: 30,
            maxBufferSize: prefer4k ? 140 * 1000 * 1000 : 80 * 1000 * 1000,
            maxBufferHole: 0.6,
            highBufferWatchdogPeriod: 2,
            nudgeOffset: 0.25,
            nudgeMaxRetry: 10,
            liveSyncDurationCount: 3,
            liveMaxLatencyDurationCount: 10,
            fragLoadingMaxRetry: 4,
            fragLoadingRetryDelay: 800,
            levelLoadingMaxRetry: 2,
            levelLoadingRetryDelay: 1000,
            manifestLoadingMaxRetry: 1,
            manifestLoadingRetryDelay: 1200,
          });
          hlsRef.current = hls;
          hls.loadSource(playbackUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
            if (cancelled) return;
            setCachedStreamFormat(activeStreamUrl, 'm3u8', false, playbackChannel.sourceId);
            if (prefer4k && data.levels && data.levels.length > 1) {
              let bestIdx = 0;
              let bestPixels = 0;
              data.levels.forEach((lvl, idx) => {
                const px = (lvl.width || 0) * (lvl.height || 0);
                if (px >= bestPixels) {
                  bestPixels = px;
                  bestIdx = idx;
                }
              });
              if (bestPixels > 0) {
                hls.startLevel = bestIdx;
                hls.nextLevel = bestIdx;
              }
            }
            setIsBuffering(false);
            setHasFreezeFrame(false);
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

            if (code === 429) {
              // Stop immediately on rate-limit so we don't compound HTTP 429 with extra probes/retries
              failWithDetails(
                'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429). Pričekajte nekoliko sekundi pa pokušajte ponovno ili promijenite Proxy postavku.',
                false,
                false,
              );
              return;
            }

            if (
              (!code || code < 400) &&
              (detailsStr.includes('manifestParsingError') ||
                detailsStr.includes('manifestLoadError'))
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
                if (probe.status === 429) {
                  failWithDetails(
                    'Poslužitelj streama trenutačno ograničava broj zahtjeva (HTTP 429). Pričekajte nekoliko sekundi pa pokušajte ponovno.',
                    false,
                    false,
                  );
                  return;
                }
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
          const player = createSafeMpegtsPlayer(
            {
              type: 'mpegts',
              isLive: true,
              url: playbackUrl,
            },
            {
              enableWorker: false,
              enableStashBuffer: true,
              stashInitialSize: prefer4k ? 512 : 320,
              liveBufferLatencyChasing: false,
              fixAudioTimestampGap: true,
              lazyLoad: false,
              autoCleanupSourceBuffer: true,
              autoCleanupMaxBackwardDuration: 25,
              autoCleanupMinBackwardDuration: 12,
            },
          );
          mpegtsRef.current = player;
          player.on(mpegts.Events.ERROR, (errorType, errorDetailCode) => {
            if (cancelled) return;
            failedDirectTsUrlsRef.current.add(activeStreamUrl);
            invalidateCachedStreamFormat(activeStreamUrl, playbackChannel.sourceId);
            destroyMpegts();
            failWithDetails(
              `MPEG-TS MSE nije mogao dekodirati tok (${String(errorType)}: ${String(errorDetailCode)}). Mogući HEVC/H.265 video ili AC-3 zvuk.`,
              true,
            );
          });
          player.attachMediaElement(video);
          player.load();
          video.oncanplay = () => {
            if (!cancelled) {
              setCachedStreamFormat(activeStreamUrl, 'ts', true, playbackChannel.sourceId);
              setIsBuffering(false);
              setHasFreezeFrame(false);
            }
          };
          video
            .play()
            .then(() => {
              if (!cancelled) {
                setIsBuffering(false);
                setIsPlaying(true);
                setHasFreezeFrame(false);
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
        if (!cancelled) {
          setIsBuffering(false);
          setHasFreezeFrame(false);
        }
      };
      video.onerror = () => {
        setHasFreezeFrame(false);
        const detail =
          'Video element nije mogao dekodirati stream (mogući HEVC/AC-3/DTS kodek ili CORS).';
        failWithDetails(detail, true);
      };
      video
        .play()
        .then(() => {
          setIsPlaying(true);
          setHasFreezeFrame(false);
        })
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
    decoderMode,
    effectiveUrlOverride,
    formatOverride,
    hwCap.hevc_4k,
    loadingEpisodes,
    playbackChannel,
    playerEngine,
    prefer4k,
    preferredFormat,
    retryNonce,
    transcodeOffsetSec,
    upscaleProxyBypassed,
    upscaleProxyWanted,
    useStreamProxy,
    userAllCodecs,
  ]);

  // If audio plays without video picture (e.g., HEVC/MPEG2 video + AAC audio), auto-switch to FFmpeg H.264 transcode (Web only)
  useEffect(() => {
    if (hasNativeExoPlayer || !playbackChannel || autoTranscodeActive || transcodeFailedRef.current) return;
    if (playerEngine === 'ffmpeg' || userAllCodecs) return;
    const checkTimer = window.setInterval(() => {
      const v = videoRef.current;
      if (!v || v.paused) return;
      if (v.readyState >= 2 && v.currentTime > 1.8 && (v.videoWidth === 0 || v.videoHeight === 0)) {
        window.clearInterval(checkTimer);
        setAutoTranscodeActive(true);
      }
    }, 800);
    return () => window.clearInterval(checkTimer);
  }, [autoTranscodeActive, hasNativeExoPlayer, playbackChannel, playerEngine, userAllCodecs]);

  const togglePlay = () => {
    if (!channel) return;
    if (hasNativeExoPlayer) {
      getNativeBridge()?.toggleNativePlayPause?.();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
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
    if (!channel) return;
    if (hasNativeExoPlayer) {
      getNativeBridge()?.stopNativeStream?.();
      setIsPlaying(false);
      setCurrentTime(0);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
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
    if (!channel) return;
    if (hasNativeExoPlayer) {
      getNativeBridge()?.seekNativeRelativeMs?.(Math.round(deltaSeconds * 1000));
      return;
    }
    const video = videoRef.current;
    if (!video) return;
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
    if (hasNativeExoPlayer) {
      const clamped = Math.max(0, Math.min(duration || nextSeconds, nextSeconds));
      getNativeBridge()?.seekNativeToMs?.(Math.round(clamped * 1000));
      setCurrentTime(clamped);
      return;
    }
    const video = videoRef.current;
    if (!video || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.max(0, Math.min(duration, nextSeconds));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const toggleMute = () => {
    if (hasNativeExoPlayer) {
      const nextMuted = !isMuted;
      getNativeBridge()?.setNativeMuted?.(nextMuted);
      setIsMuted(nextMuted);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen || nativeAndroidFullscreen;

  const enterFullscreen = () => {
    if (hasNativeExoPlayer && channel) {
      getNativeBridge()?.setNativeFullscreen?.(true);
      setNativeAndroidFullscreen(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    if (typeof el.requestFullscreen === 'function') {
      el.requestFullscreen().catch(() => {
        setIsPseudoFullscreen(true);
      });
    } else {
      setIsPseudoFullscreen(true);
    }
    triggerOsd(FULLSCREEN_OSD_MS);
  };

  const exitFullscreen = () => {
    if (hasNativeExoPlayer) {
      getNativeBridge()?.setNativeFullscreen?.(false);
      setNativeAndroidFullscreen(false);
      return;
    }
    setIsPseudoFullscreen(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    triggerOsd(WINDOWED_OSD_MS);
  };

  const handleFullscreen = () => {
    if (isFullscreen) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  };

  const cycleUpscaleMode = () => {
    const idx = UPSCALE_MODE_ORDER.indexOf(activeUpscaleMode);
    const next = UPSCALE_MODE_ORDER[(idx + 1) % UPSCALE_MODE_ORDER.length];
    if (onChangeUpscaleMode) {
      onChangeUpscaleMode(next);
    } else {
      setLocalUpscaleMode(next);
    }
    setUpscaleProxyBypassed(false);
    setUpscaleToast(UPSCALE_MODE_META[next].label);
    if (upscaleToastTimerRef.current !== null) {
      window.clearTimeout(upscaleToastTimerRef.current);
    }
    upscaleToastTimerRef.current = window.setTimeout(() => {
      setUpscaleToast(null);
      upscaleToastTimerRef.current = null;
    }, 2600);
    triggerOsd(4500);
  };

  const cyclePlayerEngine = () => {
    const idx = PLAYER_ENGINE_ORDER.indexOf(playerEngine);
    const next = PLAYER_ENGINE_ORDER[(idx + 1) % PLAYER_ENGINE_ORDER.length];
    setPlayerEngine(next);
    try {
      window.localStorage.setItem(PLAYER_ENGINE_STORAGE_KEY, next);
    } catch {
      // ignore storage failures
    }
    transcodeFailedRef.current = false;
    setTranscodeFailed(false);
    setAutoTranscodeActive(false);
    setUserAllCodecs(false);
    setRetryNonce((n) => n + 1);
    setUpscaleToast(`Player: ${PLAYER_ENGINE_META[next].label}`);
    if (upscaleToastTimerRef.current !== null) {
      window.clearTimeout(upscaleToastTimerRef.current);
    }
    upscaleToastTimerRef.current = window.setTimeout(() => {
      setUpscaleToast(null);
      upscaleToastTimerRef.current = null;
    }, 2600);
    triggerOsd(4500);
  };

  const selectPlayerEngine = (next: PlayerEngineMode) => {
    setPlayerEngine(next);
    try {
      window.localStorage.setItem(PLAYER_ENGINE_STORAGE_KEY, next);
    } catch {
      // ignore storage failures
    }
    transcodeFailedRef.current = false;
    setTranscodeFailed(false);
    setAutoTranscodeActive(false);
    setUserAllCodecs(false);
    setRetryNonce((n) => n + 1);
  };

  const contentType = channel
    ? channel.contentType || detectContentType(channel.group, channel.url, channel.name)
    : 'live';
  const transcodeActive =
    (playerEngine === 'ffmpeg' ||
      userAllCodecs ||
      autoTranscodeActive ||
      (playerEngine === 'auto' && decoderMode === 'sw')) &&
    !transcodeFailed;
  const activeStreamUrl = effectiveUrlOverride || channel?.url || '';

  const openQuickDrawer = () => {
    if (quickChannels.length === 0) return;
    const currentIdx = channel
      ? quickChannels.findIndex((item) => item.channel.id === channel.id)
      : 0;
    setQuickDrawerFocusIdx(currentIdx >= 0 ? currentIdx : 0);
    setQuickDrawerOpen(true);
    triggerOsd(FULLSCREEN_OSD_MS);
    window.requestAnimationFrame(() => {
      quickDrawerRef.current?.focus();
    });
  };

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
      if (isFullscreen && quickDrawerOpen) {
        if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'ArrowLeft' || e.key === 'l' || e.key === 'L') {
          e.preventDefault();
          setQuickDrawerOpen(false);
          containerRef.current?.focus();
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setQuickDrawerFocusIdx((prev) =>
            quickChannels.length > 0 ? Math.min(quickChannels.length - 1, prev + 1) : 0,
          );
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setQuickDrawerFocusIdx((prev) => Math.max(0, prev - 1));
          return;
        }
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Select') {
          const picked = quickChannels[quickDrawerFocusIdx];
          if (picked && onSelectQuickChannel) {
            e.preventDefault();
            onSelectQuickChannel(picked.channel);
            triggerOsd(FULLSCREEN_OSD_MS);
          }
          return;
        }
      }
      if (isFullscreen && (e.key === 'l' || e.key === 'L' || e.key === 'ArrowLeft') && quickChannels.length > 0 && !e.shiftKey) {
        if (e.key === 'l' || e.key === 'L' || target === containerRef.current || target?.tagName === 'VIDEO') {
          e.preventDefault();
          openQuickDrawer();
          return;
        }
      }
      if (isFullscreen && (e.key === 'ArrowUp' || e.key === 'ChannelUp' || e.key === 'PageUp')) {
        if (onPreviousChannel) {
          e.preventDefault();
          onPreviousChannel();
          triggerOsd(FULLSCREEN_OSD_MS);
        }
        return;
      }
      if (isFullscreen && (e.key === 'ArrowDown' || e.key === 'ChannelDown' || e.key === 'PageDown')) {
        if (onNextChannel) {
          e.preventDefault();
          onNextChannel();
          triggerOsd(FULLSCREEN_OSD_MS);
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
    const onTvKey = (ev: Event) => {
      const key = (ev as CustomEvent<{ key?: string }>).detail?.key;
      if (!key) return;
      if (key === 'enter_fullscreen') {
        enterFullscreen();
      } else if (key === 'native_exit_fullscreen') {
        setNativeAndroidFullscreen(false);
        containerRef.current?.focus();
      } else if (key === 'native_open_list') {
        setNativeAndroidFullscreen(false);
        if (onFocusLeftFromPlayer) {
          onFocusLeftFromPlayer();
        }
      } else if (key === 'play_pause' || key === 'play' || key === 'pause') {
        togglePlay();
        triggerOsd();
      } else if (key === 'stop') {
        handleStop();
      } else if (key === 'seek_forward') {
        handleSeekRelative(10);
      } else if (key === 'seek_backward') {
        handleSeekRelative(-10);
      } else if (key === 'channel_up') {
        if (onPreviousChannel) {
          onPreviousChannel();
          triggerOsd(5500);
        }
      } else if (key === 'channel_down') {
        if (onNextChannel) {
          onNextChannel();
          triggerOsd(5500);
        }
      } else if (key === 'info') {
        triggerOsd(5500);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('wizard-tv-key', onTvKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wizard-tv-key', onTvKey);
    };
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
    osdVisible || !isPlaying || Boolean(holdSeekPreview) || (!isFullscreen && contentType !== 'live');

  return (
    <div
      id="wizard-video-player"
      ref={containerRef}
      tabIndex={channel ? 0 : -1}
      onPointerMove={(e) => {
        if (!channel) return;
        const last = lastPointerPosRef.current;
        if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5) {
          return;
        }
        lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
        triggerOsd(isFullscreen ? FULLSCREEN_OSD_MS : 4500);
      }}
      onTouchStart={() => {
        if (channel) triggerOsd(isFullscreen ? FULLSCREEN_OSD_MS : 5000);
      }}
      onFocus={() => {
        if (channel) triggerOsd(isFullscreen ? FULLSCREEN_OSD_MS : 4500);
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
          triggerOsd(FULLSCREEN_OSD_MS);
        }
      }}
      className={`${
        isPseudoFullscreen
          ? 'fixed inset-0 z-50 w-screen h-screen bg-black overflow-hidden group outline-none'
          : 'relative w-full aspect-video md:max-h-[calc(100dvh-235px)] bg-[#080B12] border sv-border rounded-xl overflow-hidden group outline-none focus-visible:ring-2 focus-visible:ring-[var(--sv-accent)] flex flex-col'
      } ${isFullscreen && !showControlsOverlay && isPlaying && !epgDetailsOpen ? 'cursor-none' : ''}`}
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
      ) : hasNativeExoPlayer ? (
        <>
          <div
            ref={nativeSurfaceRef}
            onClick={enterFullscreen}
            className="relative flex-1 min-h-0 w-full bg-black flex items-center justify-center cursor-pointer"
          >
            <div className="text-xs text-slate-500 select-none">
              Wizard ExoPlayer
            </div>
          </div>

          {/* Non-overlapping control strip under the native ExoPlayer surface */}
          <div className="shrink-0 bg-[#0B101A] border-t sv-border px-3 py-1.5 flex flex-col gap-1.5">
            {seriesEpisodes.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {seriesEpisodes.slice(0, 30).map((ep) => {
                  const activeEp = selectedEpisodeId === ep.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => {
                        setSelectedEpisodeId(ep.id);
                        setEffectiveUrlOverride(ep.url);
                      }}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap shrink-0 tabular-nums transition-colors ${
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

            {(contentType === 'vod' || contentType === 'series') && duration > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono text-slate-300 tabular-nums shrink-0">
                  {formatMediaClock(currentTime)}
                </span>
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
                <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                  {formatMediaClock(duration)}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                {typeof channelNumber === 'number' && channelNumber > 0 && (
                  <span className="font-mono text-xs font-semibold text-blue-300 tabular-nums shrink-0">
                    {String(channelNumber).padStart(3, '0')}
                  </span>
                )}
                <span className="text-xs sm:text-sm font-semibold text-white truncate">
                  {channel.name}
                </span>
                {videoDims && formatResolutionBadge(videoDims.width, videoDims.height) && (
                  <span className="font-mono text-[11px] font-semibold text-emerald-300 tabular-nums shrink-0">
                    · {formatResolutionBadge(videoDims.width, videoDims.height)}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {(contentType === 'vod' || contentType === 'series') && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSeekRelative(-10)}
                      aria-label="Premotaj nazad 10s"
                      className="px-2 py-1 min-h-[32px] rounded-md bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      -10s
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSeekRelative(10)}
                      aria-label="Premotaj naprijed 10s"
                      className="px-2 py-1 min-h-[32px] rounded-md bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      +10s
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pauza' : 'Reproduciraj'}
                  className="p-1.5 min-w-[34px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-900 border border-slate-700 text-white"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Uključi zvuk' : 'Isključi zvuk'}
                  className="p-1.5 min-w-[34px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-900 border border-slate-700 text-white"
                >
                  {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => getNativeBridge()?.retryNativeStream?.()}
                  title="Ponovno učitaj stream"
                  aria-label="Ponovno učitaj stream"
                  className="p-1.5 min-w-[34px] min-h-[32px] flex items-center justify-center rounded-md bg-slate-900 border border-slate-700 text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={enterFullscreen}
                  title="Cijeli zaslon (OK)"
                  aria-label="Cijeli zaslon"
                  className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[32px] rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>Cijeli zaslon</span>
                </button>
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          <video
            ref={videoRef}
            preload="auto"
            className="w-full h-full object-contain bg-black opacity-100"
            playsInline
            onClick={() => {
              if (isFullscreen && osdVisible && isPlaying) {
                if (osdTimerRef.current !== null) {
                  window.clearTimeout(osdTimerRef.current);
                  osdTimerRef.current = null;
                }
                setOsdVisible(false);
              } else {
                triggerOsd(isFullscreen ? FULLSCREEN_OSD_MS : WINDOWED_OSD_MS);
              }
            }}
            onDoubleClick={handleFullscreen}
            onPlay={() => {
              setIsPlaying(true);
              setHasFreezeFrame(false);
            }}
            onLoadedData={() => {
              setHasFreezeFrame(false);
            }}
            onPlaying={() => {
              if (bufferingIndicatorTimerRef.current !== null) {
                window.clearTimeout(bufferingIndicatorTimerRef.current);
                bufferingIndicatorTimerRef.current = null;
              }
              if (stallRecoveryTimerRef.current !== null) {
                window.clearTimeout(stallRecoveryTimerRef.current);
                stallRecoveryTimerRef.current = null;
              }
              setIsBuffering(false);
              setHasFreezeFrame(false);
              const v = videoRef.current;
              if (v && v.videoWidth > 0 && v.videoHeight > 0) {
                setVideoDims({ width: v.videoWidth, height: v.videoHeight });
              }
            }}
            onCanPlay={() => {
              if (bufferingIndicatorTimerRef.current !== null) {
                window.clearTimeout(bufferingIndicatorTimerRef.current);
                bufferingIndicatorTimerRef.current = null;
              }
              setIsBuffering(false);
              setHasFreezeFrame(false);
            }}
            onWaiting={() => {
              if (bufferingIndicatorTimerRef.current !== null) {
                window.clearTimeout(bufferingIndicatorTimerRef.current);
              }
              bufferingIndicatorTimerRef.current = window.setTimeout(() => {
                setIsBuffering(true);
                bufferingIndicatorTimerRef.current = null;
              }, 450);

              if (stallRecoveryTimerRef.current !== null) {
                window.clearTimeout(stallRecoveryTimerRef.current);
              }
              stallRecoveryTimerRef.current = window.setTimeout(() => {
                stallRecoveryTimerRef.current = null;
                const v = videoRef.current;
                if (!v || v.paused || v.readyState >= 3) return;
                try {
                  const cur = v.currentTime;
                  for (let i = 0; i < v.buffered.length; i++) {
                    const start = v.buffered.start(i);
                    const end = v.buffered.end(i);
                    if (start > cur && start - cur <= 4 && end - start > 0.25) {
                      v.currentTime = start + 0.05;
                      v.play().catch(() => {});
                      break;
                    }
                    if (cur >= start && cur < end - 0.5) {
                      v.currentTime = Math.min(end - 0.15, cur + 0.25);
                      v.play().catch(() => {});
                      break;
                    }
                  }
                } catch {
                  // ignore MSE seek nudge errors
                }
              }, 1800);
            }}
            onStalled={() => {
              const v = videoRef.current;
              if (!v || v.paused) return;
              if (stallRecoveryTimerRef.current === null) {
                stallRecoveryTimerRef.current = window.setTimeout(() => {
                  stallRecoveryTimerRef.current = null;
                  const el = videoRef.current;
                  if (!el || el.paused) return;
                  try {
                    if (el.buffered.length > 0) {
                      const lastEnd = el.buffered.end(el.buffered.length - 1);
                      if (lastEnd > el.currentTime + 0.35) {
                        el.currentTime = Math.min(lastEnd - 0.15, el.currentTime + 0.3);
                      }
                    }
                    el.play().catch(() => {});
                  } catch {
                    // ignore
                  }
                }, 1500);
              }
            }}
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
              if (v.videoWidth > 0 && v.videoHeight > 0) {
                setVideoDims({ width: v.videoWidth, height: v.videoHeight });
              }
            }}
            onResize={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth > 0 && v.videoHeight > 0) {
                setVideoDims({ width: v.videoWidth, height: v.videoHeight });
              }
            }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) && d > 0 ? d : 0);
            }}
          />

          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className={`absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-150 ${
              upscalerDrawing && activeUpscaleMode !== 'off'
                ? 'opacity-100'
                : 'opacity-0'
            }`}
          />

          <canvas
            ref={freezeCanvasRef}
            aria-hidden="true"
            className={`absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-200 z-[5] ${
              hasFreezeFrame && !errorMsg ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {upscaleToast && (
            <div className="absolute top-3 right-3 z-20 pointer-events-none px-3 py-1.5 rounded-lg bg-black/85 border border-slate-700/80 text-xs font-medium text-slate-100 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>Slika: {upscaleToast}</span>
            </div>
          )}

          {(isBuffering || loadingEpisodes) && !errorMsg && (
            hasFreezeFrame && !loadingEpisodes ? (
              <div className="absolute top-3 left-3 z-20 pointer-events-none flex items-center gap-2 px-3 py-1.5 bg-black/75 backdrop-blur-md border border-white/15 rounded-lg text-xs font-medium text-slate-100">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
                <span>Učitavanje kanala...</span>
              </div>
            ) : (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/45 pointer-events-none">
                <div className="flex items-center gap-2.5 px-4 py-2 bg-slate-900/90 backdrop-blur-md border border-slate-700 rounded-lg text-sm text-slate-200">
                  <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
                  {loadingEpisodes ? 'Učitavanje epizoda...' : 'Učitavanje toka...'}
                </div>
              </div>
            )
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
              <div className="max-w-xl text-center space-y-3">
                <p className="text-sm font-medium text-red-400">{errorMsg}</p>
                {errorDetail && (
                  <p className="text-xs text-slate-400 leading-relaxed">{errorDetail}</p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => selectPlayerEngine('ffmpeg')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      playerEngine === 'ffmpeg'
                        ? 'bg-emerald-600/35 border-emerald-400 text-emerald-100'
                        : 'bg-emerald-600/20 border-emerald-500/60 text-emerald-200 hover:bg-emerald-600/30'
                    }`}
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    FFmpeg (Svi kodeci)
                  </button>
                  <button
                    type="button"
                    onClick={() => selectPlayerEngine('auto')}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      playerEngine === 'auto'
                        ? 'bg-blue-600/30 border-blue-400 text-blue-100'
                        : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Auto (hls.js / mpegts)
                  </button>
                  <button
                    type="button"
                    onClick={() => selectPlayerEngine('shaka')}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      playerEngine === 'shaka'
                        ? 'bg-indigo-600/35 border-indigo-400 text-indigo-100'
                        : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    Shaka Player
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      transcodeFailedRef.current = false;
                      setTranscodeFailed(false);
                      setAutoTranscodeActive(false);
                      setUserAllCodecs(false);
                      setFormatOverride('m3u8');
                      if (playerEngine !== 'auto') selectPlayerEngine('auto');
                      else setRetryNonce((n) => n + 1);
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
                      transcodeFailedRef.current = false;
                      setTranscodeFailed(false);
                      setAutoTranscodeActive(false);
                      setUserAllCodecs(false);
                      setFormatOverride('ts');
                      if (playerEngine !== 'auto') selectPlayerEngine('auto');
                      else setRetryNonce((n) => n + 1);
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
            className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 sm:px-5 pt-10 pb-3 sm:pb-4 flex flex-col gap-2.5 transition-opacity duration-300 ${
              showControlsOverlay
                ? 'opacity-100 pointer-events-auto'
                : isFullscreen
                  ? 'opacity-0 pointer-events-none'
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
                        transcodeFailedRef.current = false;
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

              {/* Channel Name + Number + Resolution + Current Show + Next Show + Full-Width EPG */}
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  {typeof channelNumber === 'number' && channelNumber > 0 && (
                    <span className="font-mono text-xs sm:text-sm font-semibold text-blue-300 tabular-nums shrink-0">
                      {String(channelNumber).padStart(3, '0')}
                    </span>
                  )}
                  <h2 className="text-sm sm:text-base font-bold text-white truncate min-w-0">
                    {channel.name}
                  </h2>
                  {videoDims && formatResolutionBadge(videoDims.width, videoDims.height) && (
                    <span className="font-mono text-[11px] font-semibold text-emerald-300 tabular-nums shrink-0 whitespace-nowrap">
                      · {formatResolutionBadge(videoDims.width, videoDims.height)}
                    </span>
                  )}
                </div>

                {contentType === 'live' && currentProgram ? (
                  <div className="space-y-1 w-full">
                    <div className="flex items-center justify-between gap-3 text-xs sm:text-sm text-slate-100 min-w-0">
                      <span className="truncate font-medium">
                        Trenutna emisija: {currentProgram.title}
                      </span>
                      <span className="font-mono text-xs text-slate-200 tabular-nums shrink-0">
                        {formatTime(currentProgram.startMs)} – {formatTime(currentProgram.stopMs)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full bg-[var(--sv-accent)] transition-all duration-500"
                        style={{ width: `${epgProgressPct}%` }}
                      />
                    </div>
                    {nextProgram && (
                      <div className="text-[11px] sm:text-xs text-slate-300 truncate tabular-nums">
                        <span className="text-slate-400">Slijedi u {formatTime(nextProgram.startMs)} · </span>
                        <span className="text-slate-100 font-medium">{nextProgram.title}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-300 truncate">
                    {contentType === 'live' ? `${channel.group} · Trenutna emisija nije u EPG-u` : channel.group}
                  </p>
                )}
              </div>

              {/* Minimal Playback & Fullscreen Controls */}
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {isFullscreen && quickChannels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => (quickDrawerOpen ? setQuickDrawerOpen(false) : openQuickDrawer())}
                    title="Brzi popis kanala (tipka L ili strelica lijevo)"
                    aria-label="Brzi popis kanala"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-2 min-h-[40px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      quickDrawerOpen
                        ? 'bg-blue-600/35 border-blue-400 text-white'
                        : 'bg-slate-900/85 hover:bg-slate-800 border-slate-700 text-slate-200'
                    }`}
                  >
                    <List className="w-4 h-4 shrink-0" />
                    <span className="hidden sm:inline">Kanali</span>
                  </button>
                )}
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
                  onClick={cyclePlayerEngine}
                  title={`Player engine: ${PLAYER_ENGINE_META[playerEngine].label}`}
                  aria-label={`Player: ${PLAYER_ENGINE_META[playerEngine].shortLabel}`}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 min-h-[40px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    playerEngine !== 'auto'
                      ? 'bg-emerald-600/25 hover:bg-emerald-600/35 border-emerald-500/70 text-emerald-200'
                      : 'bg-slate-900/85 hover:bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">
                    {PLAYER_ENGINE_META[playerEngine].shortLabel}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={cycleUpscaleMode}
                  title={`Poboljšanje slike: ${UPSCALE_MODE_META[activeUpscaleMode].label}`}
                  aria-label={`Poboljšanje slike: ${UPSCALE_MODE_META[activeUpscaleMode].shortLabel}`}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 min-h-[40px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    activeUpscaleMode !== 'off'
                      ? 'bg-blue-600/25 hover:bg-blue-600/35 border-blue-500/70 text-blue-200'
                      : 'bg-slate-900/85 hover:bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">
                    {UPSCALE_MODE_META[activeUpscaleMode].shortLabel}
                  </span>
                </button>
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

          {/* Fullscreen Quick Channel Drawer Overlay (L or ArrowLeft) */}
          {isFullscreen && quickDrawerOpen && quickChannels.length > 0 && (
            <div
              ref={quickDrawerRef}
              tabIndex={0}
              role="dialog"
              aria-label="Brzi popis kanala u cijelom zaslonu"
              className="absolute inset-y-0 left-0 z-30 w-80 sm:w-96 max-w-[85vw] bg-[#070B12]/90 backdrop-blur-md border-r border-white/15 flex flex-col outline-none"
            >
              <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">Brzi popis kanala</div>
                  <div className="text-[11px] text-slate-400">
                    ▲ ▼ odabir · Enter gledaj · L / Esc zatvori
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickDrawerOpen(false)}
                  aria-label="Zatvori brzi popis kanala"
                  className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-white/15 text-slate-200 transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-white/10">
                {quickChannels.map((item, idx) => {
                  const isActiveCh = channel?.id === item.channel.id;
                  const isHighlighted = quickDrawerFocusIdx === idx;
                  return (
                    <button
                      key={item.channel.id}
                      type="button"
                      onClick={() => {
                        setQuickDrawerFocusIdx(idx);
                        onSelectQuickChannel?.(item.channel);
                        triggerOsd(FULLSCREEN_OSD_MS);
                      }}
                      className={`w-full px-3.5 py-2.5 text-left transition-colors flex flex-col gap-1.5 ${
                        isActiveCh
                          ? 'bg-blue-600/30 text-white'
                          : isHighlighted
                            ? 'bg-white/10 text-white'
                            : 'hover:bg-white/5 text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-xs text-blue-300 tabular-nums shrink-0">
                            {String(item.channelNumber).padStart(3, '0')}
                          </span>
                          <span className="text-xs sm:text-sm font-medium truncate">
                            {item.channel.name}
                          </span>
                        </div>
                        {item.isFavorite && (
                          <Star className="w-3.5 h-3.5 text-amber-400 fill-current shrink-0" />
                        )}
                      </div>
                      {item.currentTitle && (
                        <div className="space-y-1">
                          <div className="text-[11px] text-slate-300 truncate">
                            {item.currentTitle}
                          </div>
                          {typeof item.progressPct === 'number' && item.progressPct > 0 && (
                            <div className="w-full h-0.5 rounded-full bg-white/15 overflow-hidden">
                              <div
                                className="h-full bg-[var(--sv-accent)]"
                                style={{ width: `${item.progressPct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

        </>
      )}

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
    </div>
  );
}
