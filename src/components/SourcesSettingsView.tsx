import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Calendar,
  Check,
  Copy,
  ExternalLink,
  FileUp,
  FolderOpen,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Palette,
  Radio,
  RefreshCw,
  Server,
  Shield,
  Sparkles,
  Star,
  Trash2,
  Tv,
  Unlock,
  Wifi,
} from 'lucide-react';
import type { WebImportSessionInfo } from '../App';
import type {
  DecoderMode,
  DeviceIdentity,
  EpgSource,
  PlayerEngine,
  PlaylistSource,
  StreamFormat,
  UiThemeId,
  UserSettings,
  VideoUpscaleMode,
} from '../types/iptv';
import { UPSCALE_MODE_META, UPSCALE_MODE_ORDER } from '../utils/videoUpscaler';

interface SourcesSettingsViewProps {
  sources: PlaylistSource[];
  epgSources: EpgSource[];
  settings: UserSettings;
  deviceIdentity: DeviceIdentity;
  hasPlaylistPin: boolean;
  unlockedSourceIds: string[];
  webImportSession: WebImportSessionInfo | null;
  webImportNotice: string | null;
  isRefreshing: boolean;
  isLoadingEpg: boolean;
  lastGlobalRefreshIso: string | null;
  onAddM3uUrl: (payload: {
    name: string;
    url: string;
    epgUrl?: string;
    autoRefresh: boolean;
    isLocked?: boolean;
  }) => Promise<void>;
  onUploadM3uFile: (file: File, name?: string) => Promise<void>;
  onAddXtream: (payload: {
    name: string;
    serverUrl: string;
    username: string;
    password: string;
    autoRefresh: boolean;
    isLocked?: boolean;
  }) => Promise<void>;
  onAddStalker: (payload: {
    name: string;
    portalUrl: string;
    macAddress: string;
    autoRefresh: boolean;
    isLocked?: boolean;
  }) => Promise<void>;
  onCreateWebImportSession: () => Promise<WebImportSessionInfo>;
  onPollWebImportSession: () => Promise<number>;
  onSetPlaylistPin: (newPin: string, currentPin?: string) => Promise<void>;
  onRemovePlaylistPin: (currentPin: string) => Promise<void>;
  onLockSourceWithPin: (sourceId: string, newPinIfNeeded?: string) => Promise<void>;
  onRemoveSourceLock: (sourceId: string, pin: string) => Promise<void>;
  onUnlockSourceSession: (sourceId: string, pin: string) => Promise<boolean>;
  onRefreshSingleSource: (sourceId: string) => Promise<void>;
  onRefreshAllSources: () => Promise<void>;
  onToggleSourceAutoRefresh: (sourceId: string) => void;
  onDeleteSource: (sourceId: string) => void;
  onToggleEpgSource: (epgSourceId: string) => void;
  onSetPrimaryEpgSource: (epgSourceId: string) => void;
  onRefreshEpgSource: (epgSourceId: string) => Promise<void>;
  onDeleteEpgSource: (epgSourceId: string) => void;
  onRunSmartEpg: () => Promise<unknown>;
  onOpenEpgTab: () => void;
  onUpdateSettings: (partial: Partial<UserSettings>) => void;
}

type SourceFormMode = 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker' | 'web_import';

type SourcePinPromptState =
  | { sourceId: string; action: 'set_pin_and_lock' | 'remove_lock' | 'delete_locked' }
  | null;

function deriveXmlPlusPreview(portalOrM3uUrl: string, username?: string, password?: string): string | null {
  try {
    const parsed = new URL(portalOrM3uUrl.trim());
    const pathname = parsed.pathname.replace(/\/+$/, '');
    const baseDir = pathname.replace(/\/(?:get\.php|player_api\.php|xmltv\.php|playlist\.m3u8?)$/i, '');
    const baseUrl = `${parsed.origin}${baseDir}`.replace(/\/+$/, '');
    const u = (username || parsed.searchParams.get('username') || '').trim();
    const p = (password || parsed.searchParams.get('password') || '').trim();
    if (!u || !p) return null;
    return `${baseUrl}/xmltv.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(p)}&type=xml_plus`;
  } catch {
    return null;
  }
}

function formatExpiryMeta(expDateIso?: string): { text: string; tone: 'ok' | 'warn' | 'expired' | 'muted' } {
  if (!expDateIso) return { text: 'Vrijedi do: Nije navedeno', tone: 'muted' };
  if (expDateIso === 'unlimited') return { text: 'Vrijedi do: Neograničeno', tone: 'ok' };
  const ms = Date.parse(expDateIso);
  if (Number.isNaN(ms)) return { text: 'Vrijedi do: Nije navedeno', tone: 'muted' };
  const dateLabel = new Date(ms).toLocaleDateString('hr-HR');
  const diffDays = (ms - Date.now()) / (1000 * 60 * 60 * 24);
  if (diffDays < 0) return { text: `Isteklo: ${dateLabel}`, tone: 'expired' };
  if (diffDays <= 7) return { text: `Vrijedi do: ${dateLabel}`, tone: 'warn' };
  return { text: `Vrijedi do: ${dateLabel}`, tone: 'ok' };
}

type WizardTvBridgeObj = {
  startLanPairing?: () => string;
  stopLanPairing?: () => void;
  getLanPairingStatus?: () => string;
};

type BackendWin = Window & {
  __WIZARD_IS_PACKAGED_TV__?: boolean;
  __WIZARD_GET_API_BASE__?: () => string;
  __WIZARD_SET_API_BASE__?: (url: string) => string;
  WizardAndroidTV?: WizardTvBridgeObj;
};

interface LanPairingStatus {
  ok: boolean;
  url?: string;
  host?: string;
  port?: number;
  expiresAt?: number;
  error?: string;
}

const UI_THEME_OPTIONS: Array<{
  id: UiThemeId;
  label: string;
  desc: string;
  bgHex: string;
  surfaceHex: string;
  accentHex: string;
}> = [
  {
    id: 'dark_studio',
    label: 'Tamni Studio',
    desc: 'Klasična tamna plava',
    bgHex: '#070B12',
    surfaceHex: '#121824',
    accentHex: '#2563EB',
  },
  {
    id: 'oled_cinema',
    label: 'OLED Kino',
    desc: 'Čista crna i jantarna',
    bgHex: '#000000',
    surfaceHex: '#0A0D12',
    accentHex: '#D97706',
  },
  {
    id: 'emerald_tv',
    label: 'Smaragdna TV',
    desc: 'Duboka zelena za TV',
    bgHex: '#050F0C',
    surfaceHex: '#0C1B17',
    accentHex: '#059669',
  },
  {
    id: 'ocean_blue',
    label: 'Plava Arena',
    desc: 'Duboka plava pozadina',
    bgHex: '#041633',
    surfaceHex: '#0A224A',
    accentHex: '#0284C7',
  },
  {
    id: 'warm_orange',
    label: 'Narančasta Kino',
    desc: 'Topla narančasta pozadina',
    bgHex: '#241004',
    surfaceHex: '#321708',
    accentHex: '#EA580C',
  },
  {
    id: 'amber_gold',
    label: 'Žuta Zlatna',
    desc: 'Zlatno-žuta pozadina',
    bgHex: '#211A03',
    surfaceHex: '#2E2506',
    accentHex: '#EAB308',
  },
];

function formatConnectionsMeta(src: PlaylistSource): string {
  if (typeof src.maxConnections === 'number') {
    const base =
      src.maxConnections === 0
        ? 'Korisnika: Neograničeno'
        : `Maks. korisnika: ${src.maxConnections}`;
    if (typeof src.activeConnections === 'number') {
      return `${base} (aktivno: ${src.activeConnections})`;
    }
    return base;
  }
  if (src.sourceType === 'stalker') return 'Maks. korisnika: 1 (MAC)';
  return 'Maks. korisnika: Nije navedeno';
}

