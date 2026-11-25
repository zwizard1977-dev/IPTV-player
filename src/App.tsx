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
import { RefreshCw } from 'lucide-react';
import { CloudVaultView } from './components/CloudVaultView';
import { EpgGuideView } from './components/EpgGuideView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FlutterProjectView } from './components/FlutterProjectView';
import { LiveTvView } from './components/LiveTvView';
import { SourcesSettingsView } from './components/SourcesSettingsView';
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
  EpgProgram,
  PlaylistSource,
  UserSettings,
  VaultKeyEntry,
} from './types/iptv';
import { decryptTextAesGcm, encryptTextAesGcm } from './utils/crypto';
import {
  getPublicTestPlaylistAndEpg,
  parseM3uClient,
  parseXmltvClient,
} from './utils/m3uParser';

const STORAGE_KEYS = {
  sources: 'sv_iptv_sources_v1',
  channels: 'sv_iptv_channels_v1',
  favorites: 'sv_iptv_favorites_v1',
  settings: 'sv_iptv_settings_v1',
  epg: 'sv_iptv_epg_v1',
  vault: 'sv_iptv_vault_v1',
  pinCheck: 'sv_iptv_pin_check_v1',
};

const DEFAULT_SETTINGS: UserSettings = {
  autoRefreshOnStart: true,
  preferredFormat: 'auto',
  playerEngine: 'media3_exoplayer',
  defaultEpgUrl: '',
  activeDeviceName: 'Glavni TV Box',
  useStreamProxy: false,
};

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function StreamVaultApp() {
  const [activeTab, setActiveTab] = useState<AppTab>('live');
  const [sources, setSources] = useState<PlaylistSource[]>(() =>
    readLocalJson(STORAGE_KEYS.sources, []),
  );
  const [channels, setChannels] = useState<Channel[]>(() =>
    readLocalJson(STORAGE_KEYS.channels, []),
  );
  const [favorites, setFavorites] = useState<string[]>(() =>
    readLocalJson(STORAGE_KEYS.favorites, []),
  );
  const [settings, setSettings] = useState<UserSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...readLocalJson<Partial<UserSettings>>(STORAGE_KEYS.settings, {}),
  }));
  const [epgPrograms, setEpgPrograms] = useState<EpgProgram[]>(() =>
    readLocalJson(STORAGE_KEYS.epg, []),
  );
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);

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

  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Persist locally (mirrors SharedPreferences)
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.sources, JSON.stringify(sources));
  }, [sources]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.channels, JSON.stringify(channels));
  }, [channels]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.epg, JSON.stringify(epgPrograms.slice(0, 1500)));
  }, [epgPrograms]);

  useEffect(() => {
    localStorage.setItem(
      STORAGE_KEYS.vault,
      JSON.stringify(
        vaultEntries.map(({ secretValue: _stripped, ...persisted }) => persisted),
      ),
    );
  }, [vaultEntries]);

  // Select first channel if none active
  useEffect(() => {
    if (!activeChannel && channels.length > 0) {
      setActiveChannel(channels[0]);
    }
  }, [activeChannel, channels]);

  // Fetch EPG XMLTV via backend SSRF-safe proxy
  const fetchEpgFromUrl = useCallback(async (url: string) => {
    setIsLoadingEpg(true);
    try {
      const res = await fetch('/api/iptv/fetch-epg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = (await res.json()) as { programs?: EpgProgram[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Dohvaćanje XMLTV EPG-a nije uspjelo.');
      setEpgPrograms(data.programs || []);
      setSettings((prev) => ({ ...prev, defaultEpgUrl: url }));
    } finally {
      setIsLoadingEpg(false);
    }
  }, []);

  const refreshSingleSource = useCallback(
    async (source: PlaylistSource): Promise<Channel[]> => {
      if (source.sourceType === 'm3u_url' && source.url) {
        const res = await fetch('/api/iptv/fetch-m3u', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: source.url, sourceId: source.id }),
        });
        const data = (await res.json()) as {
          channels?: Channel[];
          detectedEpgUrl?: string;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'M3U osvježavanje neuspješno.');
        const fetched = data.channels || [];
        if (source.epgUrl) {
          fetchEpgFromUrl(source.epgUrl).catch(() => {});
        } else if (data.detectedEpgUrl) {
          fetchEpgFromUrl(data.detectedEpgUrl).catch(() => {});
        }
        return fetched;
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
        const data = (await res.json()) as {
          channels?: Channel[];
          epgUrl?: string;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'Xtream osvježavanje neuspješno.');
        if (data.epgUrl) fetchEpgFromUrl(data.epgUrl).catch(() => {});
        return data.channels || [];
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
        const data = (await res.json()) as { channels?: Channel[]; error?: string };
        if (!res.ok) throw new Error(data.error || 'Stalker osvježavanje neuspješno.');
        return data.channels || [];
      }

      return [];
    },
    [fetchEpgFromUrl],
  );

  const handleRefreshAllSources = useCallback(async () => {
    const currentSources = sourcesRef.current;
    if (currentSources.length === 0) return;
    setIsRefreshing(true);
    try {
      const updatedSources: PlaylistSource[] = [];
      const mergedChannels: Channel[] = [];

      for (const src of currentSources) {
        if (src.sourceType === 'm3u_file') {
          updatedSources.push(src);
          if (src.rawM3uContent) {
            const parsed = parseM3uClient(src.rawM3uContent, src.id);
            mergedChannels.push(...parsed.channels);
          }
          continue;
        }
        try {
          const fresh = await refreshSingleSource(src);
          mergedChannels.push(...fresh);
          updatedSources.push({
            ...src,
            channelCount: fresh.length,
            lastRefreshedIso: new Date().toISOString(),
          });
        } catch {
          updatedSources.push(src);
        }
      }

      if (mergedChannels.length > 0) {
        setChannels((prev) => {
          const fileChannels = prev.filter(
            (c) =>
              currentSources.find((s) => s.id === c.sourceId)?.sourceType === 'm3u_file' &&
              !mergedChannels.some((mc) => mc.id === c.id),
          );
          return [...mergedChannels, ...fileChannels];
        });
      }
      setSources(updatedSources);
      if (settingsRef.current.defaultEpgUrl) {
        await fetchEpgFromUrl(settingsRef.current.defaultEpgUrl).catch(() => {});
      }
      setLastGlobalRefreshIso(new Date().toISOString());
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchEpgFromUrl, refreshSingleSource]);

  // Auto-refresh on launch AND whenever user re-enters the app (visibilitychange)
  useEffect(() => {
    if (settings.autoRefreshOnStart && sourcesRef.current.length > 0) {
      handleRefreshAllSources().catch(() => {});
    }
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        settingsRef.current.autoRefreshOnStart &&
        sourcesRef.current.length > 0
      ) {
        handleRefreshAllSources().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [handleRefreshAllSources, settings.autoRefreshOnStart]);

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
              preferredFormat: settingsRef.current.preferredFormat,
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
            map.set(cs.id, { ...existing, ...cs });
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

  // Source actions
  const handleAddM3uUrl = async (payload: {
    name: string;
    url: string;
    epgUrl?: string;
    autoRefresh: boolean;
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
    };
    const fetched = await refreshSingleSource(newSource);
    const finalized: PlaylistSource = {
      ...newSource,
      channelCount: fetched.length,
      lastRefreshedIso: new Date().toISOString(),
    };
    setSources((prev) => [...prev, finalized]);
    setChannels((prev) => [...prev, ...fetched]);
    if (fetched[0]) setActiveChannel(fetched[0]);
    await syncSourceToFirestore(finalized);
  };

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
    setSources((prev) => [...prev, src]);
    setChannels((prev) => [...prev, ...parsed.channels]);
    setActiveChannel(parsed.channels[0]);
    if (parsed.detectedEpgUrl) {
      fetchEpgFromUrl(parsed.detectedEpgUrl).catch(() => {});
    }
    await syncSourceToFirestore(src);
  };

  const handleAddXtream = async (payload: {
    name: string;
    serverUrl: string;
    username: string;
    password: string;
    autoRefresh: boolean;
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
    };
    const fetched = await refreshSingleSource(src);
    const finalized: PlaylistSource = {
      ...src,
      channelCount: fetched.length,
      lastRefreshedIso: new Date().toISOString(),
    };
    setSources((prev) => [...prev, finalized]);
    setChannels((prev) => [...prev, ...fetched]);
    if (fetched[0]) setActiveChannel(fetched[0]);
    await syncSourceToFirestore(finalized);
  };

  const handleAddStalker = async (payload: {
    name: string;
    portalUrl: string;
    macAddress: string;
    autoRefresh: boolean;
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
    };
    const fetched = await refreshSingleSource(src);
    const finalized: PlaylistSource = {
      ...src,
      channelCount: fetched.length,
      lastRefreshedIso: new Date().toISOString(),
    };
    setSources((prev) => [...prev, finalized]);
    setChannels((prev) => [...prev, ...fetched]);
    if (fetched[0]) setActiveChannel(fetched[0]);
    await syncSourceToFirestore(finalized);
  };

  const handleLoadTestStreams = () => {
    const { m3uText, xmltvText } = getPublicTestPlaylistAndEpg();
    const id = 'public_test_hls';
    const parsedM3u = parseM3uClient(m3uText, id);
    const parsedEpg = parseXmltvClient(xmltvText);

    const testSource: PlaylistSource = {
      id,
      name: 'Javni Testni Streamovi (HLS & MP4)',
      sourceType: 'm3u_file',
      autoRefresh: false,
      channelCount: parsedM3u.channels.length,
      lastRefreshedIso: new Date().toISOString(),
      rawM3uContent: m3uText,
    };

    setSources((prev) => [
      ...prev.filter((s) => s.id !== id),
      testSource,
    ]);
    setChannels((prev) => [
      ...prev.filter((c) => c.sourceId !== id),
      ...parsedM3u.channels,
    ]);
    setEpgPrograms(parsedEpg);
    setActiveChannel(parsedM3u.channels[0]);
  };

  const handleUpdateSettings = async (partial: Partial<UserSettings>) => {
    const next = { ...settings, ...partial };
    setSettings(next);
    if (user) {
      const path = `users/${user.uid}`;
      try {
        await updateDoc(doc(db, path), {
          autoRefreshOnStart: next.autoRefreshOnStart,
          preferredFormat: next.preferredFormat,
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
      const checkEnvelope = await encryptTextAesGcm('STREAMVAULT_OK', pin);
      localStorage.setItem(STORAGE_KEYS.pinCheck, JSON.stringify(checkEnvelope));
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
      if (verified !== 'STREAMVAULT_OK') return false;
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

  const navItems: Array<{ id: AppTab; label: string }> = [
    { id: 'live', label: 'TV Uživo' },
    { id: 'vod', label: 'VOD' },
    { id: 'series', label: 'Serije' },
    { id: 'epg', label: 'EPG Vodič' },
    { id: 'sources', label: 'Izvori i Liste' },
    { id: 'vault', label: 'Cloud i Ključevi' },
    { id: 'flutter', label: 'Flutter Projekt' },
  ];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#0B0F17]/95 backdrop-blur border-b border-slate-800/90">
        <div className="max-w-[1440px] mx-auto px-6 py-3.5 flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 text-left"
          >
            StreamVault IPTV
          </button>

          <nav className="hidden md:flex items-center gap-5">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 pb-0.5 border-b-2 ${
                  activeTab === item.id
                    ? 'text-white border-blue-500'
                    : 'text-slate-400 border-transparent hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={handleRefreshAllSources}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Osvježi liste
            </button>
          </div>
        </div>

        {/* Mobile navigation row */}
        <div className="md:hidden border-t border-slate-800/80 px-4 py-2 flex items-center gap-3 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`text-xs font-medium px-2.5 py-1.5 rounded-md whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {(activeTab === 'live' || activeTab === 'vod' || activeTab === 'series') && (
          <LiveTvView
            mode={activeTab}
            channels={channels}
            epgPrograms={epgPrograms}
            activeChannel={activeChannel}
            favorites={favorites}
            preferredFormat={settings.preferredFormat}
            playerEngine={settings.playerEngine}
            useStreamProxy={settings.useStreamProxy}
            onSelectChannel={setActiveChannel}
            onToggleFavorite={(chId) =>
              setFavorites((prev) =>
                prev.includes(chId) ? prev.filter((id) => id !== chId) : [...prev, chId],
              )
            }
            onToggleProxy={() =>
              handleUpdateSettings({ useStreamProxy: !settings.useStreamProxy })
            }
            onToggleEngine={() =>
              handleUpdateSettings({
                playerEngine:
                  settings.playerEngine === 'media3_exoplayer'
                    ? 'media_kit'
                    : settings.playerEngine === 'media_kit'
                      ? 'vlc'
                      : 'media3_exoplayer',
              })
            }
            onLoadTestStreams={handleLoadTestStreams}
            onOpenEpgTab={() => setActiveTab('epg')}
            onOpenSourcesTab={() => setActiveTab('sources')}
            onOpenFlutterTab={() => setActiveTab('flutter')}
          />
        )}

        {activeTab === 'epg' && (
          <EpgGuideView
            channels={channels}
            epgPrograms={epgPrograms}
            defaultEpgUrl={settings.defaultEpgUrl}
            isLoadingEpg={isLoadingEpg}
            onFetchEpgUrl={fetchEpgFromUrl}
            onUploadXmltvFile={async (file) => {
              const text = await file.text();
              setEpgPrograms(parseXmltvClient(text));
            }}
            onTuneChannel={(ch) => {
              setActiveChannel(ch);
              setActiveTab('live');
            }}
          />
        )}

        {activeTab === 'sources' && (
          <SourcesSettingsView
            sources={sources}
            settings={settings}
            isRefreshing={isRefreshing}
            lastGlobalRefreshIso={lastGlobalRefreshIso}
            onAddM3uUrl={handleAddM3uUrl}
            onUploadM3uFile={handleUploadM3uFile}
            onAddXtream={handleAddXtream}
            onAddStalker={handleAddStalker}
            onRefreshSingleSource={async (sourceId) => {
              const target = sources.find((s) => s.id === sourceId);
              if (!target) return;
              setIsRefreshing(true);
              try {
                const fresh = await refreshSingleSource(target);
                setChannels((prev) => [
                  ...prev.filter((c) => c.sourceId !== sourceId),
                  ...fresh,
                ]);
                const updated: PlaylistSource = {
                  ...target,
                  channelCount: fresh.length,
                  lastRefreshedIso: new Date().toISOString(),
                };
                setSources((prev) => prev.map((s) => (s.id === sourceId ? updated : s)));
                await syncSourceToFirestore(updated);
              } finally {
                setIsRefreshing(false);
              }
            }}
            onRefreshAllSources={handleRefreshAllSources}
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
              if (user) {
                const path = `users/${user.uid}/playlists/${sourceId}`;
                try {
                  await deleteDoc(doc(db, path));
                } catch (err) {
                  handleFirestoreError(err, OperationType.DELETE, path);
                }
              }
            }}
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
              epgSources: settings.defaultEpgUrl ? [settings.defaultEpgUrl] : [],
            })}
            onApplyRestoredBundle={async (bundle) => {
              if (bundle.settings) setSettings(bundle.settings);
              if (Array.isArray(bundle.sources)) setSources(bundle.sources);
              if (Array.isArray(bundle.favorites)) setFavorites(bundle.favorites);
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

        {activeTab === 'flutter' && <FlutterProjectView />}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StreamVaultApp />
    </ErrorBoundary>
  );
}
