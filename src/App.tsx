import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Calendar,
  Clapperboard,
  Film,
  FolderCog,
  RefreshCw,
  ShieldCheck,
  Tv,
} from 'lucide-react';
import { CloudVaultView } from './components/CloudVaultView';
import { EpgGuideView } from './components/EpgGuideView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveTvView } from './components/LiveTvView';
import { SourcesSettingsView } from './components/SourcesSettingsView';
import earthSpaceBackdrop from './assets/images/earth_space_backdrop_1795681996088.jpg';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
  signOutUser,
  testConnection,
} from './firebase';
import type {
  AppTab,
  BackupBundle,
  Channel,
  CloudBackupRecord,
  DeviceIdentity,
  EpgProgram,
  EpgSource,
  PlaylistPinConfig,
  PlaylistSource,
  UiThemeId,
  UserSettings,
  VaultKeyEntry,
  VideoUpscaleMode,
} from './types/iptv';
import {
  decryptTextAesGcm,
  encryptTextAesGcm,
  hashPlaylistPin,
  verifyPlaylistPin,
} from './utils/crypto';
import {
  detectContentType,
  getPublicTestPlaylistAndEpg,
  isAdultContent,
  parseM3uClient,
  parseXmltvClient,
} from './utils/m3uParser';
import { buildEpgIndex, selectBestEpgForChannel } from './utils/epgMatcher';
import {
  findNextFocusableInDirection,
  findPreferredInitialTvFocus,
  focusElementForTv,
  isElementVisible,
  isOkRemoteKey,
  isTextInputElement,
  type NavDirection,
} from './utils/tvSpatialNav';

async function readJsonSafe<T>(res: Response, fallbackError: string): Promise<T> {
  const text = await res.text();
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    if (!res.ok) throw new Error(`${fallbackError} (HTTP ${res.status})`);
    return {} as T;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const looksHtml = trimmed.startsWith('<');
    throw new Error(
      looksHtml
        ? `${fallbackError} (HTTP ${res.status} — poslužitelj je vratio HTML stranicu umjesto JSON-a)`
        : `${fallbackError} (HTTP ${res.status})`,
    );
  }
}

const STORAGE_KEYS = {
  sources: 'sv_iptv_sources_v1',
  channels: 'sv_iptv_channels_v1',
  favorites: 'sv_iptv_favorites_v1',
  settings: 'sv_iptv_settings_v1',
  epg: 'sv_iptv_epg_v1',
  epgSources: 'sv_iptv_epg_sources_v1',
  vault: 'sv_iptv_vault_v1',
  pinCheck: 'sv_iptv_pin_check_v1',
  playlistPin: 'sv_iptv_playlist_pin_v1',
  selectedSource: 'sv_iptv_selected_source_v1',
  lastLiveChannel: 'sv_iptv_last_live_channel_v1',
  deviceIdentity: 'wizard_device_identity_v1',
};

export interface WebImportSessionInfo {
  code: string;
  secretToken: string;
  expiresAt: number;
  macAddress?: string;
  deviceKey?: string;
}

interface WebImportQueuedItem {
  id: string;
  sourceType: 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker';
  name: string;
  url?: string;
  username?: string;
  password?: string;
  macAddress?: string;
  epgUrl?: string;
  rawM3uContent?: string;
  lockWithPin?: boolean;
}

interface PortalAccountInfo {
  expDateIso?: string;
  maxConnections?: number;
  activeConnections?: number;
  accountStatus?: string;
}

interface RefreshSingleResult {
  channels: Channel[];
  detectedEpgUrl?: string;
  accountInfo?: PortalAccountInfo;
}

const THEME_CYCLE_ORDER: UiThemeId[] = [
  'dark_studio',
  'oled_cinema',
  'emerald_tv',
  'ocean_blue',
  'warm_orange',
  'amber_gold',
];

const THEME_META_COLORS: Record<UiThemeId, string> = {
  dark_studio: '#070B12',
  oled_cinema: '#000000',
  emerald_tv: '#050F0C',
  ocean_blue: '#041633',
  warm_orange: '#241004',
  amber_gold: '#211A03',
};

function sanitizeUiTheme(raw: unknown): UiThemeId {
  if (
    raw === 'oled_cinema' ||
    raw === 'emerald_tv' ||
    raw === 'dark_studio' ||
    raw === 'ocean_blue' ||
    raw === 'warm_orange' ||
    raw === 'amber_gold'
  ) {
    return raw;
  }
  return 'dark_studio';
}

function sanitizeUpscaleMode(raw: unknown): VideoUpscaleMode {
  if (raw === 'cas' || raw === 'cinema' || raw === 'sharp' || raw === 'off') {
    return raw;
  }
  return 'off';
}

const DEFAULT_SETTINGS: UserSettings = {
  autoRefreshOnStart: true,
  preferredFormat: 'auto',
  playerEngine: 'media3_exoplayer',
  decoderMode: 'auto',
  prefer4k: true,
  videoUpscaleMode: 'off',
  uiTheme: 'dark_studio',
  tvRemoteMode: true,
  hideAdultContent: false,
  defaultEpgUrl: '',
  activeDeviceName: 'Glavni TV Box',
  useStreamProxy: false,
};

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}

function generateDeviceMac(): string {
  const bytes = randomBytes(3);
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0').toUpperCase());
  return `ZW:IZ:A1:${hex.join(':')}`;
}

function generateDeviceKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function loadOrCreateDeviceIdentity(): DeviceIdentity {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.deviceIdentity);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceIdentity>;
      if (
        parsed.macAddress &&
        /^([0-9A-Z]{2}:){5}[0-9A-Z]{2}$/i.test(parsed.macAddress) &&
        parsed.deviceKey &&
        /^[A-Z0-9]{6,16}$/i.test(parsed.deviceKey)
      ) {
        const upperMac = parsed.macAddress.toUpperCase();
        const normalizedMac = upperMac.startsWith('00:1A:79:')
          ? `ZW:IZ:A1:${upperMac.slice(9)}`
          : upperMac;
        const identity: DeviceIdentity = {
          macAddress: normalizedMac,
          deviceKey: parsed.deviceKey.toUpperCase(),
          createdIso: parsed.createdIso || new Date().toISOString(),
        };
        if (normalizedMac !== upperMac) {
          try {
            localStorage.setItem(STORAGE_KEYS.deviceIdentity, JSON.stringify(identity));
          } catch {
            // ignore storage quota errors
          }
        }
        return identity;
      }
    }
  } catch {
    // fallback to generating fresh identity
  }
  const fresh: DeviceIdentity = {
    macAddress: generateDeviceMac(),
    deviceKey: generateDeviceKey(),
    createdIso: new Date().toISOString(),
  };
  try {
    localStorage.setItem(STORAGE_KEYS.deviceIdentity, JSON.stringify(fresh));
  } catch {
    // ignore storage quota errors
  }
  return fresh;
}

interface LastLiveMemory {
  globalId?: string;
  bySource: Record<string, string>;
}

function isLiveChannelItem(ch: Channel | null | undefined): boolean {
  if (!ch || typeof ch !== 'object') return false;
  const kind = ch.contentType || detectContentType(ch.group, ch.url, ch.name);
  return kind === 'live';
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || parsed === undefined) return fallback;
    if (Array.isArray(fallback)) {
      if (!Array.isArray(parsed)) return fallback;
      return parsed.filter((item) => item !== null && item !== undefined) as unknown as T;
    }
    if (typeof fallback === 'object') {
      if (typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

function writeLocalJsonSafe(key: string, value: unknown, maxChars = 1_800_000): void {
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > maxChars) {
      return;
    }
    localStorage.setItem(key, serialized);
  } catch {
    // Ignore storage quota errors so large playlists never crash the app
  }
}

function compactChannelsForStorage(list: Channel[]): Channel[] {
  const MAX_STORED_CHANNELS = 3500;
  return list.slice(0, MAX_STORED_CHANNELS).map((ch) => ({
    id: ch.id,
    sourceId: ch.sourceId,
    name: ch.name,
    url: ch.url,
    logo: ch.logo,
    group: ch.group,
    contentType: ch.contentType,
    tvgId: ch.tvgId,
    tvgName: ch.tvgName,
    catchupDays: ch.catchupDays,
    format: ch.format,
    year: ch.year,
    rating: ch.rating,
    genre: ch.genre,
    seriesMeta: ch.seriesMeta,
  }));
}

function compactEpgForStorage(list: EpgProgram[]): EpgProgram[] {
  const now = Date.now();
  const cutoff = now - 60 * 60 * 1000;
  const fresh = list.filter((p) => p.stopMs >= cutoff);
  // Prioritize currently airing & soonest upcoming programs across all EPG sources
  fresh.sort((a, b) => a.startMs - b.startMs);
  return fresh.slice(0, 1500);
}

function buildInitialEpgSources(
  savedEpgSources: EpgSource[],
  savedPlaylists: PlaylistSource[],
  defaultEpgUrl: string,
): EpgSource[] {
  if (savedEpgSources.length > 0) return savedEpgSources;
  const firstWithEpg = savedPlaylists.find((s) => Boolean(s.epgUrl));
  const initialUrl = firstWithEpg?.epgUrl || defaultEpgUrl;
  if (!initialUrl) return [];
  return [
    {
      id: firstWithEpg ? `epg_primary_${firstWithEpg.id}` : 'epg_primary_default',
      name: firstWithEpg ? `Primarni EPG (${firstWithEpg.name})` : 'Primarni EPG (xml_plus)',
      url: initialUrl,
      kind: 'playlist_primary',
      isPrimary: true,
      enabled: true,
      programCount: 0,
      playlistSourceId: firstWithEpg?.id,
    },
  ];
}