export function SourcesSettingsView({
  sources,
  epgSources,
  settings,
  deviceIdentity,
  hasPlaylistPin,
  unlockedSourceIds,
  webImportSession,
  webImportNotice,
  isRefreshing,
  isLoadingEpg,
  lastGlobalRefreshIso,
  onAddM3uUrl,
  onUploadM3uFile,
  onAddXtream,
  onAddStalker,
  onCreateWebImportSession,
  onPollWebImportSession,
  onSetPlaylistPin,
  onRemovePlaylistPin,
  onLockSourceWithPin,
  onRemoveSourceLock,
  onUnlockSourceSession,
  onRefreshSingleSource,
  onRefreshAllSources,
  onToggleSourceAutoRefresh,
  onDeleteSource,
  onToggleEpgSource,
  onSetPrimaryEpgSource,
  onRefreshEpgSource,
  onDeleteEpgSource,
  onRunSmartEpg,
  onOpenEpgTab,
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
  const [m3uLockWithPin, setM3uLockWithPin] = useState(false);

  // Local M3U File form
  const [localName, setLocalName] = useState('');

  // Xtream form
  const [xtName, setXtName] = useState('');
  const [xtServer, setXtServer] = useState('');
  const [xtUser, setXtUser] = useState('');
  const [xtPass, setXtPass] = useState('');
  const [xtAutoRefresh, setXtAutoRefresh] = useState(true);
  const [xtLockWithPin, setXtLockWithPin] = useState(false);

  // Stalker form
  const [stName, setStName] = useState('');
  const [stPortal, setStPortal] = useState('');
  const [stMac, setStMac] = useState(deviceIdentity.macAddress || 'ZW:IZ:A1:00:00:01');
  const [stAutoRefresh, setStAutoRefresh] = useState(true);
  const [stLockWithPin, setStLockWithPin] = useState(false);

  // Web Import state (Native LAN Wi-Fi + Cloud /web-unos)
  const hasNativeLanPairing = Boolean(
    typeof window !== 'undefined' && (window as BackendWin).WizardAndroidTV?.startLanPairing,
  );
  const [webChannelMode, setWebChannelMode] = useState<'lan' | 'cloud'>(() =>
    hasNativeLanPairing ? 'lan' : 'cloud',
  );
  const [lanStatus, setLanStatus] = useState<LanPairingStatus | null>(null);
  const [lanQrDataUrl, setLanQrDataUrl] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [creatingWebSession, setCreatingWebSession] = useState(false);
  const [pollingWebSession, setPollingWebSession] = useState(false);
  const [copiedField, setCopiedField] = useState<'link' | 'mac' | 'key' | 'lan_link' | null>(null);
  const [webSessionErr, setWebSessionErr] = useState<string | null>(null);

  // Playlist PIN setup/change state
  const [pinCurrentInput, setPinCurrentInput] = useState('');
  const [pinNewInput, setPinNewInput] = useState('');
  const [pinConfirmInput, setPinConfirmInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Per-source inline PIN prompt
  const [sourcePinPrompt, setSourcePinPrompt] = useState<SourcePinPromptState>(null);

  // Android TV & Fire TV backend URL state
  const isPackagedTv = Boolean((window as BackendWin).__WIZARD_IS_PACKAGED_TV__);
  const [backendUrlInput, setBackendUrlInput] = useState<string>(() => {
    try {
      const fromHelper = (window as BackendWin).__WIZARD_GET_API_BASE__?.();
      if (fromHelper) return fromHelper;
      return localStorage.getItem('wizard_api_base_v1') || 'https://wizardiptv-player.onrender.com';
    } catch {
      return 'https://wizardiptv-player.onrender.com';
    }
  });
  const [backendStatusMsg, setBackendStatusMsg] = useState<string | null>(null);
  const [testingBackend, setTestingBackend] = useState(false);
  const [adbCmdCopied, setAdbCmdCopied] = useState(false);
  const [sourcePinValue, setSourcePinValue] = useState('');
  const [sourcePinError, setSourcePinError] = useState<string | null>(null);
  const [sourcePinBusy, setSourcePinBusy] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  const apiOrigin =
    typeof window !== 'undefined' ? (window as BackendWin).__WIZARD_GET_API_BASE__?.() : '';
  const webImportBaseUrl = apiOrigin
    ? `${apiOrigin}/web-unos`
    : typeof window !== 'undefined'
      ? `${window.location.origin}/web-unos`
      : '/web-unos';
  const webImportUrl = `${webImportBaseUrl}?mac=${encodeURIComponent(
    deviceIdentity.macAddress,
  )}&key=${encodeURIComponent(deviceIdentity.deviceKey)}`;
  const webImportAttemptedRef = useRef(false);

  const handleCopyField = (field: 'link' | 'mac' | 'key' | 'lan_link', value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedField(field);
        window.setTimeout(() => setCopiedField(null), 2000);
      })
      .catch(() => {});
  };

  const startNativeLanPairing = () => {
    const bridge = (window as BackendWin).WizardAndroidTV;
    if (!bridge?.startLanPairing) return;
    try {
      const raw = bridge.startLanPairing();
      const parsed = JSON.parse(raw) as LanPairingStatus;
      setLanStatus(parsed);
    } catch {
      setLanStatus({ ok: false, error: 'Pokretanje lokalnog Wi-Fi poslužitelja nije uspjelo.' });
    }
  };

  const stopNativeLanPairing = () => {
    const bridge = (window as BackendWin).WizardAndroidTV;
    try {
      bridge?.stopLanPairing?.();
    } catch {
      // ignore
    }
    setLanStatus({ ok: false });
    setLanQrDataUrl(null);
  };

  const triggerWebImportConnect = () => {
    if (creatingWebSession) return;
    setCreatingWebSession(true);
    setWebSessionErr(null);
    onCreateWebImportSession()
      .catch((err) => {
        setWebSessionErr(
          err instanceof Error ? err.message : 'Kreiranje web sučelja nije uspjelo.',
        );
      })
      .finally(() => setCreatingWebSession(false));
  };

  useEffect(() => {
    if (mode !== 'web_import') {
      webImportAttemptedRef.current = false;
      if (hasNativeLanPairing) {
        try {
          (window as BackendWin).WizardAndroidTV?.stopLanPairing?.();
        } catch {
          // ignore
        }
        setLanStatus(null);
        setLanQrDataUrl(null);
      }
      return;
    }

    if (hasNativeLanPairing && webChannelMode === 'lan') {
      startNativeLanPairing();
      return;
    }

    if (webImportSession || creatingWebSession || webImportAttemptedRef.current) return;
    webImportAttemptedRef.current = true;
    triggerWebImportConnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, webChannelMode, webImportSession]);

  useEffect(() => {
    return () => {
      if (hasNativeLanPairing) {
        try {
          (window as BackendWin).WizardAndroidTV?.stopLanPairing?.();
        } catch {
          // ignore
        }
      }
    };
  }, [hasNativeLanPairing]);

  useEffect(() => {
    const targetUrl = lanStatus?.ok && lanStatus.url ? lanStatus.url : '';
    if (!targetUrl) {
      setLanQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(targetUrl, {
      width: 216,
      margin: 2,
      color: { dark: '#F8FAFC', light: '#0B0F17' },
    })
      .then((url) => {
        if (!cancelled) setLanQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setLanQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lanStatus?.ok, lanStatus?.url]);

  useEffect(() => {
    if (!webImportUrl) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(webImportUrl, {
      width: 200,
      margin: 2,
      color: { dark: '#F8FAFC', light: '#0B0F17' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [webImportUrl]);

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
        isLocked: hasPlaylistPin && m3uLockWithPin,
      });
      setM3uName('');
      setM3uUrl('');
      setM3uEpgUrl('');
      setM3uLockWithPin(false);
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
        isLocked: hasPlaylistPin && xtLockWithPin,
      });
      setXtName('');
      setXtServer('');
      setXtUser('');
      setXtPass('');
      setXtLockWithPin(false);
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
        isLocked: hasPlaylistPin && stLockWithPin,
      });
      setStName('');
      setStPortal('');
      setStLockWithPin(false);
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

  const handlePinSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinFeedback(null);
    const trimmedNew = pinNewInput.trim();
    if (trimmedNew.length < 4) {
      setPinFeedback({ type: 'err', text: 'PIN mora imati najmanje 4 znaka.' });
      return;
    }
    if (trimmedNew !== pinConfirmInput.trim()) {
      setPinFeedback({ type: 'err', text: 'Novi PIN i potvrda PIN-a se ne podudaraju.' });
      return;
    }
    setPinBusy(true);
    try {
      await onSetPlaylistPin(trimmedNew, hasPlaylistPin ? pinCurrentInput.trim() : undefined);
      setPinCurrentInput('');
      setPinNewInput('');
      setPinConfirmInput('');
      setPinFeedback({
        type: 'ok',
        text: hasPlaylistPin ? 'PIN za liste uspješno ažuriran.' : 'PIN za zaključavanje listi postavljen.',
      });
    } catch (err) {
      setPinFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Spremanje PIN-a nije uspjelo.',
      });
    } finally {
      setPinBusy(false);
    }
  };

  const handlePinRemove = async () => {
    setPinFeedback(null);
    if (!pinCurrentInput.trim()) {
      setPinFeedback({ type: 'err', text: 'Unesite trenutni PIN kako biste ga uklonili.' });
      return;
    }
    setPinBusy(true);
    try {
      await onRemovePlaylistPin(pinCurrentInput.trim());
      setPinCurrentInput('');
      setPinNewInput('');
      setPinConfirmInput('');
      setPinFeedback({
        type: 'ok',
        text: 'PIN zaštita je uklonjena i sve liste su otključane.',
      });
    } catch (err) {
      setPinFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Uklanjanje PIN-a nije uspjelo.',
      });
    } finally {
      setPinBusy(false);
    }
  };

  const handleSourcePinConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourcePinPrompt) return;
    setSourcePinError(null);
    const pin = sourcePinValue.trim();
    if (!pin) {
      setSourcePinError('Unesite PIN.');
      return;
    }
    setSourcePinBusy(true);
    try {
      if (sourcePinPrompt.action === 'set_pin_and_lock') {
        await onLockSourceWithPin(sourcePinPrompt.sourceId, pin);
      } else if (sourcePinPrompt.action === 'remove_lock') {
        await onRemoveSourceLock(sourcePinPrompt.sourceId, pin);
      } else if (sourcePinPrompt.action === 'delete_locked') {
        const ok = await onUnlockSourceSession(sourcePinPrompt.sourceId, pin);
        if (!ok) {
          setSourcePinError('Neispravan PIN.');
          return;
        }
        onDeleteSource(sourcePinPrompt.sourceId);
      }
      setSourcePinPrompt(null);
      setSourcePinValue('');
    } catch (err) {
      setSourcePinError(
        err instanceof Error ? err.message : 'Provjera PIN-a nije uspjela.',
      );
    } finally {
      setSourcePinBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
      {/* Left Column: Add Source -> PIN Lock -> Saved Sources -> EPG Sources */}
      <div className="lg:col-span-7 space-y-5 sm:space-y-6">
        <div className="sv-surface border sv-border rounded-xl p-4 sm:p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold sv-text">
              Dodaj vlastiti IPTV izvor
            </h2>
            <p className="text-xs sv-text-muted leading-relaxed">
              Unesite vlastiti Xtream Codes login, M3U listu, Stalker/Ministra portal ili pošaljite podatke s mobitela putem MAC adrese i posebnog ključa.
            </p>
          </div>

          <div className="flex items-center gap-2 p-1.5 sv-surface-alt border sv-border rounded-xl overflow-x-auto scrollbar-none sm:flex-wrap">
            <button
              type="button"
              onClick={() => setMode('m3u_url')}
              className={`inline-flex items-center gap-2 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'm3u_url'
                  ? 'sv-btn-tab-active'
                  : 'sv-btn-tab'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              M3U URL
            </button>
            <button
              type="button"
              onClick={() => setMode('m3u_file')}
              className={`inline-flex items-center gap-2 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'm3u_file'
                  ? 'sv-btn-tab-active'
                  : 'sv-btn-tab'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Lokalna .m3u datoteka
            </button>
            <button
              type="button"
              onClick={() => setMode('xtream')}
              className={`inline-flex items-center gap-2 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'xtream'
                  ? 'sv-btn-tab-active'
                  : 'sv-btn-tab'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              Xtream Codes
            </button>
            <button
              type="button"
              onClick={() => setMode('stalker')}
              className={`inline-flex items-center gap-2 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'stalker'
                  ? 'sv-btn-tab-active'
                  : 'sv-btn-tab'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              Stalker / Ministra
            </button>
            <button
              type="button"
              onClick={() => setMode('web_import')}
              className={`inline-flex items-center gap-2 px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'web_import'
                  ? 'sv-btn-tab-active'
                  : 'sv-btn-tab'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Web sučelje
            </button>
          </div>

        {mode === 'm3u_url' && (
          <form onSubmit={handleM3uSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">Naziv liste</label>
                <input
                  type="text"
                  value={m3uName}
                  onChange={(e) => setM3uName(e.target.value)}
                  placeholder="Npr. Domaći TV Box kanali"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">
                  EPG XMLTV URL (opcionalno)
                </label>
                <input
                  type="url"
                  value={m3uEpgUrl}
                  onChange={(e) => setM3uEpgUrl(e.target.value)}
                  placeholder="https://primjer.hr/epg.xml"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium sv-text-secondary">M3U / M3U8 URL adresa</label>
              <input
                type="url"
                required
                value={m3uUrl}
                onChange={(e) => setM3uUrl(e.target.value)}
                placeholder="https://server.primjer.hr/get.php?username=xxx&password=xxx&type=m3u_plus"
                className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
              />
              {!m3uEpgUrl.trim() && deriveXmlPlusPreview(m3uUrl) && (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-300/90 font-mono break-all">
                  Automatski xml_plus EPG: {deriveXmlPlusPreview(m3uUrl)}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2.5 text-xs sv-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={m3uAutoRefresh}
                  onChange={(e) => setM3uAutoRefresh(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                Automatski osvježi ovu listu pri pokretanju aplikacije
              </label>

              <label
                className={`flex items-center gap-2.5 text-xs ${
                  hasPlaylistPin ? 'sv-text-secondary cursor-pointer' : 'sv-text-muted cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!hasPlaylistPin}
                  checked={hasPlaylistPin && m3uLockWithPin}
                  onChange={(e) => setM3uLockWithPin(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                <span>
                  Zaključaj ovu listu PIN-om nakon učitavanja
                  {!hasPlaylistPin && ' (prvo postavite PIN u kartici ispod)'}
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Spajanje...' : 'Učitaj i spremi M3U URL'}
            </button>
          </form>
        )}

        {mode === 'm3u_file' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium sv-text-secondary">
                Naziv lokalne liste (opcionalno)
              </label>
              <input
                type="text"
                value={localName}
                onChange={(e) => setLocalName(e.target.value)}
                placeholder="Npr. USB Stick Lista"
                className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
              />
            </div>

            <label className="flex flex-col items-center justify-center gap-2.5 border border-dashed sv-border hover:border-blue-500 rounded-xl p-8 sv-surface-alt cursor-pointer transition-colors text-center">
              <FileUp className="w-6 h-6 sv-accent-text" />
              <div className="space-y-1">
                <span className="block text-sm font-medium sv-text">
                  Odaberi .m3u ili .m3u8 datoteku s TV Boxa ili USB-a
                </span>
                <span className="block text-xs sv-text-muted">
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
                <label className="block text-xs font-medium sv-text-secondary">Naziv profila</label>
                <input
                  type="text"
                  value={xtName}
                  onChange={(e) => setXtName(e.target.value)}
                  placeholder="Npr. Xtream Glavni"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">
                  Poslužitelj (URL za player_api.php)
                </label>
                <input
                  type="url"
                  required
                  value={xtServer}
                  onChange={(e) => setXtServer(e.target.value)}
                  placeholder="http://xtream.primjer.hr:8080"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">Korisničko ime</label>
                <input
                  type="text"
                  required
                  value={xtUser}
                  onChange={(e) => setXtUser(e.target.value)}
                  placeholder="korisnik"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">Lozinka</label>
                <input
                  type="password"
                  required
                  value={xtPass}
                  onChange={(e) => setXtPass(e.target.value)}
                  placeholder="••••••••"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
                />
              </div>
            </div>

            {deriveXmlPlusPreview(xtServer, xtUser, xtPass) && (
              <p className="text-[11px] text-emerald-600 dark:text-emerald-300/90 font-mono break-all">
                Automatski xml_plus EPG: {deriveXmlPlusPreview(xtServer, xtUser, xtPass)}
              </p>
            )}

            <div className="space-y-2">
              <label className="flex items-center gap-2.5 text-xs sv-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={xtAutoRefresh}
                  onChange={(e) => setXtAutoRefresh(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                Automatski osvježi putem player_api.php pri ulasku u aplikaciju
              </label>

              <label
                className={`flex items-center gap-2.5 text-xs ${
                  hasPlaylistPin ? 'sv-text-secondary cursor-pointer' : 'sv-text-muted cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!hasPlaylistPin}
                  checked={hasPlaylistPin && xtLockWithPin}
                  onChange={(e) => setXtLockWithPin(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                <span>
                  Zaključaj ovaj Xtream račun PIN-om nakon učitavanja
                  {!hasPlaylistPin && ' (prvo postavite PIN u kartici ispod)'}
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Autentifikacija...' : 'Spoji Xtream Codes API'}
            </button>
          </form>
        )}

        {mode === 'stalker' && (
          <form onSubmit={handleStalkerSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">Naziv portala</label>
                <input
                  type="text"
                  value={stName}
                  onChange={(e) => setStName(e.target.value)}
                  placeholder="Npr. MAG TV Box Portal"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">
                  MAC adresa uređaja
                </label>
                <input
                  type="text"
                  required
                  value={stMac}
                  onChange={(e) => setStMac(e.target.value)}
                  placeholder="ZW:IZ:A1:XX:XX:XX"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none uppercase"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium sv-text-secondary">
                Stalker / Ministra Portal URL (portal.php)
              </label>
              <input
                type="url"
                required
                value={stPortal}
                onChange={(e) => setStPortal(e.target.value)}
                placeholder="http://portal.primjer.hr/stalker_portal/c/portal.php"
                className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono sv-text outline-none"
              />
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2.5 text-xs sv-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={stAutoRefresh}
                  onChange={(e) => setStAutoRefresh(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                Automatski osvježi Stalker/Ministra kanale pri ulasku u aplikaciju
              </label>

              <label
                className={`flex items-center gap-2.5 text-xs ${
                  hasPlaylistPin ? 'sv-text-secondary cursor-pointer' : 'sv-text-muted cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!hasPlaylistPin}
                  checked={hasPlaylistPin && stLockWithPin}
                  onChange={(e) => setStLockWithPin(e.target.checked)}
                  className="rounded border-slate-400 dark:border-slate-700 sv-surface-alt text-blue-600"
                />
                <span>
                  Zaključaj ovaj Stalker portal PIN-om nakon spajanja
                  {!hasPlaylistPin && ' (prvo postavite PIN u kartici ispod)'}
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Handshake...' : 'Spoji Stalker / Ministra Portal'}
            </button>
          </form>
        )}

        {mode === 'web_import' && (
          <div className="space-y-4">
            {hasNativeLanPairing && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setWebChannelMode('lan')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    webChannelMode === 'lan'
                      ? 'sv-accent-bg border-blue-500'
                      : 'sv-surface-alt sv-border sv-text-secondary sv-hover'
                  }`}
                >
                  <Wifi className="w-3.5 h-3.5" />
                  Wi-Fi QR na TV-u (Preporučeno)
                </button>
                <button
                  type="button"
                  onClick={() => setWebChannelMode('cloud')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    webChannelMode === 'cloud'
                      ? 'sv-accent-bg border-blue-500'
                      : 'sv-surface-alt sv-border sv-text-secondary sv-hover'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  Cloud Web Portal (MAC + Ključ)
                </button>
              </div>
            )}

            {hasNativeLanPairing && webChannelMode === 'lan' ? (
              <div className="p-4 rounded-xl sv-surface-alt border sv-border space-y-4">
                <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
                  <div className="w-[184px] h-[184px] rounded-xl bg-[#0B0F17] border sv-border flex items-center justify-center shrink-0 overflow-hidden">
                    {lanQrDataUrl ? (
                      <img
                        src={lanQrDataUrl}
                        alt="Wi-Fi QR kod za Wizard IPTV"
                        className="w-full h-full object-contain p-1.5"
                      />
                    ) : (
                      <span className="text-xs text-slate-400 px-4 text-center">
                        {lanStatus?.error || 'Pokrenite Wi-Fi poslužitelj za prikaz QR koda'}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 w-full space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-semibold sv-text">
                        Izravni unos preko kućne Wi-Fi mreže
                      </div>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded shrink-0 ${
                          lanStatus?.ok
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {lanStatus?.ok ? 'Wi-Fi server aktivan (10 min)' : 'Nije pokrenuto'}
                      </span>
                    </div>

                    <p className="text-xs sv-text-secondary leading-relaxed">
                      Mobitel i TV Box moraju biti na istoj Wi-Fi mreži. Skenirajte QR kod kamerom mobitela ili otvorite adresu ispod u pregledniku, odaberite M3U, Xtream ili Stalker i kliknite Pošalji — lista ulazi izravno u Wizard IPTV bez vanjskog poslužitelja.
                    </p>

                    {lanStatus?.ok && lanStatus.url && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono sv-text sv-surface border sv-border rounded-lg px-3 py-2 break-all">
                        <span>{lanStatus.url}</span>
                      </div>
                    )}

                    {lanStatus?.error && (
                      <div className="text-xs px-3 py-2 rounded-lg border bg-red-500/10 border-red-500/40 text-red-300">
                        {lanStatus.error}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={startNativeLanPairing}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium sv-accent-bg rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        {lanStatus?.ok ? 'Osvježi QR / Novi token' : 'Pokreni Wi-Fi QR'}
                      </button>

                      {lanStatus?.ok && lanStatus.url && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleCopyField('lan_link', lanStatus.url || '')}
                            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium sv-surface sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            {copiedField === 'lan_link' ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                Kopirano
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Kopiraj Wi-Fi link
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={stopNativeLanPairing}
                            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium sv-surface sv-hover border sv-border sv-text-secondary rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            Zaustavi
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl sv-surface-alt border sv-border space-y-4">
                <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
                  <div className="w-[172px] h-[172px] rounded-xl bg-[#0B0F17] border sv-border flex items-center justify-center shrink-0 overflow-hidden">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="QR kod za web sučelje"
                        className="w-full h-full object-contain p-1.5"
                      />
                    ) : (
                      <span className="text-xs text-slate-400 px-4 text-center">
                        {creatingWebSession ? 'Generiranje QR koda...' : 'QR kod nije dostupan'}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 w-full space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="p-3 rounded-lg sv-surface border sv-border space-y-1">
                        <div className="text-[11px] font-medium sv-text-muted">
                          MAC adresa ovog uređaja
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <code className="text-sm sm:text-base font-bold font-mono sv-accent-text tracking-wide">
                            {deviceIdentity.macAddress}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyField('mac', deviceIdentity.macAddress)}
                            aria-label="Kopiraj MAC adresu"
                            className="p-1.5 rounded sv-surface-alt sv-hover border sv-border sv-text-secondary shrink-0"
                          >
                            {copiedField === 'mac' ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="p-3 rounded-lg sv-surface border sv-border space-y-1">
                        <div className="text-[11px] font-medium sv-text-muted">
                          Posebni ključ uređaja
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <code className="text-sm sm:text-base font-bold font-mono sv-text tracking-[0.18em]">
                            {deviceIdentity.deviceKey}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyField('key', deviceIdentity.deviceKey)}
                            aria-label="Kopiraj posebni ključ"
                            className="p-1.5 rounded sv-surface-alt sv-hover border sv-border sv-text-secondary shrink-0"
                          >
                            {copiedField === 'key' ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <p className="text-xs sv-text-secondary leading-relaxed">
                      Ova nasumična MAC adresa i posebni ključ vezani su isključivo uz ovu instalaciju (na drugom uređaju automatski se dodjeljuju novi MAC i ključ). Skenirajte QR kod ili otvorite web sučelje, unesite MAC i ključ te pošaljite M3U, Xtream ili Stalker listu izravno u Wizard IPTV.
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono sv-text-muted sv-surface border sv-border rounded-lg px-3 py-2 break-all">
                      <span>{webImportBaseUrl}</span>
                      <span
                        className={`font-sans font-semibold px-2 py-0.5 rounded shrink-0 ${
                          webImportSession
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : creatingWebSession
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        {webImportSession
                          ? 'Portal aktivan'
                          : creatingWebSession
                            ? 'Spajanje...'
                            : 'Nije spojeno'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={webImportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium sv-accent-bg rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Otvori web sučelje
                      </a>

                      <button
                        type="button"
                        onClick={() => handleCopyField('link', webImportUrl)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium sv-surface sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        {copiedField === 'link' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            Kopirano
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Kopiraj link
                          </>
                        )}
                      </button>

                      {!webImportSession ? (
                        <button
                          type="button"
                          disabled={creatingWebSession}
                          onClick={triggerWebImportConnect}
                          className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium sv-surface sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${creatingWebSession ? 'animate-spin' : ''}`}
                          />
                          Ponovno poveži sesiju
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={pollingWebSession}
                          onClick={() => {
                            setPollingWebSession(true);
                            onPollWebImportSession()
                              .catch(() => {})
                              .finally(() => setPollingWebSession(false));
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium sv-surface sv-hover border sv-border sv-text rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${pollingWebSession ? 'animate-spin' : ''}`}
                          />
                          Provjeri pristigle liste
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {webSessionErr && webChannelMode === 'cloud' && (
              <div className="text-xs px-3.5 py-2.5 rounded-lg border bg-red-500/10 border-red-500/40 text-red-300">
                {webSessionErr}
              </div>
            )}

            {webImportNotice && (
              <div className="text-xs px-3.5 py-2.5 rounded-lg border bg-emerald-500/10 border-emerald-500/40 text-emerald-300">
                {webImportNotice}
              </div>
            )}
          </div>
        )}

        {feedback && (
          <div
            className={`text-xs px-3.5 py-2.5 rounded-lg border ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                : 'bg-red-500/10 border-red-500/40 text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
        </div>

        {/* Playlist PIN Protection Card — directly below Add Own Source */}
        <div className="sv-surface border sv-border rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-500 dark:text-amber-400" />
              <h3 className="text-base font-semibold sv-text">
                PIN i zaključavanje listi
              </h3>
            </div>
            <span
              className={`text-xs font-medium ${
                hasPlaylistPin ? 'text-emerald-600 dark:text-emerald-400' : 'sv-text-muted'
              }`}
            >
              {hasPlaylistPin ? 'PIN aktivan' : 'PIN nije postavljen'}
            </span>
          </div>

          <p className="text-xs sv-text-muted leading-relaxed">
            Zaključajte pojedine M3U liste, Xtream račune ili Stalker portale PIN-om. Zaključani izvori skrivaju kanale i EPG dok ne unesete PIN.
          </p>

          <form onSubmit={handlePinSaveSubmit} className="space-y-3">
            {hasPlaylistPin && (
              <div className="space-y-1">
                <label className="block text-xs font-medium sv-text-secondary">
                  Trenutni PIN
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={pinCurrentInput}
                  onChange={(e) => setPinCurrentInput(e.target.value)}
                  placeholder="Unesite trenutni PIN"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium sv-text-secondary">
                  {hasPlaylistPin ? 'Novi PIN (min. 4 znaka)' : 'PIN (min. 4 znaka)'}
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={pinNewInput}
                  onChange={(e) => setPinNewInput(e.target.value)}
                  placeholder="••••"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium sv-text-secondary">
                  Potvrdi PIN
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={pinConfirmInput}
                  onChange={(e) => setPinConfirmInput(e.target.value)}
                  placeholder="••••"
                  className="w-full sv-surface-alt border sv-border focus:border-blue-500 rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={pinBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {hasPlaylistPin ? 'Promijeni PIN' : 'Postavi PIN za liste'}
              </button>

              {hasPlaylistPin && (
                <button
                  type="button"
                  disabled={pinBusy}
                  onClick={handlePinRemove}
                  className="px-3.5 py-2 text-xs font-medium sv-surface-alt hover:bg-red-500/10 border sv-border hover:border-red-500/60 sv-text-secondary hover:text-red-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Ukloni PIN
                </button>
              )}
            </div>

            {pinFeedback && (
              <div
                className={`text-xs px-3 py-2 rounded-lg border ${
                  pinFeedback.type === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/10 border-red-500/40 text-red-600 dark:text-red-300'
                }`}
              >
                {pinFeedback.text}
              </div>
            )}
          </form>
        </div>

        {/* Saved Sources List */}
        <div className="sv-surface border sv-border rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b sv-border flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold sv-text">Spremljeni izvori</h3>
              <span className="text-xs sv-text-muted tabular-nums">({sources.length})</span>
            </div>

            {sources.length > 0 && (
              <div className="flex items-center gap-2">
                {!confirmDeleteAll ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAll(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium sv-surface-alt hover:bg-red-500/15 border sv-border hover:border-red-500/60 sv-text-secondary hover:text-red-400 rounded-lg transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Obriši sve liste
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        for (const src of sources) {
                          if (!(src.isLocked && hasPlaylistPin && !unlockedSourceIds.includes(src.id))) {
                            onDeleteSource(src.id);
                          }
                        }
                        setConfirmDeleteAll(false);
                      }}
                      className="px-2.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors"
                    >
                      Potvrdi brisanje svih
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAll(false)}
                      className="px-2.5 py-1.5 text-xs font-medium sv-surface-alt sv-hover border sv-border sv-text-secondary rounded-lg transition-colors"
                    >
                      Odustani
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {sources.length === 0 ? (
            <div className="p-6 text-center text-xs sv-text-muted">
              Nema spremljenih IPTV izvora. Dodajte M3U, Xtream, Stalker ili upotrijebite web sučelje iznad.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {sources.map((src) => {
                const expiry = formatExpiryMeta(src.expDateIso);
                const connLabel = formatConnectionsMeta(src);
                const isSessionUnlocked = unlockedSourceIds.includes(src.id);
                const isMasked = Boolean(src.isLocked && !isSessionUnlocked);
                const typeLabel =
                  src.sourceType === 'stalker'
                    ? 'Stalker Portal'
                    : src.sourceType === 'xtream'
                      ? 'Xtream Codes'
                      : src.sourceType === 'm3u_url'
                        ? 'M3U URL'
                        : 'M3U Datoteka';
                const isPromptOpen = sourcePinPrompt?.sourceId === src.id;

                return (
                  <div key={src.id} className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {src.isLocked && (
                            <Lock className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                          )}
                          <span className="text-sm font-medium sv-text truncate">
                            {src.name}
                          </span>
                        </div>
                        <div className="text-xs sv-text-muted truncate tabular-nums">
                          <span className="font-medium sv-text-secondary">{typeLabel}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{isMasked ? 'Zaključano PIN-om' : `${src.channelCount} kanala`}</span>
                          {src.macAddress && !isMasked && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono">{src.macAddress}</span>
                            </>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums">
                          <span
                            className={
                              expiry.tone === 'expired'
                                ? 'text-red-500 dark:text-red-400 font-medium'
                                : expiry.tone === 'warn'
                                  ? 'text-amber-600 dark:text-amber-300 font-medium'
                                  : expiry.tone === 'ok'
                                    ? 'text-emerald-600 dark:text-emerald-300'
                                    : 'sv-text-muted'
                            }
                          >
                            {expiry.text}
                          </span>
                          <span aria-hidden="true" className="sv-text-muted">
                            ·
                          </span>
                          <span className="sv-text-secondary">{connLabel}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {src.isLocked ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSourcePinPrompt({ sourceId: src.id, action: 'remove_lock' });
                              setSourcePinValue('');
                              setSourcePinError(null);
                            }}
                            title="Ukloni PIN zaštitu s ovog izvora"
                            aria-label="Ukloni PIN zaštitu"
                            className="p-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/50 text-amber-600 dark:text-amber-300"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (hasPlaylistPin) {
                                onLockSourceWithPin(src.id).catch(() => {});
                              } else {
                                setSourcePinPrompt({
                                  sourceId: src.id,
                                  action: 'set_pin_and_lock',
                                });
                                setSourcePinValue('');
                                setSourcePinError(null);
                              }
                            }}
                            title="Zaključaj izvor PIN-om"
                            aria-label="Zaključaj izvor PIN-om"
                            className="p-1.5 rounded-md sv-surface-alt sv-hover border sv-border sv-text-secondary hover:text-amber-500"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {src.sourceType !== 'm3u_file' && (
                          <>
                            <button
                              type="button"
                              onClick={() => onToggleSourceAutoRefresh(src.id)}
                              className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                                src.autoRefresh
                                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                                  : 'sv-surface-alt sv-border sv-text-muted'
                              }`}
                            >
                              {src.autoRefresh ? 'Auto: DA' : 'Auto: NE'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onRefreshSingleSource(src.id)}
                              aria-label="Osvježi izvor"
                              className="p-1.5 rounded-md sv-surface-alt sv-hover border sv-border sv-text-secondary"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            if (src.isLocked && hasPlaylistPin) {
                              setSourcePinPrompt({ sourceId: src.id, action: 'delete_locked' });
                              setSourcePinValue('');
                              setSourcePinError(null);
                            } else {
                              onDeleteSource(src.id);
                            }
                          }}
                          aria-label="Obriši izvor"
                          className="p-1.5 rounded-md sv-surface-alt hover:bg-red-500/15 border sv-border sv-text-muted hover:text-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isPromptOpen && sourcePinPrompt && (
                      <form
                        onSubmit={handleSourcePinConfirm}
                        className="p-3 rounded-lg sv-surface-alt border sv-border space-y-2.5"
                      >
                        <div className="text-xs font-medium sv-text">
                          {sourcePinPrompt.action === 'set_pin_and_lock'
                            ? 'Postavite novi PIN (min. 4 znaka) za zaključavanje ove liste:'
                            : sourcePinPrompt.action === 'remove_lock'
                              ? 'Unesite PIN kako biste trajno uklonili zaštitu s ove liste:'
                              : 'Unesite PIN za potvrdu brisanja zaključane liste:'}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="password"
                            autoFocus
                            autoComplete="off"
                            value={sourcePinValue}
                            onChange={(e) => setSourcePinValue(e.target.value)}
                            placeholder="Unesite PIN..."
                            className="flex-1 min-w-[140px] sv-surface border sv-border focus:border-blue-500 rounded-lg px-3 py-1.5 text-xs sv-text outline-none"
                          />
                          <button
                            type="submit"
                            disabled={sourcePinBusy}
                            className="px-3 py-1.5 text-xs font-medium sv-accent-bg disabled:opacity-50 rounded-lg whitespace-nowrap"
                          >
                            Potvrdi
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSourcePinPrompt(null);
                              setSourcePinValue('');
                              setSourcePinError(null);
                            }}
                            className="px-3 py-1.5 text-xs font-medium sv-surface sv-hover border sv-border sv-text-secondary rounded-lg whitespace-nowrap"
                          >
                            Odustani
                          </button>
                        </div>
                        {sourcePinError && (
                          <div className="text-[11px] text-red-500 dark:text-red-400">{sourcePinError}</div>
                        )}
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Saved EPG Sources with Enable / Disable switches */}
        <div className="sv-surface border sv-border rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b sv-border flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 sv-accent-text" />
              <h3 className="text-sm font-semibold sv-text">EPG izvori</h3>
              <span className="text-xs sv-text-muted tabular-nums">
                ({epgSources.filter((e) => e.enabled).length}/{epgSources.length})
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                disabled={isLoadingEpg || sources.length === 0}
                onClick={() => {
                  onRunSmartEpg().catch(() => {});
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Sparkles className={`w-3.5 h-3.5 ${isLoadingEpg ? 'animate-pulse' : ''}`} />
                Pametni Auto-EPG
              </button>
              <button
                type="button"
                onClick={onOpenEpgTab}
                className="text-xs font-medium sv-accent-text hover:opacity-80 whitespace-nowrap shrink-0"
              >
                Dodaj / Uredi u EPG vodiču
              </button>
            </div>
          </div>

          {epgSources.length === 0 ? (
            <div className="p-6 text-center text-xs sv-text-muted">
              Nema dodanih EPG izvora. Dodajte listu s xml_plus vodičem ili dodatni XMLTV izvor u EPG vodiču.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {epgSources.map((epg) => (
                <div
                  key={epg.id}
                  className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    epg.enabled ? '' : 'opacity-65'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium sv-text truncate">
                        {epg.name}
                      </span>
                      {epg.isPrimary && (
                        <span className="text-[11px] font-semibold sv-accent-text">
                          · Primarni
                        </span>
                      )}
                    </div>
                    {epg.url && (
                      <div className="text-[11px] font-mono sv-text-muted truncate">
                        {epg.url}
                      </div>
                    )}
                    <div className="text-[11px] sv-text-muted tabular-nums">
                      {epg.programCount} emisija
                      {epg.errorMsg && <span className="text-red-500 dark:text-red-400"> · {epg.errorMsg}</span>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {!epg.isPrimary && (
                      <button
                        type="button"
                        onClick={() => onSetPrimaryEpgSource(epg.id)}
                        title="Postavi kao primarni EPG"
                        className="p-1.5 rounded-md sv-surface-alt sv-hover border sv-border text-amber-500 dark:text-amber-400"
                      >
                        <Star className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      role="switch"
                      aria-checked={epg.enabled}
                      onClick={() => onToggleEpgSource(epg.id)}
                      className={`inline-flex items-center gap-2 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        epg.enabled
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                          : 'sv-surface-alt sv-border sv-text-muted'
                      }`}
                    >
                      <span
                        className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
                          epg.enabled ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-2.5 w-2.5 transform rounded-full bg-white transition-transform ${
                            epg.enabled ? 'translate-x-3' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                      {epg.enabled ? 'Omogućen' : 'Onemogućen'}
                    </button>

                    {epg.url && (
                      <button
                        type="button"
                        disabled={isLoadingEpg}
                        onClick={() => {
                          onRefreshEpgSource(epg.id).catch(() => {});
                        }}
                        aria-label="Osvježi EPG izvor"
                        className="p-1.5 rounded-md sv-surface-alt sv-hover border sv-border sv-text-secondary disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onDeleteEpgSource(epg.id)}
                      aria-label="Obriši EPG izvor"
                      className="p-1.5 rounded-md sv-surface-alt hover:bg-red-500/15 border sv-border sv-text-muted hover:text-red-500"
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

      {/* Right Column: UI Theme + Video/Player Settings */}
      <div className="lg:col-span-5 space-y-5 sm:space-y-6">
        {/* UI Appearance & Theme Switcher */}
        <div className="sv-surface border sv-border rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 sv-accent-text" />
              <h2 className="text-base font-semibold sv-text">
                Izgled sučelja i tema
              </h2>
            </div>
            <span className="text-xs sv-text-muted">{UI_THEME_OPTIONS.length} tema</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {UI_THEME_OPTIONS.map((themeOpt) => {
              const isSelected = settings.uiTheme === themeOpt.id;
              return (
                <button
                  key={themeOpt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ uiTheme: themeOpt.id })}
                  className={`p-3 rounded-lg border text-left transition-all ${
                    isSelected
                      ? 'sv-accent-soft border-blue-500 ring-1 ring-blue-500/50'
                      : 'sv-surface-alt sv-border sv-hover'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-1">
                      <span
                        className="w-4 h-4 rounded-sm border border-slate-500/40"
                        style={{ backgroundColor: themeOpt.bgHex }}
                      />
                      <span
                        className="w-4 h-4 rounded-sm border border-slate-500/40"
                        style={{ backgroundColor: themeOpt.surfaceHex }}
                      />
                      <span
                        className="w-4 h-4 rounded-sm"
                        style={{ backgroundColor: themeOpt.accentHex }}
                      />
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 sv-accent-text shrink-0" />}
                  </div>
                  <div className="text-xs font-semibold sv-text">{themeOpt.label}</div>
                  <div className="text-[11px] sv-text-muted">{themeOpt.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="sv-surface border sv-border rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold sv-text">
              Postavke ažuriranja i playera
            </h2>
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onRefreshAllSources}
              className="inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] text-xs font-medium sv-accent-bg disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              {isRefreshing ? 'Osvježavanje...' : 'Ručno osvježi sve'}
            </button>
          </div>

          <div className="space-y-3 pt-2 border-t sv-border">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoRefreshOnStart}
                onChange={(e) =>
                  onUpdateSettings({ autoRefreshOnStart: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 sv-surface-alt text-blue-600"
              />
              <div className="space-y-0.5">
                <span className="block text-sm font-medium sv-text">
                  Automatsko ažuriranje pri pokretanju aplikacije
                </span>
                <span className="block text-xs sv-text-muted">
                  Jednom osvježava aktivne URL liste i XMLTV vodič pri pokretanju (ako su stariji od 15 min).
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.hideAdultContent}
                onChange={(e) =>
                  onUpdateSettings({ hideAdultContent: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 sv-surface-alt text-blue-600"
              />
              <div className="space-y-0.5">
                <span className="block text-sm font-medium sv-text">
                  Sakrij Adult / XXX liste, kategorije i kanale (18+)
                </span>
                <span className="block text-xs sv-text-muted">
                  Uklanja Adult, XXX, 18+ i erotske kanale, grupe i VOD/serije iz prikaza i EPG vodiča.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.prefer4k}
                onChange={(e) =>
                  onUpdateSettings({ prefer4k: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 sv-surface-alt text-blue-600"
              />
              <div className="space-y-0.5">
                <span className="block text-sm font-medium sv-text">
                  Podrška za 4K UHD (2160p) i HEVC dekodiranje
                </span>
                <span className="block text-xs sv-text-muted">
                  Onemogućuje spuštanje rezolucije na veličinu prozora, povećava HLS/DASH/TS buffer i daje prednost 4K kanalima.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.tvRemoteMode}
                onChange={(e) =>
                  onUpdateSettings({ tvRemoteMode: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 sv-surface-alt text-blue-600"
              />
              <div className="space-y-0.5">
                <span className="inline-flex items-center gap-1.5 text-sm font-medium sv-text">
                  <Tv className="w-3.5 h-3.5 sv-accent-text" />
                  Android TV / Fire TV daljinski način (D-Pad)
                </span>
                <span className="block text-xs sv-text-muted">
                  Naglašeni obrub fokusa za daljinski upravljač, OK za cijeli zaslon te strelice gore/dolje za prebacivanje kanala.
                </span>
              </div>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">
                  Preferirani format toka
                </label>
                <select
                  value={settings.preferredFormat}
                  onChange={(e) =>
                    onUpdateSettings({ preferredFormat: e.target.value as StreamFormat })
                  }
                  className="w-full sv-surface-alt border sv-border rounded-lg px-3 py-2 text-sm sv-text outline-none"
                >
                  <option value="auto">Automatski (.m3u8 / .ts / .mpd / RTSP)</option>
                  <option value="m3u8">HLS (.m3u8)</option>
                  <option value="ts">MPEG-TS (.ts)</option>
                  <option value="dash">MPEG-DASH (.mpd)</option>
                  <option value="rtsp">RTSP (rtsp://)</option>
                  <option value="mp4">MP4 (.mp4)</option>
                  <option value="mkv">Matroska (.mkv)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium sv-text-secondary">
                  Playback Engine (Media3 / libmpv / VLC)
                </label>
                <select
                  value={settings.playerEngine}
                  onChange={(e) =>
                    onUpdateSettings({ playerEngine: e.target.value as PlayerEngine })
                  }
                  className="w-full sv-surface-alt border sv-border rounded-lg px-3 py-2 text-sm sv-text outline-none"
                >
                  <option value="media3_exoplayer">
                    Media3 (ExoPlayer) — HLS, DASH & RTSP
                  </option>
                  <option value="media_kit">
                    libmpv (FFmpeg) — .ts, .mkv & 4K HEVC
                  </option>
                  <option value="vlc">
                    VLC Player (libVLC) — Fire TV & Android TV
                  </option>
                </select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="block text-xs font-medium sv-text-secondary">
                  Dekoder videa (HW / HW+ / SW)
                </label>
                <select
                  value={settings.decoderMode}
                  onChange={(e) =>
                    onUpdateSettings({ decoderMode: e.target.value as DecoderMode })
                  }
                  className="w-full sv-surface-alt border sv-border rounded-lg px-3 py-2 text-sm sv-text outline-none"
                >
                  <option value="auto">Automatski (Preporučeno · HW kada je dostupan)</option>
                  <option value="hw">Hardware (HW) — MediaCodec / GPU niska potrošnja</option>
                  <option value="hw_plus">
                    Hardware+ (HW+) — Prošireni 4K HEVC / .ts / RTSP passthrough
                  </option>
                  <option value="sw">Software (SW) — FFmpeg CPU fallback za starije uređaje</option>
                </select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="block text-xs font-medium sv-text-secondary">
                  GPU Upscaling rezolucije i čišćenje zrna (24&quot; monitor / 65&quot; 4K TV)
                </label>
                <select
                  value={settings.videoUpscaleMode}
                  onChange={(e) =>
                    onUpdateSettings({ videoUpscaleMode: e.target.value as VideoUpscaleMode })
                  }
                  className="w-full sv-surface-alt border sv-border rounded-lg px-3 py-2 text-sm sv-text outline-none"
                >
                  {UPSCALE_MODE_ORDER.map((modeId) => (
                    <option key={modeId} value={modeId}>
                      {UPSCALE_MODE_META[modeId].label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] sv-text-muted leading-relaxed">
                  {UPSCALE_MODE_META[settings.videoUpscaleMode].description}
                </p>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <p className="text-[11px] sv-text-muted leading-relaxed">
                  <span className="sv-text-secondary font-medium">Media3 (ExoPlayer)</span> podržava HLS, MPEG-DASH (.mpd) i RTSP uz hardversko <span className="sv-text-secondary font-medium">HW / HW+</span> dekodiranje, dok <span className="sv-text-secondary font-medium">MPEG-TS (.ts)</span> i <span className="sv-text-secondary font-medium">4K UHD</span> rade na Android mobitelima, tabletima, Android TV-u i Fire TV uređajima.
                </p>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="block text-xs font-medium sv-text-secondary">
                  Naziv ovog uređaja
                </label>
                <input
                  type="text"
                  value={settings.activeDeviceName}
                  onChange={(e) =>
                    onUpdateSettings({ activeDeviceName: e.target.value })
                  }
                  placeholder="Npr. Fire TV Stick 4K / Dnevni TV Box"
                  className="w-full sv-surface-alt border sv-border rounded-lg px-3 py-2 text-sm sv-text outline-none"
                />
              </div>
            </div>

            {lastGlobalRefreshIso && (
              <p className="text-xs sv-text-muted tabular-nums pt-1">
                Zadnje osvježavanje:{' '}
                {new Date(lastGlobalRefreshIso).toLocaleString('hr-HR')}
              </p>
            )}
          </div>

          <div className="sv-surface border rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold sv-text flex items-center gap-2">
                <Tv className="w-4 h-4 sv-accent-text" />
                Android TV & Fire TV (APK paket i poslužitelj)
              </h3>
              <span className="text-[11px] px-2.5 py-0.5 rounded-full sv-accent-soft sv-accent-text font-medium">
                {isPackagedTv ? 'Pokrenuto u Android TV APK-u' : 'Web / TV Box sučelje'}
              </span>
            </div>

            <p className="text-xs sv-text-muted leading-relaxed">
              Projekt je zapakiran kao nativni Android TV / Amazon Fire TV projekt (<span className="font-mono sv-text-secondary">android/</span>) s Leanback pokretačem, D-Pad upravljanjem i GitHub Actions gradnjom APK datoteke. Unutar APK-a možete postaviti adresu vašeg poslužitelja za FFmpeg, EPG i proxy:
            </p>

            <div className="space-y-2">
              <label className="block text-xs font-medium sv-text-secondary">
                Backend poslužitelj (API URL za APK)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  placeholder="https://wizardiptv-player.onrender.com ili http://192.168.1.50:3000"
                  className="flex-1 sv-surface-alt border sv-border rounded-lg px-3 py-2 text-xs font-mono sv-text outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const saved =
                      (window as BackendWin).__WIZARD_SET_API_BASE__?.(backendUrlInput) ||
                      backendUrlInput.trim().replace(/\/+$/, '');
                    setBackendUrlInput(saved);
                    setBackendStatusMsg(`Spremljeno: ${saved}`);
                  }}
                  className="px-3 py-2 text-xs font-medium sv-accent-bg rounded-lg transition-colors whitespace-nowrap"
                >
                  Spremi URL
                </button>
                <button
                  type="button"
                  disabled={testingBackend}
                  onClick={async () => {
                    const target = backendUrlInput.trim().replace(/\/+$/, '');
                    if (!/^https?:\/\//i.test(target)) {
                      setBackendStatusMsg('Unesite ispravan http:// ili https:// URL.');
                      return;
                    }
                    setTestingBackend(true);
                    setBackendStatusMsg('Provjera veze s poslužiteljem...');
                    try {
                      const res = await fetch(`${target}/api/iptv/probe-stream`, {
                        method: 'GET',
                      });
                      const data = (await res.json().catch(() => ({}))) as { error?: string };
                      if (res.status === 400 || res.ok || data.error) {
                        setBackendStatusMsg(`Poslužitelj je dostupan (HTTP ${res.status}).`);
                      } else {
                        setBackendStatusMsg(`Poslužitelj je odgovorio s HTTP ${res.status}.`);
                      }
                    } catch (err) {
                      setBackendStatusMsg(
                        err instanceof Error
                          ? `Veza nije uspjela: ${err.message}`
                          : 'Poslužitelj nije dostupan.',
                      );
                    } finally {
                      setTestingBackend(false);
                    }
                  }}
                  className="px-3 py-2 text-xs font-medium sv-surface-alt sv-hover border sv-border-strong sv-text-secondary rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {testingBackend ? 'Provjera...' : 'Testiraj'}
                </button>
              </div>
              {backendStatusMsg && (
                <p className="text-[11px] sv-accent-text">{backendStatusMsg}</p>
              )}
            </div>

            <div className="sv-surface-alt border sv-border rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium sv-text-secondary">
                  Izrada i instalacija APK-a na Fire TV / Android TV Box
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const cmd =
                      'npm run android:sync && cd android && gradle assembleDebug && adb install -r app/build/outputs/apk/debug/app-debug.apk';
                    navigator.clipboard.writeText(cmd).catch(() => {});
                    setAdbCmdCopied(true);
                    setTimeout(() => setAdbCmdCopied(false), 1600);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] sv-surface border sv-border-strong sv-text-secondary rounded sv-hover"
                >
                  {adbCmdCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {adbCmdCopied ? 'Kopirano' : 'Kopiraj naredbu'}
                </button>
              </div>
              <ol className="text-[11px] sv-text-muted space-y-1 list-decimal list-inside leading-relaxed">
                <li>
                  Na GitHubu pokrenite workflow <span className="font-mono sv-text-secondary">Build Fire TV &amp; Android TV APK</span> i preuzmite gotov <span className="font-mono sv-text-secondary">.apk</span> (ili otvorite mapu <span className="font-mono sv-text-secondary">android/</span> u Android Studiju).
                </li>
                <li>
                  Na Fire TV-u uključite <span className="sv-text-secondary">Developer Options → ADB Debugging</span> i <span className="sv-text-secondary">Apps from Unknown Sources</span>.
                </li>
                <li>
                  Instalirajte putem <span className="font-mono sv-text-secondary">adb install -r</span> ili aplikacije <span className="sv-text-secondary">Downloader</span>.
                </li>
              </ol>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