function WizardIptvApp() {
  const [deviceIdentity] = useState<DeviceIdentity>(() => loadOrCreateDeviceIdentity());
  const [activeTab, setActiveTab] = useState<AppTab>('live');
  const [catalogResetSignal, setCatalogResetSignal] = useState(0);
  const [sources, setSources] = useState<PlaylistSource[]>(() =>
    readLocalJson(STORAGE_KEYS.sources, []),
  );
  const [channels, setChannels] = useState<Channel[]>(() =>
    readLocalJson(STORAGE_KEYS.channels, []),
  );
  const [favorites, setFavorites] = useState<string[]>(() =>
    readLocalJson(STORAGE_KEYS.favorites, []),
  );
  const [settings, setSettings] = useState<UserSettings>(() => {
    const stored = readLocalJson<Partial<UserSettings>>(STORAGE_KEYS.settings, {});
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      uiTheme: sanitizeUiTheme(stored.uiTheme),
      videoUpscaleMode: sanitizeUpscaleMode(stored.videoUpscaleMode),
    };
  });
  const [epgSources, setEpgSources] = useState<EpgSource[]>(() =>
    buildInitialEpgSources(
      readLocalJson<EpgSource[]>(STORAGE_KEYS.epgSources, []),
      readLocalJson<PlaylistSource[]>(STORAGE_KEYS.sources, []),
      readLocalJson<Partial<UserSettings>>(STORAGE_KEYS.settings, {}).defaultEpgUrl || '',
    ),
  );
  const [epgPrograms, setEpgPrograms] = useState<EpgProgram[]>(() => {
    const rawPrograms = readLocalJson<EpgProgram[]>(STORAGE_KEYS.epg, []);
    const initialSources = buildInitialEpgSources(
      readLocalJson<EpgSource[]>(STORAGE_KEYS.epgSources, []),
      readLocalJson<PlaylistSource[]>(STORAGE_KEYS.sources, []),
      readLocalJson<Partial<UserSettings>>(STORAGE_KEYS.settings, {}).defaultEpgUrl || '',
    );
    const primary = initialSources.find((s) => s.isPrimary) || initialSources[0];
    if (!primary) return rawPrograms;
    return rawPrograms.map((p) =>
      p.epgSourceId
        ? p
        : { ...p, epgSourceId: primary.id, epgSourceName: primary.name },
    );
  });
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string>(() => {
    const saved = readLocalJson<string>(STORAGE_KEYS.selectedSource, '');
    if (saved) return saved;
    const initialSources = readLocalJson<PlaylistSource[]>(STORAGE_KEYS.sources, []);
    return initialSources[0]?.id || 'all';
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingEpg, setIsLoadingEpg] = useState(false);
  const [lastGlobalRefreshIso, setLastGlobalRefreshIso] = useState<string | null>(null);

  // Firebase Auth & Cloud Sync State
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<string | null>(null);
  const [cloudBackups, setCloudBackups] = useState<CloudBackupRecord[]>([]);

  // Password & Decryption Key Vault State
  const [vaultEntries, setVaultEntries] = useState<VaultKeyEntry[]>(() =>
    readLocalJson(STORAGE_KEYS.vault, []),
  );
  const [masterPinSet, setMasterPinSet] = useState<boolean>(() =>
    Boolean(localStorage.getItem(STORAGE_KEYS.pinCheck)),
  );
  const [unlockedPin, setUnlockedPin] = useState<string | null>(null);
  const [activeDecryptionKey, setActiveDecryptionKey] = useState<string>('');

  // Playlist PIN lock & Web Import state
  const [playlistPinConfig, setPlaylistPinConfig] = useState<PlaylistPinConfig | null>(() =>
    readLocalJson<PlaylistPinConfig | null>(STORAGE_KEYS.playlistPin, null),
  );
  const [unlockedSourceIds, setUnlockedSourceIds] = useState<string[]>([]);
  const [webImportSession, setWebImportSession] = useState<WebImportSessionInfo | null>(null);
  const [webImportNotice, setWebImportNotice] = useState<string | null>(null);

  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const epgSourcesRef = useRef(epgSources);
  epgSourcesRef.current = epgSources;
  const epgProgramsRef = useRef(epgPrograms);
  epgProgramsRef.current = epgPrograms;
  const selectedSourceIdRef = useRef(selectedSourceId);
  selectedSourceIdRef.current = selectedSourceId;
  const unlockedSourceIdsRef = useRef(unlockedSourceIds);
  unlockedSourceIdsRef.current = unlockedSourceIds;
  const playlistPinConfigRef = useRef(playlistPinConfig);
  playlistPinConfigRef.current = playlistPinConfig;
  const isRefreshingRef = useRef(false);
  const inFlightEpgIdsRef = useRef<Set<string>>(new Set());
  const lastEpgFetchBySourceRef = useRef<Map<string, number>>(new Map());
  const smartEpgInFlightRef = useRef(false);
  const webImportPollInFlightRef = useRef(false);
  const lastAutoSmartEpgKeyRef = useRef('');
  const hasAutoRefreshedOnStartRef = useRef(false);
  const hasHydratedEpgOnStartRef = useRef(false);
  const loadedSourceIdsRef = useRef<Set<string>>(new Set());
  const lastLiveMemoryRef = useRef<LastLiveMemory>(
    readLocalJson<LastLiveMemory>(STORAGE_KEYS.lastLiveChannel, { bySource: {} }),
  );

  const rememberLiveChannel = useCallback((ch: Channel) => {
    if (!isLiveChannelItem(ch)) return;
    const current = lastLiveMemoryRef.current || { bySource: {} };
    const next: LastLiveMemory = {
      globalId: ch.id,
      bySource: {
        ...(current.bySource || {}),
        [ch.sourceId]: ch.id,
      },
    };
    lastLiveMemoryRef.current = next;
    writeLocalJsonSafe(STORAGE_KEYS.lastLiveChannel, next, 20_000);
  }, []);

  const handleSelectChannel = useCallback(
    (ch: Channel) => {
      if (isLiveChannelItem(ch)) {
        rememberLiveChannel(ch);
      }
      setActiveChannel(ch);
    },
    [rememberLiveChannel],
  );

  const pickPreferredLiveChannel = useCallback(
    (pool: Channel[], sourceIdScope: string): Channel | null => {
      if (pool.length === 0) return null;
      const mem = lastLiveMemoryRef.current;
      const liveOnly = pool.filter((c) => isLiveChannelItem(c));
      const searchPool = liveOnly.length > 0 ? liveOnly : pool;

      if (mem) {
        if (sourceIdScope !== 'all') {
          const perSourceId = mem.bySource?.[sourceIdScope];
          if (perSourceId) {
            const hit = searchPool.find((c) => c.id === perSourceId);
            if (hit) return hit;
          }
        }
        if (mem.globalId) {
          const globalHit = searchPool.find((c) => c.id === mem.globalId);
          if (globalHit) return globalHit;
        }
      }
      return searchPool[0] || null;
    },
    [],
  );

  const handleSwitchTab = useCallback(
    (nextTab: AppTab) => {
      setActiveTab(nextTab);
      if (nextTab === 'vod' || nextTab === 'series') {
        setCatalogResetSignal((n) => n + 1);
        return;
      }
      if (nextTab === 'live') {
        const isAllowed = (c: Channel) => {
          const src = sourcesRef.current.find((s) => s.id === c.sourceId);
          if (src?.isLocked && !unlockedSourceIdsRef.current.includes(src.id)) return false;
          if (settingsRef.current.hideAdultContent) {
            if (src && isAdultContent(src.name, '', src.url)) return false;
            if (isAdultContent(c.name, c.group, c.url)) return false;
          }
          return true;
        };
        const sid = selectedSourceIdRef.current;
        const pool = channelsRef.current.filter(
          (c) => (sid === 'all' || c.sourceId === sid) && isAllowed(c),
        );
        const restored = pickPreferredLiveChannel(pool, sid);
        if (restored) {
          setActiveChannel(restored);
        }
      }
    },
    [pickPreferredLiveChannel],
  );

  useEffect(() => {
    writeLocalJsonSafe(STORAGE_KEYS.selectedSource, selectedSourceId, 2_000);
  }, [selectedSourceId]);

  useEffect(() => {
    const safeTheme = sanitizeUiTheme(settings.uiTheme);
    const root = document.documentElement;
    const isPackagedTv =
      typeof window !== 'undefined' &&
      Boolean((window as Window & { WizardAndroidTV?: unknown }).WizardAndroidTV);
    root.dataset.theme = safeTheme;
    root.classList.add('dark');
    root.classList.toggle('tv-remote-mode', Boolean(settings.tvRemoteMode || isPackagedTv));
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', THEME_META_COLORS[safeTheme] || '#070B12');
    }
  }, [settings.tvRemoteMode, settings.uiTheme]);

  useEffect(() => {
    const win = window as Window & {
      __wizardHandleTvBack?: () => boolean;
      __wizardHandleRemoteKey?: (action: string) => boolean;
      WizardAndroidTV?: {
        setTextInputFocused?: (focused: boolean) => void;
      };
    };
    const isTvModeActive = Boolean(settings.tvRemoteMode || win.WizardAndroidTV);

    const reportTextFocus = (el: Element | null) => {
      try {
        win.WizardAndroidTV?.setTextInputFocused?.(isTextInputElement(el));
      } catch {
        // ignore bridge unavailability
      }
    };

    const handleSpatialMove = (activeTarget: HTMLElement | null, dir: NavDirection): boolean => {
      const modalRoot = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement | null;

      // Top bar horizontal/down ergonomics when outside a modal
      if (!modalRoot && activeTarget?.closest('[data-tv-zone="topbar"]')) {
        const topButtons = Array.from(
          document.querySelectorAll<HTMLElement>('[data-tv-zone="topbar"] [data-topbar-btn="true"]'),
        ).filter((el) => isElementVisible(el));
        const curIdx = topButtons.indexOf(activeTarget);
        if (dir === 'left' || dir === 'right') {
          if (curIdx >= 0) {
            const nextIdx = dir === 'right' ? curIdx + 1 : curIdx - 1;
            if (nextIdx >= 0 && nextIdx < topButtons.length) {
              return focusElementForTv(topButtons[nextIdx]);
            }
            return true;
          }
        }
        if (dir === 'down') {
          const preferred = findPreferredInitialTvFocus();
          if (preferred && !preferred.closest('[data-tv-zone="topbar"]')) {
            return focusElementForTv(preferred);
          }
        }
      }

      const nextTarget = findNextFocusableInDirection(activeTarget, dir);
      if (nextTarget) {
        return focusElementForTv(nextTarget);
      }
      return false;
    };

    const handleUnifiedRemoteAction = (rawAction: string): boolean => {
      const action = rawAction.trim().toLowerCase();

      if (action === 'menu') {
        handleSwitchTab(activeTab === 'sources' ? 'live' : 'sources');
        return true;
      }

      if (
        action === 'channel_up' ||
        action === 'channel_down' ||
        action === 'play_pause' ||
        action === 'play' ||
        action === 'pause' ||
        action === 'stop' ||
        action === 'info'
      ) {
        window.dispatchEvent(new CustomEvent('wizard-tv-key', { detail: { key: action } }));
        return true;
      }

      if (action === 'back') {
        if (win.__wizardHandleTvBack?.()) return true;
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl) {
          const escEvent = new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          });
          activeEl.dispatchEvent(escEvent);
          if (escEvent.defaultPrevented) return true;
        }
        if (activeTab !== 'live') {
          handleSwitchTab('live');
          return true;
        }
        return false;
      }

      const keySpecMap: Record<string, { key: string; code: string; keyCode: number }> = {
        up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
        down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
        left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
        right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
        ok: { key: 'Enter', code: 'Enter', keyCode: 13 },
      };
      const spec = keySpecMap[action];
      if (!spec) {
        window.dispatchEvent(new CustomEvent('wizard-tv-key', { detail: { key: action } }));
        return true;
      }

      const modalRoot = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement | null;
      let activeEl = document.activeElement as HTMLElement | null;

      if (
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        !isElementVisible(activeEl) ||
        (modalRoot && !modalRoot.contains(activeEl))
      ) {
        const initialFocus = findPreferredInitialTvFocus();
        if (initialFocus) {
          focusElementForTv(initialFocus);
          if (action !== 'ok') {
            return true;
          }
          activeEl = initialFocus;
        }
      }

      if (!activeEl) return false;

      if (action === 'ok') {
        const ev = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        });
        activeEl.dispatchEvent(ev);
        if (!ev.defaultPrevented) {
          if (isTextInputElement(activeEl)) {
            activeEl.focus();
          } else {
            activeEl.click();
          }
        }
        return true;
      }

      const navDir = action as NavDirection;
      if (isTextInputElement(activeEl) && (navDir === 'left' || navDir === 'right')) {
        return false;
      }

      const dirEv = new KeyboardEvent('keydown', {
        key: spec.key,
        code: spec.code,
        keyCode: spec.keyCode,
        which: spec.keyCode,
        bubbles: true,
        cancelable: true,
      });
      activeEl.dispatchEvent(dirEv);
      if (dirEv.defaultPrevented) {
        return true;
      }

      return handleSpatialMove(activeEl, navDir);
    };

    win.__wizardHandleRemoteKey = handleUnifiedRemoteAction;

    win.__wizardHandleTvBack = () => {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
        return true;
      }
      const modalRoot = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement | null;
      if (modalRoot) {
        const escEvent = new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        modalRoot.dispatchEvent(escEvent);
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
        return true;
      }
      if (activeTab !== 'live') {
        handleSwitchTab('live');
        return true;
      }
      return false;
    };

    const onTvKey = (ev: Event) => {
      const key = (ev as CustomEvent<{ key?: string }>).detail?.key;
      if (key === 'menu') {
        handleSwitchTab(activeTab === 'sources' ? 'live' : 'sources');
      }
    };

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (!isTvModeActive || e.defaultPrevented || !e.isTrusted) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      const inputType = target instanceof HTMLInputElement ? target.type : '';
      const isTextInput = isTextInputElement(target);

      if (e.key === 'Escape' || (e.key === 'Backspace' && !isTextInput)) {
        if (document.fullscreenElement) return;
        if (activeTab !== 'live') {
          e.preventDefault();
          handleSwitchTab('live');
          return;
        }
      }

      if (isOkRemoteKey(e) && !isTextInput && tag !== 'SELECT') {
        if (target && target.getAttribute('role') === 'button') {
          e.preventDefault();
          target.click();
          return;
        }
        if (e.keyCode === 23 && target && (tag === 'BUTTON' || tag === 'A')) {
          e.preventDefault();
          target.click();
          return;
        }
      }

      const dirMap: Record<string, NavDirection> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
      };
      const dir = dirMap[e.key];
      if (!dir) return;
      if (isTextInput && (dir === 'left' || dir === 'right')) return;
      if (tag === 'SELECT') return;
      if (tag === 'INPUT' && inputType === 'range' && (dir === 'left' || dir === 'right')) {
        return;
      }

      if (handleSpatialMove(target, dir)) {
        e.preventDefault();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      reportTextFocus(el);
      if (!isTvModeActive || !el || el === document.body) return;
      try {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      } catch {
        // ignore scroll errors
      }
    };

    const onFocusOut = () => {
      window.setTimeout(() => {
        reportTextFocus(document.activeElement);
      }, 0);
    };

    window.addEventListener('wizard-tv-key', onTvKey);
    window.addEventListener('keydown', onGlobalKeyDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      delete win.__wizardHandleTvBack;
      delete win.__wizardHandleRemoteKey;
      window.removeEventListener('wizard-tv-key', onTvKey);
      window.removeEventListener('keydown', onGlobalKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [activeTab, handleSwitchTab, settings.tvRemoteMode]);

  useEffect(() => {
    const isTvModeActive =
      settings.tvRemoteMode ||
      Boolean((window as Window & { WizardAndroidTV?: unknown }).WizardAndroidTV);
    if (!isTvModeActive) return;
    const raf = window.requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || !isElementVisible(active)) {
        focusElementForTv(findPreferredInitialTvFocus());
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeTab, settings.tvRemoteMode]);

  useEffect(() => {
    if (sources.length === 0) {
      if (selectedSourceId !== 'all') setSelectedSourceId('all');
      return;
    }
    if (selectedSourceId !== 'all' && !sources.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId(sources[0].id);
    }
  }, [selectedSourceId, sources]);

  // Persist locally with quota safety & debounce to keep UI responsive
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const compactSources = sources.map((s) =>
        s.rawM3uContent && s.rawM3uContent.length > 150_000
          ? { ...s, rawM3uContent: s.rawM3uContent.slice(0, 150_000) }
          : s,
      );
      writeLocalJsonSafe(STORAGE_KEYS.sources, compactSources, 1_200_000);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [sources]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const compacted = compactChannelsForStorage(channels);
      try {
        const serialized = JSON.stringify(compacted);
        if (serialized.length <= 2_500_000) {
          localStorage.setItem(STORAGE_KEYS.channels, serialized);
        } else {
          writeLocalJsonSafe(STORAGE_KEYS.channels, compacted.slice(0, 1500), 2_500_000);
        }
      } catch {
        // Ignore storage quota errors
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [channels]);

  useEffect(() => {
    writeLocalJsonSafe(STORAGE_KEYS.favorites, favorites, 200_000);
  }, [favorites]);

  useEffect(() => {
    writeLocalJsonSafe(STORAGE_KEYS.settings, settings, 100_000);
  }, [settings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeLocalJsonSafe(STORAGE_KEYS.epg, compactEpgForStorage(epgPrograms), 600_000);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [epgPrograms]);

  useEffect(() => {
    writeLocalJsonSafe(STORAGE_KEYS.epgSources, epgSources, 200_000);
  }, [epgSources]);

  useEffect(() => {
    writeLocalJsonSafe(
      STORAGE_KEYS.vault,
      vaultEntries.map(({ secretValue: _stripped, ...persisted }) => persisted),
      400_000,
    );
  }, [vaultEntries]);

  useEffect(() => {
    if (playlistPinConfig) {
      writeLocalJsonSafe(STORAGE_KEYS.playlistPin, playlistPinConfig, 10_000);
    } else {
      try {
        localStorage.removeItem(STORAGE_KEYS.playlistPin);
      } catch {
        // ignore storage errors
      }
    }
  }, [playlistPinConfig]);

  // Select preferred live or allowed channel matching selected source
  useEffect(() => {
    if (channels.length === 0) return;
    const isHiddenAdult = (c: Channel) => {
      if (!settings.hideAdultContent) return false;
      const src = sources.find((s) => s.id === c.sourceId);
      if (src && isAdultContent(src.name, '', src.url)) return true;
      return isAdultContent(c.name, c.group, c.url);
    };
    const isLocked = (sid: string) => {
      const s = sources.find((src) => src.id === sid);
      return Boolean(s?.isLocked && !unlockedSourceIds.includes(sid));
    };

    if (activeChannel && (isLocked(activeChannel.sourceId) || isHiddenAdult(activeChannel))) {
      setActiveChannel(null);
      return;
    }

    if (selectedSourceId === 'all') {
      const needsLiveRestore =
        !activeChannel || (activeTab === 'live' && !isLiveChannelItem(activeChannel));
      if (needsLiveRestore) {
        const allowed = channels.filter(
          (c) => !isLocked(c.sourceId) && !isHiddenAdult(c),
        );
        const preferred = pickPreferredLiveChannel(allowed, 'all');
        if (preferred && preferred.id !== activeChannel?.id) {
          setActiveChannel(preferred);
        }
      }
      return;
    }
    if (isLocked(selectedSourceId)) {
      if (activeChannel) setActiveChannel(null);
      return;
    }
    const matching = channels.filter(
      (c) => c.sourceId === selectedSourceId && !isHiddenAdult(c),
    );
    const needsSourceRestore =
      !activeChannel ||
      activeChannel.sourceId !== selectedSourceId ||
      (activeTab === 'live' && !isLiveChannelItem(activeChannel));
    if (matching.length > 0 && needsSourceRestore) {
      const preferred = pickPreferredLiveChannel(matching, selectedSourceId);
      if (preferred && preferred.id !== activeChannel?.id) {
        setActiveChannel(preferred);
      }
    }
  }, [
    activeChannel,
    activeTab,
    channels,
    pickPreferredLiveChannel,
    selectedSourceId,
    settings.hideAdultContent,
    sources,
    unlockedSourceIds,
  ]);

  const upsertProgramsForEpgSource = useCallback(
    (epgSourceId: string, incoming: EpgProgram[]) => {
      const cutoff = Date.now() - 4 * 60 * 60 * 1000;
      const freshIncoming = incoming.filter((p) => p.stopMs >= cutoff).slice(0, 18000);
      setEpgPrograms((prev) => {
        const others = prev.filter(
          (p) => (p.epgSourceId || 'default') !== epgSourceId && p.stopMs >= cutoff,
        );
        const combined = [...others, ...freshIncoming];
        return combined.slice(0, 36000);
      });
    },
    [],
  );

  const buildEpgChannelHints = useCallback((extraChannels?: Channel[]): string[] => {
    const hints = new Set<string>();
    const pool = extraChannels && extraChannels.length > 0
      ? [...extraChannels, ...channelsRef.current]
      : channelsRef.current;
    for (const ch of pool) {
      if (ch.contentType === 'vod' || ch.contentType === 'series') continue;
      if (ch.tvgId) hints.add(ch.tvgId);
      if (ch.tvgName) hints.add(ch.tvgName);
      if (ch.name) hints.add(ch.name);
      if (hints.size >= 3500) break;
    }
    return Array.from(hints);
  }, []);

  // Fetch XMLTV EPG for a specific EpgSource without overwriting other EPG sources
  const fetchEpgForSource = useCallback(
    async (source: EpgSource, force = true, hintChannels?: Channel[]) => {
      const cleanUrl = (source.url || '').trim();
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return;
      const now = Date.now();
      if (inFlightEpgIdsRef.current.has(source.id)) return;
      const lastAt = lastEpgFetchBySourceRef.current.get(source.id) || 0;
      if (!force && now - lastAt < 10 * 60 * 1000) {
        return;
      }

      inFlightEpgIdsRef.current.add(source.id);
      setIsLoadingEpg(true);
      try {
        const channelHints = buildEpgChannelHints(hintChannels);
        const res = await fetch('/api/iptv/fetch-epg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: cleanUrl, channelHints }),
        });
        const data = (await res.json()) as { programs?: EpgProgram[]; error?: string };
        if (!res.ok) throw new Error(data.error || 'Dohvaćanje XMLTV EPG-a nije uspjelo.');

        const tagged: EpgProgram[] = (data.programs || []).map((p, idx) => ({
          ...p,
          id: `${source.id}_${idx}_${p.startMs}`,
          epgSourceId: source.id,
          epgSourceName: source.name,
        }));
        upsertProgramsForEpgSource(source.id, tagged);
        lastEpgFetchBySourceRef.current.set(source.id, Date.now());

        setEpgSources((prev) =>
          prev.map((item) =>
            item.id === source.id
              ? {
                  ...item,
                  programCount: tagged.length,
                  lastFetchedIso: new Date().toISOString(),
                  errorMsg: undefined,
                }
              : item,
          ),
        );
        if (source.isPrimary) {
          setSettings((prev) =>
            prev.defaultEpgUrl === cleanUrl ? prev : { ...prev, defaultEpgUrl: cleanUrl },
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Dohvaćanje EPG-a nije uspjelo.';
        setEpgSources((prev) =>
          prev.map((item) => (item.id === source.id ? { ...item, errorMsg: msg } : item)),
        );
        throw err;
      } finally {
        inFlightEpgIdsRef.current.delete(source.id);
        if (inFlightEpgIdsRef.current.size === 0) {
          setIsLoadingEpg(false);
        }
      }
    },
    [buildEpgChannelHints, upsertProgramsForEpgSource],
  );

  // Ensure the playlist's xmltv.php?...&type=xml_plus stays registered as the primary EPG source
  const ensurePlaylistPrimaryEpg = useCallback(
    async (
      epgUrl: string,
      playlistName: string,
      playlistSourceId: string,
      force = false,
      hintChannels?: Channel[],
    ) => {
      const cleanUrl = epgUrl.trim();
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return;

      const currentList = epgSourcesRef.current;
      const existing = currentList.find(
        (s) =>
          s.playlistSourceId === playlistSourceId ||
          (s.kind === 'playlist_primary' && s.url === cleanUrl) ||
          s.url === cleanUrl,
      );

      const userHasCustomPrimary = currentList.some(
        (s) => s.isPrimary && s.kind !== 'playlist_primary',
      );
      const shouldBePrimary = existing ? existing.isPrimary || !userHasCustomPrimary : !userHasCustomPrimary;

      let targetSource: EpgSource;
      if (existing) {
        targetSource = {
          ...existing,
          url: cleanUrl,
          name:
            existing.kind === 'playlist_primary'
              ? `Primarni EPG (${playlistName})`
              : existing.name,
          kind: existing.kind === 'url' ? existing.kind : 'playlist_primary',
          playlistSourceId,
          isPrimary: shouldBePrimary,
          enabled: existing.enabled,
        };
        setEpgSources((prev) =>
          prev.map((s) => {
            if (s.id === existing.id) return targetSource;
            return shouldBePrimary ? { ...s, isPrimary: false } : s;
          }),
        );
      } else {
        targetSource = {
          id: `epg_primary_${playlistSourceId}`,
          name: `Primarni EPG (${playlistName})`,
          url: cleanUrl,
          kind: 'playlist_primary',
          isPrimary: shouldBePrimary,
          enabled: true,
          programCount: 0,
          playlistSourceId,
        };
        setEpgSources((prev) => [
          ...(shouldBePrimary ? prev.map((s) => ({ ...s, isPrimary: false })) : prev),
          targetSource,
        ]);
      }

      if (shouldBePrimary) {
        setSettings((prev) =>
          prev.defaultEpgUrl === cleanUrl ? prev : { ...prev, defaultEpgUrl: cleanUrl },
        );
      }

      if (targetSource.enabled) {
        await fetchEpgForSource(targetSource, force, hintChannels);
      }
    },
    [fetchEpgForSource],
  );

  const handleAddEpgUrl = useCallback(
    async (url: string, customName?: string) => {
      const cleanUrl = url.trim();
      if (!cleanUrl) return;
      const existing = epgSourcesRef.current.find((s) => s.url === cleanUrl);
      if (existing) {
        await fetchEpgForSource(existing, true);
        return;
      }

      let fallbackName = 'Dodatni EPG';
      try {
        const host = new URL(cleanUrl).hostname.replace(/^www\./, '');
        fallbackName = `EPG · ${host}`;
      } catch {
        // ignore URL parse error; server validates
      }

      const hasPrimary = epgSourcesRef.current.some((s) => s.isPrimary);
      const newSource: EpgSource = {
        id: `epg_url_${Date.now()}`,
        name: customName?.trim() || fallbackName,
        url: cleanUrl,
        kind: 'url',
        isPrimary: !hasPrimary,
        enabled: true,
        programCount: 0,
      };
      setEpgSources((prev) => [...prev, newSource]);
      await fetchEpgForSource(newSource, true);
    },
    [fetchEpgForSource],
  );

  const handleRefreshEpgSource = useCallback(
    async (epgSourceId: string) => {
      const target = epgSourcesRef.current.find((s) => s.id === epgSourceId);
      if (!target || !target.url) return;
      await fetchEpgForSource(target, true);
    },
    [fetchEpgForSource],
  );

  const handleRefreshAllEpgSources = useCallback(async () => {
    const urlSources = epgSourcesRef.current.filter((s) => s.enabled && Boolean(s.url));
    if (urlSources.length === 0 && settingsRef.current.defaultEpgUrl) {
      await handleAddEpgUrl(settingsRef.current.defaultEpgUrl, 'Primarni EPG');
      return;
    }
    await Promise.allSettled(urlSources.map((src) => fetchEpgForSource(src, true)));
  }, [fetchEpgForSource, handleAddEpgUrl]);

  const handleToggleEpgSource = useCallback(
    (epgSourceId: string) => {
      const current = epgSourcesRef.current.find((s) => s.id === epgSourceId);
      if (!current) return;
      const nextEnabled = !current.enabled;

      setEpgSources((prev) =>
        prev.map((s) => (s.id === epgSourceId ? { ...s, enabled: nextEnabled } : s)),
      );

      if (nextEnabled && current.url && current.programCount === 0) {
        fetchEpgForSource({ ...current, enabled: true }, false).catch(() => {});
      }
    },
    [fetchEpgForSource],
  );

  const handleSetPrimaryEpgSource = useCallback((epgSourceId: string) => {
    setEpgSources((prev) =>
      prev.map((s) => ({
        ...s,
        isPrimary: s.id === epgSourceId,
        enabled: s.id === epgSourceId ? true : s.enabled,
      })),
    );
    const chosen = epgSourcesRef.current.find((s) => s.id === epgSourceId);
    if (chosen?.url) {
      setSettings((prev) => ({ ...prev, defaultEpgUrl: chosen.url! }));
    }
  }, []);

  const handleDeleteEpgSource = useCallback((epgSourceId: string) => {
    setEpgSources((prev) => {
      const remaining = prev.filter((s) => s.id !== epgSourceId);
      if (remaining.length > 0 && !remaining.some((s) => s.isPrimary)) {
        const preferred =
          remaining.find((s) => s.kind === 'playlist_primary') || remaining[0];
        return remaining.map((s) => ({ ...s, isPrimary: s.id === preferred.id }));
      }
      return remaining;
    });
    setEpgPrograms((prev) => prev.filter((p) => (p.epgSourceId || 'default') !== epgSourceId));
  }, []);

  const handleRunSmartEpg = useCallback(
    async (
      overrideChannels?: Channel[],
      forceRefresh = false,
    ): Promise<{
      matchedChannels: number;
      totalChannels: number;
      programCount: number;
      sourcesSucceeded: number;
    } | null> => {
      const pool = (overrideChannels && overrideChannels.length > 0
        ? overrideChannels
        : channelsRef.current
      ).filter((c) => c.contentType !== 'vod' && c.contentType !== 'series');

      if (pool.length === 0) {
        if (forceRefresh) {
          throw new Error('Najprije učitajte barem jednu TV listu s kanalima uživo.');
        }
        return null;
      }
      if (smartEpgInFlightRef.current) return null;

      smartEpgInFlightRef.current = true;
      setIsLoadingEpg(true);
      const smartId = 'epg_smart_auto';
      const smartName = 'Pametni Auto-EPG (75+ izvora)';

      try {
        const res = await fetch('/api/iptv/smart-epg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channels: pool.slice(0, 6000).map((c) => ({
              id: c.id,
              name: c.name,
              tvgId: c.tvgId,
              tvgName: c.tvgName,
              group: c.group,
            })),
            forceRefresh,
          }),
        });
        const data = await readJsonSafe<{
          programs?: EpgProgram[];
          matchedChannels?: number;
          totalChannels?: number;
          sourcesSucceeded?: number;
          error?: string;
        }>(res, 'Pametni Auto-EPG nije uspio.');
        if (!res.ok) throw new Error(data.error || 'Pametni Auto-EPG nije uspio.');

        const tagged: EpgProgram[] = (data.programs || []).map((p, idx) => ({
          ...p,
          id: `${smartId}_${idx}_${p.startMs}`,
          epgSourceId: smartId,
          epgSourceName: smartName,
        }));

        upsertProgramsForEpgSource(smartId, tagged);

        setEpgSources((prev) => {
          const existing = prev.find((s) => s.id === smartId);
          const hasPrimary = prev.some((s) => s.isPrimary);
          const nextEntry: EpgSource = {
            id: smartId,
            name: smartName,
            kind: 'smart_auto',
            isPrimary: existing ? existing.isPrimary : !hasPrimary,
            enabled: true,
            programCount: tagged.length,
            lastFetchedIso: new Date().toISOString(),
            errorMsg: undefined,
          };
          if (existing) {
            return prev.map((s) => (s.id === smartId ? nextEntry : s));
          }
          return [...prev, nextEntry];
        });

        return {
          matchedChannels: data.matchedChannels ?? 0,
          totalChannels: data.totalChannels ?? pool.length,
          programCount: tagged.length,
          sourcesSucceeded: data.sourcesSucceeded ?? 0,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Pametni Auto-EPG nije uspio.';
        setEpgSources((prev) =>
          prev.map((s) => (s.id === smartId ? { ...s, errorMsg: msg } : s)),
        );
        if (forceRefresh) throw err;
        return null;
      } finally {
        smartEpgInFlightRef.current = false;
        if (inFlightEpgIdsRef.current.size === 0) {
          setIsLoadingEpg(false);
        }
      }
    },
    [upsertProgramsForEpgSource],
  );

  const refreshSingleSource = useCallback(
    async (source: PlaylistSource, skipEpg = false): Promise<RefreshSingleResult> => {
      if (source.sourceType === 'm3u_url' && source.url) {
        const res = await fetch('/api/iptv/fetch-m3u', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: source.url, sourceId: source.id }),
        });
        const data = await readJsonSafe<{
          channels?: Channel[];
          detectedEpgUrl?: string;
          accountInfo?: PortalAccountInfo;
          error?: string;
        }>(res, 'M3U osvježavanje neuspješno.');
        if (!res.ok) throw new Error(data.error || 'M3U osvježavanje neuspješno.');
        const fetched = data.channels || [];
        const resolvedEpgUrl = data.detectedEpgUrl || source.epgUrl || undefined;
        if (!skipEpg && resolvedEpgUrl && /^https?:\/\//i.test(resolvedEpgUrl)) {
          ensurePlaylistPrimaryEpg(
            resolvedEpgUrl,
            source.name,
            source.id,
            false,
            fetched,
          ).catch(() => {});
        }
        return {
          channels: fetched,
          detectedEpgUrl: resolvedEpgUrl,
          accountInfo: data.accountInfo,
        };
      }

      if (source.sourceType === 'xtream' && source.url && source.username && source.password) {
        const res = await fetch('/api/iptv/xtream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serverUrl: source.url,
            username: source.username,
            password: source.password,
            sourceId: source.id,
          }),
        });
        const data = await readJsonSafe<{
          channels?: Channel[];
          epgUrl?: string;
          accountInfo?: PortalAccountInfo;
          error?: string;
        }>(res, 'Xtream osvježavanje neuspješno.');
        if (!res.ok) throw new Error(data.error || 'Xtream osvježavanje neuspješno.');
        const fetched = data.channels || [];
        const resolvedEpgUrl = data.epgUrl || source.epgUrl || undefined;
        if (!skipEpg && resolvedEpgUrl && /^https?:\/\//i.test(resolvedEpgUrl)) {
          ensurePlaylistPrimaryEpg(
            resolvedEpgUrl,
            source.name,
            source.id,
            false,
            fetched,
          ).catch(() => {});
        }
        return {
          channels: fetched,
          detectedEpgUrl: resolvedEpgUrl,
          accountInfo: data.accountInfo,
        };
      }

      if (source.sourceType === 'stalker' && source.url && source.macAddress) {
        const res = await fetch('/api/iptv/stalker', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            portalUrl: source.url,
            macAddress: source.macAddress,
            sourceId: source.id,
          }),
        });
        const data = await readJsonSafe<{
          channels?: Channel[];
          epgPrograms?: EpgProgram[];
          accountInfo?: PortalAccountInfo;
          error?: string;
        }>(res, 'Spajanje na Stalker Portal nije uspjelo.');
        if (!res.ok) throw new Error(data.error || 'Stalker osvježavanje neuspješno.');
        const stalkerEpg = data.epgPrograms || [];
        if (stalkerEpg.length > 0) {
          const stEpgId = `epg_stalker_${source.id}`;
          const stEpgName = `Stalker EPG (${source.name})`;
          const existingSt = epgSourcesRef.current.find((e) => e.id === stEpgId);
          const isEnabled = existingSt ? existingSt.enabled : true;
          const tagged: EpgProgram[] = stalkerEpg.map((p, idx) => ({
            ...p,
            id: `${stEpgId}_${idx}_${p.startMs}`,
            epgSourceId: stEpgId,
            epgSourceName: stEpgName,
          }));
          setEpgSources((prev) => {
            const hasPrimary = prev.some((e) => e.isPrimary);
            const found = prev.find((e) => e.id === stEpgId);
            if (found) {
              return prev.map((e) =>
                e.id === stEpgId
                  ? {
                      ...e,
                      name: stEpgName,
                      programCount: tagged.length,
                      lastFetchedIso: new Date().toISOString(),
                      errorMsg: undefined,
                    }
                  : e,
              );
            }
            return [
              ...prev,
              {
                id: stEpgId,
                name: stEpgName,
                kind: 'playlist_primary',
                isPrimary: !hasPrimary,
                enabled: isEnabled,
                programCount: tagged.length,
                lastFetchedIso: new Date().toISOString(),
                playlistSourceId: source.id,
              },
            ];
          });
          if (isEnabled) {
            upsertProgramsForEpgSource(stEpgId, tagged);
          }
        }
        return {
          channels: data.channels || [],
          accountInfo: data.accountInfo,
        };
      }

      return { channels: [] };
    },
    [ensurePlaylistPrimaryEpg, upsertProgramsForEpgSource],
  );

  const runRefreshSources = useCallback(
    async (onlyAutoRefreshSources: boolean, targetSourceId?: string) => {
      if (isRefreshingRef.current) return;
      const currentSources = sourcesRef.current;
      if (currentSources.length === 0) return;

      isRefreshingRef.current = true;
      setIsRefreshing(true);
      try {
        const updatedSources: PlaylistSource[] = [];
        const refreshedSourceIds = new Set<string>();
        const mergedChannels: Channel[] = [];
        let primaryEpgCandidate: { url: string; name: string; id: string } | null = null;

        for (const src of currentSources) {
          if (targetSourceId && src.id !== targetSourceId) {
            updatedSources.push(src);
            continue;
          }

          if (src.sourceType === 'm3u_file') {
            updatedSources.push(src);
            if ((!onlyAutoRefreshSources || targetSourceId === src.id) && src.rawM3uContent) {
              const parsed = parseM3uClient(src.rawM3uContent, src.id);
              mergedChannels.push(...parsed.channels);
              refreshedSourceIds.add(src.id);
              loadedSourceIdsRef.current.add(src.id);
              const epgUrl = src.epgUrl || parsed.detectedEpgUrl;
              if (!primaryEpgCandidate && epgUrl && /^https?:\/\//i.test(epgUrl)) {
                primaryEpgCandidate = { url: epgUrl, name: src.name, id: src.id };
              }
            }
            continue;
          }

          if (onlyAutoRefreshSources && !src.autoRefresh && !targetSourceId) {
            updatedSources.push(src);
            continue;
          }

          try {
            const result = await refreshSingleSource(src, true);
            mergedChannels.push(...result.channels);
            refreshedSourceIds.add(src.id);
            loadedSourceIdsRef.current.add(src.id);
            const nextEpg = result.detectedEpgUrl || src.epgUrl;
            if (!primaryEpgCandidate && nextEpg && /^https?:\/\//i.test(nextEpg)) {
              primaryEpgCandidate = { url: nextEpg, name: src.name, id: src.id };
            }
            updatedSources.push({
              ...src,
              epgUrl: nextEpg,
              channelCount: result.channels.length,
              lastRefreshedIso: new Date().toISOString(),
              expDateIso: result.accountInfo?.expDateIso ?? src.expDateIso,
              maxConnections: result.accountInfo?.maxConnections ?? src.maxConnections,
              activeConnections: result.accountInfo?.activeConnections ?? src.activeConnections,
              accountStatus: result.accountInfo?.accountStatus ?? src.accountStatus,
            });
          } catch {
            updatedSources.push(src);
          }
        }

        if (refreshedSourceIds.size > 0) {
          setChannels((prev) => [
            ...prev.filter((c) => !refreshedSourceIds.has(c.sourceId)),
            ...mergedChannels,
          ]);
        }
        setSources(updatedSources);

        if (primaryEpgCandidate) {
          await ensurePlaylistPrimaryEpg(
            primaryEpgCandidate.url,
            primaryEpgCandidate.name,
            primaryEpgCandidate.id,
            !onlyAutoRefreshSources,
            mergedChannels,
          ).catch(() => {});
        }
        // Also refresh any additional enabled URL EPG sources so multi-source EPG stays fresh
        const extraEpgSources = epgSourcesRef.current.filter(
          (s) =>
            s.enabled &&
            Boolean(s.url) &&
            /^https?:\/\//i.test(s.url!) &&
            s.url !== primaryEpgCandidate?.url,
        );
        if (extraEpgSources.length > 0) {
          await Promise.allSettled(
            extraEpgSources.map((s) =>
              fetchEpgForSource(s, !onlyAutoRefreshSources, mergedChannels),
            ),
          );
        }
        setLastGlobalRefreshIso(new Date().toISOString());
      } finally {
        isRefreshingRef.current = false;
        setIsRefreshing(false);
      }
    },
    [ensurePlaylistPrimaryEpg, fetchEpgForSource, refreshSingleSource],
  );

  const handleRefreshAllSources = useCallback(() => {
    const activeSid = selectedSourceIdRef.current;
    if (activeSid && activeSid !== 'all') {
      return runRefreshSources(false, activeSid);
    }
    return runRefreshSources(false);
  }, [runRefreshSources]);

  const handleSelectSource = useCallback(
    (sourceId: string) => {
      setSelectedSourceId(sourceId);
      if (sourceId === 'all') return;

      const target = sourcesRef.current.find((s) => s.id === sourceId);
      if (!target) return;

      const currentlyLocked = Boolean(
        target.isLocked && !unlockedSourceIdsRef.current.includes(sourceId),
      );
      if (currentlyLocked) {
        setActiveChannel(null);
        return;
      }

      const existingForSource = channelsRef.current.filter((c) => c.sourceId === sourceId);
      if (existingForSource.length > 0) {
        const preferred = pickPreferredLiveChannel(existingForSource, sourceId);
        setActiveChannel(preferred || existingForSource[0]);
      } else {
        setActiveChannel(null);
      }

      if (target.sourceType === 'm3u_file') {
        if (existingForSource.length === 0 && target.rawM3uContent) {
          const parsed = parseM3uClient(target.rawM3uContent, target.id);
          setChannels((prev) => [
            ...prev.filter((c) => c.sourceId !== target.id),
            ...parsed.channels,
          ]);
          if (parsed.channels[0]) setActiveChannel(parsed.channels[0]);
          loadedSourceIdsRef.current.add(target.id);
        }
        if (target.epgUrl) {
          ensurePlaylistPrimaryEpg(target.epgUrl, target.name, target.id, false).catch(() => {});
        }
        return;
      }

      // Only load this specific Stalker / Xtream / M3U source when selected if not loaded in this session
      if (!loadedSourceIdsRef.current.has(sourceId) || existingForSource.length === 0) {
        runRefreshSources(false, sourceId).catch(() => {});
      } else if (target.epgUrl) {
        ensurePlaylistPrimaryEpg(target.epgUrl, target.name, target.id, false).catch(() => {});
      }
    },
    [ensurePlaylistPrimaryEpg, runRefreshSources],
  );

  // Playlist PIN Management handlers
  const handleSetPlaylistPin = useCallback(
    async (newPin: string, currentPin?: string) => {
      const existing = playlistPinConfigRef.current;
      if (existing) {
        const ok = await verifyPlaylistPin(currentPin || '', existing);
        if (!ok) {
          throw new Error('Trenutni PIN nije točan.');
        }
      }
      const nextConfig = await hashPlaylistPin(newPin);
      setPlaylistPinConfig(nextConfig);
    },
    [],
  );

  const handleRemovePlaylistPin = useCallback(async (currentPin: string) => {
    const existing = playlistPinConfigRef.current;
    if (!existing) return;
    const ok = await verifyPlaylistPin(currentPin, existing);
    if (!ok) {
      throw new Error('Uneseni PIN nije točan.');
    }
    setPlaylistPinConfig(null);
    setSources((prev) => prev.map((s) => (s.isLocked ? { ...s, isLocked: false } : s)));
    setUnlockedSourceIds([]);
  }, []);

  const handleLockSourceWithPin = useCallback(
    async (sourceId: string, newPinIfNeeded?: string) => {
      if (!playlistPinConfigRef.current) {
        if (!newPinIfNeeded || newPinIfNeeded.trim().length < 4) {
          throw new Error('Postavite PIN od najmanje 4 znaka za zaključavanje liste.');
        }
        const cfg = await hashPlaylistPin(newPinIfNeeded);
        setPlaylistPinConfig(cfg);
      }
      setSources((prev) =>
        prev.map((s) => (s.id === sourceId ? { ...s, isLocked: true } : s)),
      );
      setUnlockedSourceIds((prev) => prev.filter((id) => id !== sourceId));
      setActiveChannel((prev) => (prev && prev.sourceId === sourceId ? null : prev));
    },
    [],
  );

  const handleRemoveSourceLock = useCallback(async (sourceId: string, pin: string) => {
    const cfg = playlistPinConfigRef.current;
    if (cfg) {
      const ok = await verifyPlaylistPin(pin, cfg);
      if (!ok) {
        throw new Error('Neispravan PIN za otključavanje liste.');
      }
    }
    setSources((prev) =>
      prev.map((s) => (s.id === sourceId ? { ...s, isLocked: false } : s)),
    );
    setUnlockedSourceIds((prev) => prev.filter((id) => id !== sourceId));
  }, []);

  const handleUnlockSourceSession = useCallback(
    async (sourceId: string, pin: string): Promise<boolean> => {
      const cfg = playlistPinConfigRef.current;
      if (!cfg) {
        setUnlockedSourceIds((prev) => (prev.includes(sourceId) ? prev : [...prev, sourceId]));
        return true;
      }
      const ok = await verifyPlaylistPin(pin, cfg);
      if (!ok) return false;

      setUnlockedSourceIds((prev) => (prev.includes(sourceId) ? prev : [...prev, sourceId]));
      const target = sourcesRef.current.find((s) => s.id === sourceId);
      if (target) {
        const existing = channelsRef.current.filter((c) => c.sourceId === sourceId);
        if (existing.length > 0) {
          setActiveChannel(pickPreferredLiveChannel(existing, sourceId) || existing[0]);
          if (target.epgUrl && /^https?:\/\//i.test(target.epgUrl)) {
            ensurePlaylistPrimaryEpg(target.epgUrl, target.name, target.id, false, existing).catch(
              () => {},
            );
          }
        } else if (target.sourceType !== 'm3u_file') {
          runRefreshSources(false, sourceId).catch(() => {});
        }
      }
      return true;
    },
    [ensurePlaylistPrimaryEpg, runRefreshSources],
  );

  const handleLockSourceSession = useCallback((sourceId: string) => {
    setUnlockedSourceIds((prev) => prev.filter((id) => id !== sourceId));
    setActiveChannel((prev) => (prev && prev.sourceId === sourceId ? null : prev));
  }, []);

  // Auto-refresh at most once on startup (only the active selected source if stale > 15 min)
  useEffect(() => {
    if (hasAutoRefreshedOnStartRef.current) return;
    if (!settings.autoRefreshOnStart) return;
    const currentSources = sourcesRef.current;
    if (currentSources.length === 0) return;

    hasAutoRefreshedOnStartRef.current = true;
    const fifteenMinAgo = Date.now() - 15 * 60 * 1000;
    const activeSid = selectedSourceIdRef.current;
    const target =
      activeSid && activeSid !== 'all'
        ? currentSources.find((s) => s.id === activeSid)
        : undefined;

    if (target) {
      if (target.sourceType === 'm3u_file' || !target.autoRefresh) return;
      const ts = target.lastRefreshedIso ? Date.parse(target.lastRefreshedIso) : NaN;
      if (Number.isNaN(ts) || ts < fifteenMinAgo) {
        runRefreshSources(true, target.id).catch(() => {});
      }
      return;
    }

    const needsRefresh = currentSources.some((s) => {
      if (s.sourceType === 'm3u_file' || !s.autoRefresh) return false;
      if (!s.lastRefreshedIso) return true;
      const ts = Date.parse(s.lastRefreshedIso);
      return Number.isNaN(ts) || ts < fifteenMinAgo;
    });
    if (needsRefresh) {
      runRefreshSources(true).catch(() => {});
    }
  }, [runRefreshSources, settings.autoRefreshOnStart]);

  // Hydrate enabled EPG sources once per session on startup so full XMLTV guide is available
  useEffect(() => {
    if (hasHydratedEpgOnStartRef.current) return;
    const enabledUrlSources = epgSourcesRef.current.filter(
      (s) => s.enabled && s.url && /^https?:\/\//i.test(s.url),
    );
    if (enabledUrlSources.length === 0) return;

    const fifteenMinAgo = Date.now() - 15 * 60 * 1000;
    const needsHydrate =
      epgPrograms.length < 1000 ||
      enabledUrlSources.some((s) => {
        if (!s.lastFetchedIso) return true;
        const ts = Date.parse(s.lastFetchedIso);
        return Number.isNaN(ts) || ts < fifteenMinAgo;
      });
    if (!needsHydrate) {
      hasHydratedEpgOnStartRef.current = true;
      return;
    }

    hasHydratedEpgOnStartRef.current = true;
    const timer = window.setTimeout(() => {
      Promise.allSettled(
        enabledUrlSources.map((s) => fetchEpgForSource(s, true)),
      ).catch(() => {});
    }, 600);
    return () => window.clearTimeout(timer);
  }, [epgPrograms.length, fetchEpgForSource]);

  // Automatically index Live TV channels & pull Smart Auto-EPG when EPG coverage is missing or low
  useEffect(() => {
    const liveChannels = channels.filter(
      (c) => c.contentType !== 'vod' && c.contentType !== 'series',
    );
    if (liveChannels.length === 0) return;
    // Skip auto-EPG on the built-in public demo playlist
    if (liveChannels.every((c) => c.sourceId === 'public_test_hls')) return;

    const sig = `${liveChannels.length}_${liveChannels[0]?.id || ''}_${liveChannels[liveChannels.length - 1]?.id || ''}`;
    if (lastAutoSmartEpgKeyRef.current === sig) return;

    const timer = window.setTimeout(() => {
      if (smartEpgInFlightRef.current || inFlightEpgIdsRef.current.size > 0) return;

      const sample = liveChannels.slice(0, 120);
      const idx = buildEpgIndex(epgProgramsRef.current, epgSourcesRef.current);
      const nowMs = Date.now();
      let matchedSample = 0;
      for (const ch of sample) {
        const best = selectBestEpgForChannel(ch, idx, nowMs);
        if (best.programs.length > 0) matchedSample += 1;
      }
      const coverage = sample.length > 0 ? matchedSample / sample.length : 0;

      lastAutoSmartEpgKeyRef.current = sig;
      if (coverage < 0.25) {
        handleRunSmartEpg(liveChannels, false).catch(() => {});
      }
    }, 2400);

    return () => window.clearTimeout(timer);
  }, [channels, handleRunSmartEpg]);

  // Firebase initialization & connection validation
  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (firebaseUser) {
        const userRef = doc(db, 'users', firebaseUser.uid);
        try {
          const snap = await getDoc(userRef);
          if (!snap.exists()) {
            await setDoc(userRef, {
              ownerId: firebaseUser.uid,
              email: firebaseUser.email || 'user@example.com',
              displayName: firebaseUser.displayName || 'TV Box Korisnik',
              autoRefreshOnStart: settingsRef.current.autoRefreshOnStart,
              preferredFormat:
                settingsRef.current.preferredFormat === 'dash' ||
                settingsRef.current.preferredFormat === 'rtsp'
                  ? 'auto'
                  : settingsRef.current.preferredFormat,
              playerEngine: settingsRef.current.playerEngine,
              defaultEpgUrl: settingsRef.current.defaultEpgUrl,
              activeDeviceName: settingsRef.current.activeDeviceName,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            const data = snap.data();
            setSettings((prev) => ({
              ...prev,
              autoRefreshOnStart:
                typeof data.autoRefreshOnStart === 'boolean'
                  ? data.autoRefreshOnStart
                  : prev.autoRefreshOnStart,
              preferredFormat: data.preferredFormat || prev.preferredFormat,
              playerEngine: data.playerEngine || prev.playerEngine,
              defaultEpgUrl: data.defaultEpgUrl ?? prev.defaultEpgUrl,
              activeDeviceName: data.activeDeviceName || prev.activeDeviceName,
            }));
          }
          setCloudSyncStatus('Povezano s Cloud računom.');
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `users/${firebaseUser.uid}`);
        }
      }
    });
    return () => unsub();
  }, []);

  // Real-time Firestore listeners (only when authReady && user)
  useEffect(() => {
    if (!authReady || !user) {
      setCloudBackups([]);
      return;
    }

    const playlistsPath = `users/${user.uid}/playlists`;
    const unsubPlaylists = onSnapshot(
      collection(db, playlistsPath),
      (snap) => {
        if (snap.empty) return;
        const cloudSources: PlaylistSource[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id),
            name: String(data.name),
            sourceType: data.sourceType,
            url: data.url,
            username: data.username,
            macAddress: data.macAddress,
            epgUrl: data.epgUrl,
            autoRefresh: Boolean(data.autoRefresh),
            channelCount: Number(data.channelCount || 0),
            lastRefreshedIso: data.lastRefreshedIso,
          };
        });
        setSources((prev) => {
          const map = new Map(prev.map((s) => [s.id, s]));
          for (const cs of cloudSources) {
            const existing = map.get(cs.id);
            map.set(cs.id, {
              ...existing,
              ...cs,
              epgUrl: cs.epgUrl || existing?.epgUrl,
            });
          }
          return Array.from(map.values());
        });
      },
      (error) => handleFirestoreError(error, OperationType.LIST, playlistsPath),
    );

    const backupsPath = `users/${user.uid}/backups`;
    const unsubBackups = onSnapshot(
      query(collection(db, backupsPath), orderBy('createdAt', 'desc')),
      (snap) => {
        setCloudBackups(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: String(data.id),
              label: String(data.label),
              isEncrypted: Boolean(data.isEncrypted),
              algorithm: data.algorithm,
              salt: data.salt,
              iv: data.iv,
              cipherPayload: String(data.cipherPayload),
              deviceName: String(data.deviceName || 'Uređaj'),
              itemCount: Number(data.itemCount || 0),
              createdIso: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
            };
          }),
        );
      },
      (error) => handleFirestoreError(error, OperationType.LIST, backupsPath),
    );

    const vaultPath = `users/${user.uid}/vaultKeys`;
    const unsubVault = onSnapshot(
      collection(db, vaultPath),
      async (snap) => {
        if (snap.empty) return;
        const loaded: VaultKeyEntry[] = [];
        for (const d of snap.docs) {
          const data = d.data();
          let secretValue: string | undefined;
          if (unlockedPin) {
            try {
              secretValue = await decryptTextAesGcm(
                String(data.wrappedSecret),
                String(data.salt),
                String(data.iv),
                unlockedPin,
              );
            } catch {
              secretValue = undefined;
            }
          }
          loaded.push({
            id: String(data.id),
            title: String(data.title),
            category: data.category,
            identifier: data.identifier,
            wrappedSecret: String(data.wrappedSecret),
            salt: String(data.salt),
            iv: String(data.iv),
            hint: data.hint,
            secretValue,
            updatedIso: data.updatedAt?.toDate?.()?.toISOString() || new Date().toISOString(),
          });
        }
        setVaultEntries((prev) => {
          const map = new Map(prev.map((e) => [e.id, e]));
          for (const item of loaded) map.set(item.id, item);
          return Array.from(map.values());
        });
      },
      (error) => handleFirestoreError(error, OperationType.LIST, vaultPath),
    );

    return () => {
      unsubPlaylists();
      unsubBackups();
      unsubVault();
    };
  }, [authReady, unlockedPin, user]);

  const syncSourceToFirestore = async (src: PlaylistSource) => {
    if (!user) return;
    const path = `users/${user.uid}/playlists/${src.id}`;
    try {
      const ref = doc(db, path);
      const snap = await getDoc(ref);
      const payload = {
        id: src.id,
        ownerId: user.uid,
        name: src.name.slice(0, 120),
        sourceType: src.sourceType,
        url: (src.url || '').slice(0, 1500),
        username: (src.username || '').slice(0, 120),
        macAddress: (src.macAddress || '').slice(0, 32),
        epgUrl: (src.epgUrl || '').slice(0, 1500),
        autoRefresh: src.autoRefresh,
        channelCount: src.channelCount,
        lastRefreshedIso: src.lastRefreshedIso || new Date().toISOString(),
      };
      if (!snap.exists()) {
        await setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          name: payload.name,
          url: payload.url,
          username: payload.username,
          macAddress: payload.macAddress,
          epgUrl: payload.epgUrl,
          autoRefresh: payload.autoRefresh,
          channelCount: payload.channelCount,
          lastRefreshedIso: payload.lastRefreshedIso,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  };

  const handleAddM3uUrl = useCallback(
    async (payload: {
      name: string;
      url: string;
      epgUrl?: string;
      autoRefresh: boolean;
      isLocked?: boolean;
    }) => {
      const id = `m3u_${Date.now()}`;
      const newSource: PlaylistSource = {
        id,
        name: payload.name,
        sourceType: 'm3u_url',
        url: payload.url,
        epgUrl: payload.epgUrl,
        autoRefresh: payload.autoRefresh,
        channelCount: 0,
        isLocked: Boolean(payload.isLocked && playlistPinConfigRef.current),
      };
      const result = await refreshSingleSource(newSource);
      const finalized: PlaylistSource = {
        ...newSource,
        epgUrl: newSource.epgUrl || result.detectedEpgUrl,
        channelCount: result.channels.length,
        lastRefreshedIso: new Date().toISOString(),
        expDateIso: result.accountInfo?.expDateIso,
        maxConnections: result.accountInfo?.maxConnections,
        activeConnections: result.accountInfo?.activeConnections,
        accountStatus: result.accountInfo?.accountStatus,
      };
      loadedSourceIdsRef.current.add(id);
      setSources((prev) => [...prev, finalized]);
      setChannels((prev) => [...prev, ...result.channels]);
      setSelectedSourceId(id);
      if (!finalized.isLocked && result.channels[0]) setActiveChannel(result.channels[0]);
      await syncSourceToFirestore(finalized);
    },
    [refreshSingleSource],
  );

  const handleUploadM3uFile = async (file: File, customName?: string) => {
    const text = await file.text();
    const id = `file_${Date.now()}`;
    const parsed = parseM3uClient(text, id);
    if (parsed.channels.length === 0) {
      throw new Error('U odabranoj .m3u datoteci nisu pronađeni važeći stream linkovi.');
    }
    const src: PlaylistSource = {
      id,
      name: customName || file.name.replace(/\.(m3u8?|txt)$/i, ''),
      sourceType: 'm3u_file',
      epgUrl: parsed.detectedEpgUrl || undefined,
      autoRefresh: false,
      channelCount: parsed.channels.length,
      lastRefreshedIso: new Date().toISOString(),
      rawM3uContent: text.slice(0, 400000),
    };
    loadedSourceIdsRef.current.add(id);
    setSources((prev) => [...prev, src]);
    setChannels((prev) => [...prev, ...parsed.channels]);
    setSelectedSourceId(id);
    setActiveChannel(parsed.channels[0]);
    if (parsed.detectedEpgUrl) {
      ensurePlaylistPrimaryEpg(parsed.detectedEpgUrl, src.name, id, true).catch(() => {});
    }
    await syncSourceToFirestore(src);
  };

  const handleAddXtream = useCallback(
    async (payload: {
      name: string;
      serverUrl: string;
      username: string;
      password: string;
      autoRefresh: boolean;
      isLocked?: boolean;
    }) => {
      const id = `xt_${Date.now()}`;
      const src: PlaylistSource = {
        id,
        name: payload.name,
        sourceType: 'xtream',
        url: payload.serverUrl,
        username: payload.username,
        password: payload.password,
        autoRefresh: payload.autoRefresh,
        channelCount: 0,
        isLocked: Boolean(payload.isLocked && playlistPinConfigRef.current),
      };
      const result = await refreshSingleSource(src);
      const finalized: PlaylistSource = {
        ...src,
        epgUrl: result.detectedEpgUrl,
        channelCount: result.channels.length,
        lastRefreshedIso: new Date().toISOString(),
        expDateIso: result.accountInfo?.expDateIso,
        maxConnections: result.accountInfo?.maxConnections,
        activeConnections: result.accountInfo?.activeConnections,
        accountStatus: result.accountInfo?.accountStatus,
      };
      loadedSourceIdsRef.current.add(id);
      setSources((prev) => [...prev, finalized]);
      setChannels((prev) => [...prev, ...result.channels]);
      setSelectedSourceId(id);
      if (!finalized.isLocked && result.channels[0]) setActiveChannel(result.channels[0]);
      await syncSourceToFirestore(finalized);
    },
    [refreshSingleSource],
  );

  const handleAddStalker = useCallback(
    async (payload: {
      name: string;
      portalUrl: string;
      macAddress: string;
      autoRefresh: boolean;
      isLocked?: boolean;
    }) => {
      const id = `st_${Date.now()}`;
      const src: PlaylistSource = {
        id,
        name: payload.name,
        sourceType: 'stalker',
        url: payload.portalUrl,
        macAddress: payload.macAddress.toUpperCase(),
        autoRefresh: payload.autoRefresh,
        channelCount: 0,
        isLocked: Boolean(payload.isLocked && playlistPinConfigRef.current),
      };
      const result = await refreshSingleSource(src);
      const finalized: PlaylistSource = {
        ...src,
        channelCount: result.channels.length,
        lastRefreshedIso: new Date().toISOString(),
        expDateIso: result.accountInfo?.expDateIso,
        maxConnections: result.accountInfo?.maxConnections,
        activeConnections: result.accountInfo?.activeConnections,
        accountStatus: result.accountInfo?.accountStatus,
      };
      loadedSourceIdsRef.current.add(id);
      setSources((prev) => [...prev, finalized]);
      setChannels((prev) => [...prev, ...result.channels]);
      setSelectedSourceId(id);
      if (!finalized.isLocked && result.channels[0]) setActiveChannel(result.channels[0]);
      await syncSourceToFirestore(finalized);
    },
    [refreshSingleSource],
  );

  const createWebImportSession = useCallback(async () => {
    const res = await fetch('/api/web-import/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        macAddress: deviceIdentity.macAddress,
        deviceKey: deviceIdentity.deviceKey,
      }),
    });
    const data = await readJsonSafe<WebImportSessionInfo & { error?: string }>(
      res,
      'Kreiranje web sesije nije uspjelo.',
    );
    if (!res.ok) throw new Error(data.error || 'Kreiranje web sesije nije uspjelo.');
    setWebImportNotice(null);
    setWebImportSession(data);
    return data;
  }, [deviceIdentity.deviceKey, deviceIdentity.macAddress]);

  const importQueuedPlaylistItem = useCallback(
    async (item: WebImportQueuedItem) => {
      if (item.sourceType === 'm3u_url' && item.url) {
        await handleAddM3uUrl({
          name: item.name,
          url: item.url,
          epgUrl: item.epgUrl,
          autoRefresh: true,
          isLocked: item.lockWithPin,
        });
      } else if (item.sourceType === 'm3u_file' && item.rawM3uContent) {
        const id = `webfile_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const parsed = parseM3uClient(item.rawM3uContent, id);
        if (parsed.channels.length === 0) {
          throw new Error('U zalijepljenoj M3U listi nisu pronađeni streamovi.');
        }
        const shouldLock = Boolean(item.lockWithPin && playlistPinConfigRef.current);
        const src: PlaylistSource = {
          id,
          name: item.name,
          sourceType: 'm3u_file',
          epgUrl: item.epgUrl || parsed.detectedEpgUrl || undefined,
          autoRefresh: false,
          channelCount: parsed.channels.length,
          lastRefreshedIso: new Date().toISOString(),
          rawM3uContent: item.rawM3uContent.slice(0, 400000),
          isLocked: shouldLock,
        };
        loadedSourceIdsRef.current.add(id);
        setSources((prev) => [...prev, src]);
        setChannels((prev) => [...prev, ...parsed.channels]);
        setSelectedSourceId(id);
        if (!shouldLock && parsed.channels[0]) setActiveChannel(parsed.channels[0]);
        if (src.epgUrl) {
          ensurePlaylistPrimaryEpg(src.epgUrl, src.name, id, true).catch(() => {});
        }
        await syncSourceToFirestore(src);
      } else if (
        item.sourceType === 'xtream' &&
        item.url &&
        item.username &&
        item.password
      ) {
        await handleAddXtream({
          name: item.name,
          serverUrl: item.url,
          username: item.username,
          password: item.password,
          autoRefresh: true,
          isLocked: item.lockWithPin,
        });
      } else if (item.sourceType === 'stalker' && item.url && item.macAddress) {
        await handleAddStalker({
          name: item.name,
          portalUrl: item.url,
          macAddress: item.macAddress,
          autoRefresh: true,
          isLocked: item.lockWithPin,
        });
      } else {
        throw new Error('Nepodržana ili nepotpuna lista.');
      }
    },
    [ensurePlaylistPrimaryEpg, handleAddM3uUrl, handleAddStalker, handleAddXtream],
  );

  const pollWebImportSession = useCallback(
    async (sessionOverride?: WebImportSessionInfo | null) => {
      const sess = sessionOverride ?? webImportSession;
      if (!sess || webImportPollInFlightRef.current) return 0;
      webImportPollInFlightRef.current = true;
      try {
        const res = await fetch(`/api/web-import/session/${encodeURIComponent(sess.code)}`, {
          headers: { 'x-session-token': sess.secretToken },
        });
        if (res.status === 404) {
          setWebImportSession(null);
          return 0;
        }
        if (!res.ok) return 0;
        const data = (await res.json()) as { items?: WebImportQueuedItem[] };
        const items = data.items || [];
        if (items.length === 0) return 0;

        const consumedIds: string[] = [];
        for (const item of items) {
          try {
            await importQueuedPlaylistItem(item);
            consumedIds.push(item.id);
            setWebImportNotice(`Uvezeno preko web sučelja: "${item.name}".`);
          } catch (err) {
            consumedIds.push(item.id);
            setWebImportNotice(
              `Greška pri uvozu "${item.name}": ${
                err instanceof Error ? err.message : 'Neuspješan uvoz.'
              }`,
            );
          }
        }

        if (consumedIds.length > 0) {
          await fetch(`/api/web-import/session/${encodeURIComponent(sess.code)}/consume`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-session-token': sess.secretToken,
            },
            body: JSON.stringify({ itemIds: consumedIds }),
          }).catch(() => {});
        }
        return consumedIds.length;
      } finally {
        webImportPollInFlightRef.current = false;
      }
    },
    [importQueuedPlaylistItem, webImportSession],
  );

  useEffect(() => {
    const onLanImport = (ev: Event) => {
      const customEv = ev as CustomEvent<WebImportQueuedItem>;
      const payload = customEv.detail;
      if (!payload || typeof payload !== 'object') return;
      setWebImportNotice(`Primljena lista "${payload.name || 'IPTV'}" putem Wi-Fi mreže, učitavanje...`);
      void importQueuedPlaylistItem(payload)
        .then(() => {
          setWebImportNotice(`Uvezeno preko lokalnog Wi-Fi sučelja: "${payload.name || 'IPTV'}".`);
        })
        .catch((err) => {
          setWebImportNotice(
            `Greška pri uvozu "${payload.name || 'IPTV'}": ${
              err instanceof Error ? err.message : 'Neuspješan uvoz.'
            }`,
          );
        });
    };
    window.addEventListener('wizard-lan-import', onLanImport);
    return () => window.removeEventListener('wizard-lan-import', onLanImport);
  }, [importQueuedPlaylistItem]);

  useEffect(() => {
    if (!webImportSession) {
      createWebImportSession().catch(() => {});
      const retryTimer = window.setInterval(() => {
        createWebImportSession().catch(() => {});
      }, 10000);
      return () => window.clearInterval(retryTimer);
    }
    const pollInterval = activeTab === 'sources' ? 3500 : 8000;
    const timer = window.setInterval(() => {
      if (Date.now() > webImportSession.expiresAt) {
        setWebImportSession(null);
        return;
      }
      pollWebImportSession(webImportSession).catch(() => {});
    }, pollInterval);
    return () => window.clearInterval(timer);
  }, [activeTab, createWebImportSession, pollWebImportSession, webImportSession]);

  const handleLoadTestStreams = () => {
    const { m3uText, xmltvText } = getPublicTestPlaylistAndEpg();
    const id = 'public_test_hls';
    const testEpgId = 'epg_public_test';
    const parsedM3u = parseM3uClient(m3uText, id);
    const parsedEpg = parseXmltvClient(xmltvText, testEpgId, 'Testni XMLTV');

    const testSource: PlaylistSource = {
      id,
      name: 'Javni Testni Streamovi (HLS & MP4)',
      sourceType: 'm3u_file',
      autoRefresh: false,
      channelCount: parsedM3u.channels.length,
      lastRefreshedIso: new Date().toISOString(),
      rawM3uContent: m3uText,
    };

    loadedSourceIdsRef.current.add(id);
    setSources((prev) => [
      ...prev.filter((s) => s.id !== id),
      testSource,
    ]);
    setChannels((prev) => [
      ...prev.filter((c) => c.sourceId !== id),
      ...parsedM3u.channels,
    ]);
    setSelectedSourceId(id);
    setEpgSources((prev) => {
      const hasPrimary = prev.some((s) => s.isPrimary);
      const nextItem: EpgSource = {
        id: testEpgId,
        name: 'Testni XMLTV',
        kind: 'file',
        isPrimary: !hasPrimary,
        enabled: true,
        programCount: parsedEpg.length,
        lastFetchedIso: new Date().toISOString(),
      };
      return [...prev.filter((s) => s.id !== testEpgId), nextItem];
    });
    upsertProgramsForEpgSource(testEpgId, parsedEpg);
    setActiveChannel(parsedM3u.channels[0]);
  };

  const handleUpdateSettings = async (partial: Partial<UserSettings>) => {
    const next = { ...settings, ...partial };
    setSettings(next);
    if (user) {
      const path = `users/${user.uid}`;
      const firestorePreferredFormat =
        next.preferredFormat === 'dash' || next.preferredFormat === 'rtsp'
          ? 'auto'
          : next.preferredFormat;
      try {
        await updateDoc(doc(db, path), {
          autoRefreshOnStart: next.autoRefreshOnStart,
          preferredFormat: firestorePreferredFormat,
          playerEngine: next.playerEngine,
          defaultEpgUrl: next.defaultEpgUrl.slice(0, 1000),
          activeDeviceName: next.activeDeviceName.slice(0, 100),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  };

  const handleSyncNowToCloud = async () => {
    if (!user) return;
    setCloudSyncStatus('Sinkronizacija u tijeku...');
    for (const src of sources) {
      await syncSourceToFirestore(src);
    }
    await handleUpdateSettings({});
    setCloudSyncStatus(
      `Sinkronizirano (${sources.length} izvora) · ${new Date().toLocaleTimeString('hr-HR')}`,
    );
  };

  // Vault PIN unlock & setup
  const handleSetOrUnlockMasterPin = async (pin: string): Promise<boolean> => {
    const existingVerifier = localStorage.getItem(STORAGE_KEYS.pinCheck);
    if (!existingVerifier) {
      const checkEnvelope = await encryptTextAesGcm('WIZARD_IPTV_OK', pin);
      writeLocalJsonSafe(STORAGE_KEYS.pinCheck, checkEnvelope, 50_000);
      setMasterPinSet(true);
      setUnlockedPin(pin);
      return true;
    }

    try {
      const parsed = JSON.parse(existingVerifier) as {
        cipherPayload: string;
        salt: string;
        iv: string;
      };
      const verified = await decryptTextAesGcm(
        parsed.cipherPayload,
        parsed.salt,
        parsed.iv,
        pin,
      );
      if (verified !== 'WIZARD_IPTV_OK' && verified !== 'STREAMVAULT_OK') return false;
      setUnlockedPin(pin);

      // Decrypt existing vault entries in memory
      const decrypted = await Promise.all(
        vaultEntries.map(async (entry) => {
          try {
            const secret = await decryptTextAesGcm(
              entry.wrappedSecret,
              entry.salt,
              entry.iv,
              pin,
            );
            return { ...entry, secretValue: secret };
          } catch {
            return entry;
          }
        }),
      );
      setVaultEntries(decrypted);
      const firstKey = decrypted.find((e) => e.category === 'decryption_key')?.secretValue;
      if (firstKey && !activeDecryptionKey) {
        setActiveDecryptionKey(firstKey);
      }
      return true;
    } catch {
      return false;
    }
  };

  const handleSaveVaultKey = async (payload: {
    title: string;
    category: VaultKeyEntry['category'];
    identifier?: string;
    secretValue: string;
    hint?: string;
  }) => {
    if (!unlockedPin) throw new Error('Trezor mora biti otključan.');
    const id = `key_${Date.now()}`;
    const wrapped = await encryptTextAesGcm(payload.secretValue, unlockedPin);
    const entry: VaultKeyEntry = {
      id,
      title: payload.title.slice(0, 120),
      category: payload.category,
      identifier: payload.identifier?.slice(0, 200),
      secretValue: payload.secretValue,
      wrappedSecret: wrapped.cipherPayload,
      salt: wrapped.salt,
      iv: wrapped.iv,
      hint: payload.hint?.slice(0, 160),
      updatedIso: new Date().toISOString(),
    };
    setVaultEntries((prev) => [entry, ...prev]);

    if (user) {
      const path = `users/${user.uid}/vaultKeys/${id}`;
      try {
        await setDoc(doc(db, path), {
          id,
          ownerId: user.uid,
          title: entry.title,
          category: entry.category,
          identifier: entry.identifier || '',
          wrappedSecret: entry.wrappedSecret,
          salt: entry.salt,
          iv: entry.iv,
          hint: entry.hint || '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    }
  };

  const handleDeleteVaultKey = async (keyId: string) => {
    setVaultEntries((prev) => prev.filter((e) => e.id !== keyId));
    if (user) {
      const path = `users/${user.uid}/vaultKeys/${keyId}`;
      try {
        await deleteDoc(doc(db, path));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    }
  };

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Tv }> = [
    { id: 'live', label: 'TV Uživo', icon: Tv },
    { id: 'vod', label: 'VOD', icon: Film },
    { id: 'series', label: 'Serije', icon: Clapperboard },
    { id: 'epg', label: 'EPG Vodič', icon: Calendar },
    { id: 'sources', label: 'Izvori i Liste', icon: FolderCog },
    { id: 'vault', label: 'Cloud i Ključevi', icon: ShieldCheck },
  ];

  return (
    <div className="min-h-dvh sm:h-dvh sm:overflow-hidden sv-text flex flex-col relative">
      {/* Earth & Space Orbital Backdrop with theme-aware contrast scrim */}
      <div
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
        aria-hidden="true"
      >
        <img
          src={earthSpaceBackdrop}
          alt=""
          className="w-full h-full object-cover transition-opacity duration-200"
          style={{ opacity: 'var(--sv-backdrop-opacity)' }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(to bottom, var(--sv-scrim-from), var(--sv-scrim-via), var(--sv-scrim-to))',
          }}
        />
      </div>

      {/* Strict Non-Wrapping 3-zone Top Bar Contract */}
      <header
        data-tv-zone="topbar"
        className="relative z-30 shrink-0 sv-header backdrop-blur-md border-b sv-border"
      >
        <div className="w-full mx-auto px-2.5 sm:px-4 lg:px-6 py-2 flex items-center justify-between gap-2 sm:gap-3">
          <button
            type="button"
            data-topbar-btn="true"
            onClick={() => handleSwitchTab('live')}
            className="inline-flex items-center gap-2 text-sm sm:text-base lg:text-lg font-bold tracking-tight sv-text whitespace-nowrap shrink-0 text-left hover:opacity-90 transition-opacity"
          >
            <span className="w-7 h-7 rounded-lg sv-btn-tab-active flex items-center justify-center shrink-0">
              <Tv className="w-4 h-4" />
            </span>
            <span>Wizard IPTV</span>
          </button>

          <nav
            aria-label="Glavna navigacija"
            className="hidden sm:flex flex-1 min-w-0 items-center justify-center gap-1 md:gap-1.5 lg:gap-2 flex-nowrap overflow-x-auto scrollbar-none px-1"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-topbar-btn="true"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => handleSwitchTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 lg:px-3.5 py-1.5 lg:py-2 min-h-[34px] lg:min-h-[38px] rounded-xl text-xs lg:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive ? 'sv-btn-tab-active' : 'sv-btn-tab'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              data-topbar-btn="true"
              disabled={isRefreshing}
              onClick={handleRefreshAllSources}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 lg:py-2 min-h-[34px] lg:min-h-[38px] text-xs font-semibold sv-btn-tab-active disabled:opacity-50 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Osvježavanje...' : 'Osvježi liste'}</span>
            </button>
          </div>
        </div>

        {/* Mobile navigation row (< 640px) */}
        <div className="sm:hidden border-t sv-border px-2.5 py-1.5 flex items-center gap-1.5 overflow-x-auto scrollbar-none">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-topbar-btn="true"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSwitchTab(item.id)}
                className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 min-h-[34px] rounded-xl whitespace-nowrap shrink-0 ${
                  isActive ? 'sv-btn-tab-active' : 'sv-btn-tab'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      <main
        className={`relative z-10 flex-1 min-h-0 w-full mx-auto px-2.5 sm:px-4 lg:px-6 py-2.5 sm:py-3.5 ${
          activeTab === 'live'
            ? 'overflow-y-auto md:overflow-hidden flex flex-col'
            : 'overflow-y-auto'
        }`}
      >
        {(activeTab === 'live' || activeTab === 'vod' || activeTab === 'series') && (
          <LiveTvView
            mode={activeTab}
            catalogResetSignal={catalogResetSignal}
            sources={sources}
            selectedSourceId={selectedSourceId}
            unlockedSourceIds={unlockedSourceIds}
            isRefreshingSource={isRefreshing}
            channels={channels}
            epgPrograms={epgPrograms}
            epgSources={epgSources}
            activeChannel={activeChannel}
            favorites={favorites}
            preferredFormat={settings.preferredFormat}
            decoderMode={settings.decoderMode}
            prefer4k={settings.prefer4k}
            videoUpscaleMode={settings.videoUpscaleMode}
            uiTheme={settings.uiTheme}
            useStreamProxy={settings.useStreamProxy}
            hideAdultContent={settings.hideAdultContent}
            onSelectSource={handleSelectSource}
            onUnlockSource={handleUnlockSourceSession}
            onLockSource={handleLockSourceSession}
            onRefreshSelectedSource={(sid) => {
              if (sid === 'all') {
                runRefreshSources(false).catch(() => {});
              } else {
                runRefreshSources(false, sid).catch(() => {});
              }
            }}
            onSelectChannel={handleSelectChannel}
            onToggleFavorite={(chId) =>
              setFavorites((prev) =>
                prev.includes(chId) ? prev.filter((id) => id !== chId) : [...prev, chId],
              )
            }
            onToggleProxy={() =>
              handleUpdateSettings({ useStreamProxy: !settings.useStreamProxy })
            }
            onChangeUpscaleMode={(mode) =>
              handleUpdateSettings({ videoUpscaleMode: mode })
            }
            onCycleTheme={() => {
              const idx = THEME_CYCLE_ORDER.indexOf(settings.uiTheme);
              const nextTheme =
                THEME_CYCLE_ORDER[(idx + 1) % THEME_CYCLE_ORDER.length];
              handleUpdateSettings({ uiTheme: nextTheme });
            }}
            onLoadTestStreams={handleLoadTestStreams}
            onOpenSourcesTab={() => handleSwitchTab('sources')}
          />
        )}

        {activeTab === 'epg' && (
          <EpgGuideView
            channels={channels.filter((c) => {
              const s = sources.find((src) => src.id === c.sourceId);
              if (s?.isLocked && !unlockedSourceIds.includes(s.id)) return false;
              if (settings.hideAdultContent) {
                if (s && isAdultContent(s.name, '', s.url)) return false;
                if (isAdultContent(c.name, c.group, c.url)) return false;
              }
              return true;
            })}
            epgPrograms={epgPrograms}
            epgSources={epgSources}
            defaultEpgUrl={settings.defaultEpgUrl}
            isLoadingEpg={isLoadingEpg}
            onAddEpgUrl={handleAddEpgUrl}
            onRunSmartEpg={() => handleRunSmartEpg(undefined, true)}
            onRefreshEpgSource={handleRefreshEpgSource}
            onRefreshAllEpgSources={handleRefreshAllEpgSources}
            onToggleEpgSource={handleToggleEpgSource}
            onSetPrimaryEpgSource={handleSetPrimaryEpgSource}
            onDeleteEpgSource={handleDeleteEpgSource}
            onUploadXmltvFile={async (file) => {
              const buf = new Uint8Array(await file.arrayBuffer());
              const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
              let text: string;
              if (isGzip) {
                if (typeof DecompressionStream === 'undefined') {
                  throw new Error(
                    'Vaš preglednik ne podržava lokalno raspakiravanje .xml.gz datoteka.',
                  );
                }
                const decompressed = new Blob([buf])
                  .stream()
                  .pipeThrough(new DecompressionStream('gzip'));
                text = await new Response(decompressed).text();
              } else {
                text = new TextDecoder('utf-8').decode(buf);
              }
              const fileEpgId = `epg_file_${Date.now()}`;
              const label = file.name.replace(/\.(xml\.gz|xmltv|xml|gz)$/i, '') || 'Lokalni XMLTV';
              const parsed = parseXmltvClient(text, fileEpgId, label);
              if (parsed.length === 0) {
                throw new Error('U XMLTV datoteci nisu pronađene aktivne emisije.');
              }
              setEpgSources((prev) => {
                const hasPrimary = prev.some((s) => s.isPrimary);
                return [
                  ...prev,
                  {
                    id: fileEpgId,
                    name: label,
                    kind: 'file',
                    isPrimary: !hasPrimary,
                    enabled: true,
                    programCount: parsed.length,
                    lastFetchedIso: new Date().toISOString(),
                  },
                ];
              });
              upsertProgramsForEpgSource(fileEpgId, parsed);
            }}
            onTuneChannel={(ch) => {
              handleSelectChannel(ch);
              handleSwitchTab('live');
            }}
          />
        )}

        {activeTab === 'sources' && (
          <SourcesSettingsView
            sources={sources}
            epgSources={epgSources}
            settings={settings}
            deviceIdentity={deviceIdentity}
            hasPlaylistPin={Boolean(playlistPinConfig)}
            unlockedSourceIds={unlockedSourceIds}
            webImportSession={webImportSession}
            webImportNotice={webImportNotice}
            isRefreshing={isRefreshing}
            isLoadingEpg={isLoadingEpg}
            lastGlobalRefreshIso={lastGlobalRefreshIso}
            onAddM3uUrl={handleAddM3uUrl}
            onUploadM3uFile={handleUploadM3uFile}
            onAddXtream={handleAddXtream}
            onAddStalker={handleAddStalker}
            onCreateWebImportSession={createWebImportSession}
            onPollWebImportSession={() => pollWebImportSession()}
            onSetPlaylistPin={handleSetPlaylistPin}
            onRemovePlaylistPin={handleRemovePlaylistPin}
            onLockSourceWithPin={handleLockSourceWithPin}
            onRemoveSourceLock={handleRemoveSourceLock}
            onUnlockSourceSession={handleUnlockSourceSession}
            onRefreshSingleSource={async (sourceId) => {
              const target = sources.find((s) => s.id === sourceId);
              if (!target) return;
              setIsRefreshing(true);
              try {
                const result = await refreshSingleSource(target);
                loadedSourceIdsRef.current.add(sourceId);
                setChannels((prev) => [
                  ...prev.filter((c) => c.sourceId !== sourceId),
                  ...result.channels,
                ]);
                const updated: PlaylistSource = {
                  ...target,
                  epgUrl: result.detectedEpgUrl || target.epgUrl,
                  channelCount: result.channels.length,
                  lastRefreshedIso: new Date().toISOString(),
                  expDateIso: result.accountInfo?.expDateIso ?? target.expDateIso,
                  maxConnections: result.accountInfo?.maxConnections ?? target.maxConnections,
                  activeConnections:
                    result.accountInfo?.activeConnections ?? target.activeConnections,
                  accountStatus: result.accountInfo?.accountStatus ?? target.accountStatus,
                };
                setSources((prev) => prev.map((s) => (s.id === sourceId ? updated : s)));
                await syncSourceToFirestore(updated);
              } finally {
                setIsRefreshing(false);
              }
            }}
            onRefreshAllSources={() => runRefreshSources(false)}
            onToggleSourceAutoRefresh={(sourceId) => {
              setSources((prev) =>
                prev.map((s) => {
                  if (s.id !== sourceId) return s;
                  const updated = { ...s, autoRefresh: !s.autoRefresh };
                  syncSourceToFirestore(updated).catch(() => {});
                  return updated;
                }),
              );
            }}
            onDeleteSource={async (sourceId) => {
              setSources((prev) => prev.filter((s) => s.id !== sourceId));
              setChannels((prev) => prev.filter((c) => c.sourceId !== sourceId));
              setActiveChannel((prev) => (prev && prev.sourceId === sourceId ? null : prev));
              setSelectedSourceId((prev) => (prev === sourceId ? 'all' : prev));
              const removedEpgIds = new Set(
                epgSourcesRef.current
                  .filter((e) => e.playlistSourceId === sourceId)
                  .map((e) => e.id),
              );
              if (removedEpgIds.size > 0) {
                setEpgSources((prev) => prev.filter((e) => !removedEpgIds.has(e.id)));
                setEpgPrograms((prev) =>
                  prev.filter((p) => !removedEpgIds.has(p.epgSourceId || '')),
                );
              }
              if (user) {
                const path = `users/${user.uid}/playlists/${sourceId}`;
                try {
                  await deleteDoc(doc(db, path));
                } catch (err) {
                  handleFirestoreError(err, OperationType.DELETE, path);
                }
              }
            }}
            onToggleEpgSource={handleToggleEpgSource}
            onSetPrimaryEpgSource={handleSetPrimaryEpgSource}
            onRefreshEpgSource={handleRefreshEpgSource}
            onDeleteEpgSource={handleDeleteEpgSource}
            onRunSmartEpg={() => handleRunSmartEpg(undefined, true)}
            onOpenEpgTab={() => setActiveTab('epg')}
            onUpdateSettings={handleUpdateSettings}
          />
        )}

        {activeTab === 'vault' && (
          <CloudVaultView
            user={user}
            authReady={authReady}
            cloudSyncStatus={cloudSyncStatus}
            cloudBackups={cloudBackups}
            vaultEntries={vaultEntries}
            masterPinSet={masterPinSet}
            isVaultUnlocked={Boolean(unlockedPin)}
            activeDecryptionKey={activeDecryptionKey}
            settings={settings}
            onGoogleSignIn={async () => {
              await signInWithGoogle();
            }}
            onSignOut={async () => {
              await signOutUser();
              setCloudSyncStatus(null);
            }}
            onSyncNowToCloud={handleSyncNowToCloud}
            onBuildBackupBundle={(): BackupBundle => ({
              version: 1,
              exportedAt: new Date().toISOString(),
              deviceName: settings.activeDeviceName,
              settings,
              sources,
              favorites,
              epgSources: Array.from(
                new Set(
                  [
                    settings.defaultEpgUrl,
                    ...epgSources.map((s) => s.url || ''),
                  ].filter(Boolean),
                ),
              ),
            })}
            onApplyRestoredBundle={async (bundle) => {
              if (bundle.settings) {
                setSettings({
                  ...DEFAULT_SETTINGS,
                  ...bundle.settings,
                  uiTheme: sanitizeUiTheme(bundle.settings.uiTheme),
                });
              }
              if (Array.isArray(bundle.sources)) setSources(bundle.sources);
              if (Array.isArray(bundle.favorites)) setFavorites(bundle.favorites);
              if (Array.isArray(bundle.epgSources) && bundle.epgSources.length > 0) {
                bundle.epgSources.forEach((epgUrl, idx) => {
                  if (idx === 0) {
                    handleAddEpgUrl(epgUrl, 'Primarni EPG').catch(() => {});
                  } else {
                    handleAddEpgUrl(epgUrl).catch(() => {});
                  }
                });
              }
              if (user) {
                for (const src of bundle.sources || []) {
                  await syncSourceToFirestore(src);
                }
              }
            }}
            onSaveCloudBackup={async (record) => {
              if (!user) return;
              const id = `bak_${Date.now()}`;
              const path = `users/${user.uid}/backups/${id}`;
              try {
                await setDoc(doc(db, path), {
                  id,
                  ownerId: user.uid,
                  label: record.label.slice(0, 120),
                  isEncrypted: record.isEncrypted,
                  algorithm: record.algorithm,
                  salt: record.salt || '',
                  iv: record.iv || '',
                  cipherPayload: record.cipherPayload,
                  deviceName: settings.activeDeviceName.slice(0, 100),
                  itemCount: record.itemCount,
                  createdAt: serverTimestamp(),
                });
              } catch (err) {
                handleFirestoreError(err, OperationType.CREATE, path);
              }
            }}
            onDeleteCloudBackup={async (backupId) => {
              if (!user) return;
              const path = `users/${user.uid}/backups/${backupId}`;
              try {
                await deleteDoc(doc(db, path));
              } catch (err) {
                handleFirestoreError(err, OperationType.DELETE, path);
              }
            }}
            onSetOrUnlockMasterPin={handleSetOrUnlockMasterPin}
            onLockVault={() => setUnlockedPin(null)}
            onSaveVaultKey={handleSaveVaultKey}
            onDeleteVaultKey={handleDeleteVaultKey}
            onSetActiveDecryptionKey={setActiveDecryptionKey}
          />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WizardIptvApp />
    </ErrorBoundary>
  );
}
