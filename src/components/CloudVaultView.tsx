import { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Cloud,
  CloudUpload,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileUp,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react';
import type {
  BackupBundle,
  CloudBackupRecord,
  UserSettings,
  VaultKeyEntry,
} from '../types/iptv';
import {
  decryptTextAesGcm,
  encryptTextAesGcm,
  generateStrongDecryptionKey,
} from '../utils/crypto';

interface CloudVaultViewProps {
  user: User | null;
  authReady: boolean;
  cloudSyncStatus: string | null;
  cloudBackups: CloudBackupRecord[];
  vaultEntries: VaultKeyEntry[];
  masterPinSet: boolean;
  isVaultUnlocked: boolean;
  activeDecryptionKey: string;
  settings: UserSettings;
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSyncNowToCloud: () => Promise<void>;
  onBuildBackupBundle: () => BackupBundle;
  onApplyRestoredBundle: (bundle: BackupBundle) => Promise<void>;
  onSaveCloudBackup: (record: {
    label: string;
    isEncrypted: boolean;
    algorithm: 'AES-256-GCM' | 'NONE';
    salt?: string;
    iv?: string;
    cipherPayload: string;
    itemCount: number;
  }) => Promise<void>;
  onDeleteCloudBackup: (backupId: string) => Promise<void>;
  onSetOrUnlockMasterPin: (pin: string) => Promise<boolean>;
  onLockVault: () => void;
  onSaveVaultKey: (payload: {
    title: string;
    category: VaultKeyEntry['category'];
    identifier?: string;
    secretValue: string;
    hint?: string;
  }) => Promise<void>;
  onDeleteVaultKey: (keyId: string) => Promise<void>;
  onSetActiveDecryptionKey: (key: string) => void;
}

export function CloudVaultView({
  user,
  authReady,
  cloudSyncStatus,
  cloudBackups,
  vaultEntries,
  masterPinSet,
  isVaultUnlocked,
  activeDecryptionKey,
  settings,
  onGoogleSignIn,
  onSignOut,
  onSyncNowToCloud,
  onBuildBackupBundle,
  onApplyRestoredBundle,
  onSaveCloudBackup,
  onDeleteCloudBackup,
  onSetOrUnlockMasterPin,
  onLockVault,
  onSaveVaultKey,
  onDeleteVaultKey,
  onSetActiveDecryptionKey,
}: CloudVaultViewProps) {
  // Backup state
  const [backupLabel, setBackupLabel] = useState('TV Box Sigurnosna Kopija');
  const [encryptBackup, setEncryptBackup] = useState(true);
  const [backupKeyInput, setBackupKeyInput] = useState(activeDecryptionKey);
  const [restoreKeyInput, setRestoreKeyInput] = useState(activeDecryptionKey);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [busyBackup, setBusyBackup] = useState(false);

  // Vault state
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [newKeyTitle, setNewKeyTitle] = useState('Glavni ključ za dekripciju');
  const [newKeyCat, setNewKeyCat] =
    useState<VaultKeyEntry['category']>('decryption_key');
  const [newKeyIdentifier, setNewKeyIdentifier] = useState('');
  const [newKeySecret, setNewKeySecret] = useState('');
  const [newKeyHint, setNewKeyHint] = useState('');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const prepareEnvelope = async () => {
    const bundle = onBuildBackupBundle();
    const json = JSON.stringify(bundle);
    const itemCount = bundle.sources.length + bundle.favorites.length;

    if (!encryptBackup) {
      return {
        envelope: {
          version: 1,
          isEncrypted: false,
          algorithm: 'NONE' as const,
          cipherPayload: btoa(unescape(encodeURIComponent(json))),
          deviceName: settings.activeDeviceName,
          exportedAt: bundle.exportedAt,
        },
        itemCount,
      };
    }

    const effectiveKey = backupKeyInput.trim() || activeDecryptionKey;
    if (!effectiveKey || effectiveKey.length < 4) {
      throw new Error(
        'Unesite ili generirajte ključ za enkripciju prije izrade sigurnosne kopije.',
      );
    }

    const encrypted = await encryptTextAesGcm(json, effectiveKey);
    return {
      envelope: {
        version: 1,
        isEncrypted: true,
        algorithm: encrypted.algorithm,
        salt: encrypted.salt,
        iv: encrypted.iv,
        cipherPayload: encrypted.cipherPayload,
        deviceName: settings.activeDeviceName,
        exportedAt: bundle.exportedAt,
      },
      itemCount,
    };
  };

  const handleExportLocal = async () => {
    setBusyBackup(true);
    setBackupFeedback(null);
    try {
      const { envelope } = await prepareEnvelope();
      const blob = new Blob([JSON.stringify(envelope, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `streamvault_backup_${new Date().toISOString().slice(0, 10)}.iptvbak`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupFeedback({
        type: 'ok',
        text: encryptBackup
          ? 'AES-256-GCM šifrirana sigurnosna kopija preuzeta na lokalni spremnik.'
          : 'Sigurnosna kopija preuzeta na lokalni spremnik.',
      });
    } catch (err) {
      setBackupFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Izvoz nije uspio.',
      });
    } finally {
      setBusyBackup(false);
    }
  };

  const handleExportCloud = async () => {
    setBusyBackup(true);
    setBackupFeedback(null);
    try {
      if (!user) throw new Error('Prijavite se Google računom za cloud sigurnosnu kopiju.');
      const { envelope, itemCount } = await prepareEnvelope();
      await onSaveCloudBackup({
        label: backupLabel.trim() || 'Cloud Kopija',
        isEncrypted: envelope.isEncrypted,
        algorithm: envelope.algorithm,
        salt: 'salt' in envelope ? envelope.salt : undefined,
        iv: 'iv' in envelope ? envelope.iv : undefined,
        cipherPayload: envelope.cipherPayload,
        itemCount,
      });
      setBackupFeedback({
        type: 'ok',
        text: 'Sigurnosna kopija sigurno je spremljena na vaš Cloud račun.',
      });
    } catch (err) {
      setBackupFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Cloud izvoz nije uspio.',
      });
    } finally {
      setBusyBackup(false);
    }
  };

  const decryptAndRestoreEnvelope = async (envelope: {
    isEncrypted: boolean;
    salt?: string;
    iv?: string;
    cipherPayload: string;
  }) => {
    let rawJson: string;
    if (envelope.isEncrypted) {
      const key = restoreKeyInput.trim() || activeDecryptionKey;
      if (!key) {
        throw new Error(
          'Ova kopija je šifrirana. Unesite ključ za dekripciju ili ga preuzmite iz Upravitelja lozinki.',
        );
      }
      if (!envelope.salt || !envelope.iv) {
        throw new Error('Nedostaju kriptografski parametri (salt/iv) u kopiji.');
      }
      rawJson = await decryptTextAesGcm(
        envelope.cipherPayload,
        envelope.salt,
        envelope.iv,
        key,
      );
    } else {
      rawJson = decodeURIComponent(escape(atob(envelope.cipherPayload)));
    }

    const parsed = JSON.parse(rawJson) as BackupBundle;
    await onApplyRestoredBundle(parsed);
  };

  const handleLocalRestore = async (file: File) => {
    setBusyBackup(true);
    setBackupFeedback(null);
    try {
      const text = await file.text();
      const envelope = JSON.parse(text) as {
        isEncrypted: boolean;
        salt?: string;
        iv?: string;
        cipherPayload: string;
      };
      await decryptAndRestoreEnvelope(envelope);
      setBackupFeedback({
        type: 'ok',
        text: `Postavke i liste uspješno vraćene iz datoteke "${file.name}".`,
      });
    } catch (err) {
      setBackupFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Vraćanje sigurnosne kopije nije uspjelo.',
      });
    } finally {
      setBusyBackup(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (pinInput.trim().length < 4) {
      setPinError('Glavni PIN mora imati najmanje 4 znaka.');
      return;
    }
    const ok = await onSetOrUnlockMasterPin(pinInput.trim());
    if (!ok) {
      setPinError('Neispravan glavni PIN za otključavanje upravitelja lozinki.');
    } else {
      setPinInput('');
    }
  };

  const handleAddVaultEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyTitle.trim() || !newKeySecret.trim()) return;
    await onSaveVaultKey({
      title: newKeyTitle.trim(),
      category: newKeyCat,
      identifier: newKeyIdentifier.trim() || undefined,
      secretValue: newKeySecret.trim(),
      hint: newKeyHint.trim() || undefined,
    });
    if (newKeyCat === 'decryption_key') {
      onSetActiveDecryptionKey(newKeySecret.trim());
      setBackupKeyInput(newKeySecret.trim());
      setRestoreKeyInput(newKeySecret.trim());
    }
    setNewKeySecret('');
    setNewKeyIdentifier('');
    setNewKeyHint('');
  };

  return (
    <div className="space-y-6">
      {/* Row 1: Cloud Sync & Multi-device account */}
      <div className="bg-[#121824] border border-slate-800 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-100">
            <Cloud className="w-4 h-4 text-blue-400" />
            Sinkronizacija između više uređaja u oblaku
          </div>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            {user
              ? `Prijavljeni ste kao ${user.email}. Vaše M3U/Xtream/Stalker liste, postavke i šifrirani ključevi automatski se sinkroniziraju na svim prijavljenim TV Box, mobilnim i web uređajima.`
              : 'Prijavite se Google računom za automatsku sinkronizaciju lista, MAC adresa, postavki i enkriptiranih sigurnosnih kopija između više uređaja.'}
          </p>
          {cloudSyncStatus && (
            <p className="text-xs text-blue-300 tabular-nums">{cloudSyncStatus}</p>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {!authReady ? (
            <span className="text-xs text-slate-400">Provjera sesije...</span>
          ) : user ? (
            <>
              <button
                type="button"
                onClick={onSyncNowToCloud}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sinkroniziraj sada
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                Odjava
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onGoogleSignIn}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="w-4 h-4" />
              Prijava Google računom
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Encrypted Backup & In-App Password/Key Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Backup & Restore (Local External & Cloud) */}
        <div className="lg:col-span-6 bg-[#121824] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-100">
              Sigurnosne kopije (Lokalno i Cloud)
            </h2>
            <p className="text-xs text-slate-400">
              Izradite sigurnosnu kopiju svih lista, MAC adresa i postavki na USB/vanjski spremnik ili izravno u Cloud, s AES-256-GCM enkripcijom.
            </p>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Naziv sigurnosne kopije
              </label>
              <input
                type="text"
                value={backupLabel}
                onChange={(e) => setBackupLabel(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={encryptBackup}
                onChange={(e) => setEncryptBackup(e.target.checked)}
                className="rounded border-slate-700 bg-[#0B0F17] text-blue-600"
              />
              Šifriraj podatke pomoću AES-256-GCM enkripcije (PBKDF2 250k)
            </label>

            {encryptBackup && (
              <div className="space-y-2 p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-300">
                    Ključ za enkripciju / dekripciju
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const generated = generateStrongDecryptionKey();
                      setBackupKeyInput(generated);
                      setRestoreKeyInput(generated);
                      onSetActiveDecryptionKey(generated);
                      if (isVaultUnlocked) {
                        onSaveVaultKey({
                          title: `Ključ kopije (${new Date().toLocaleDateString('hr-HR')})`,
                          category: 'decryption_key',
                          secretValue: generated,
                          hint: 'Automatski spremljen iz izrade kopije',
                        }).catch(() => {});
                      }
                    }}
                    className="text-xs text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap shrink-0"
                  >
                    Generiraj siguran ključ
                  </button>
                </div>
                <input
                  type="text"
                  value={backupKeyInput}
                  onChange={(e) => {
                    setBackupKeyInput(e.target.value);
                    onSetActiveDecryptionKey(e.target.value);
                  }}
                  placeholder="Unesite ili generirajte ključ (min. 4 znaka)"
                  className="w-full bg-[#121824] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none"
                />
                <p className="text-[11px] text-slate-400">
                  Svoj aktivni ključ uvijek možete sigurno spremiti i kopirati u Upravitelju ključeva s desne strane.
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                disabled={busyBackup}
                onClick={handleExportLocal}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-blue-400" />
                Spremi na lokalni spremnik (.iptvbak)
              </button>
              <button
                type="button"
                disabled={busyBackup || !user}
                onClick={handleExportCloud}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                Spremi izravno na Cloud
              </button>
            </div>
          </div>

          {/* Restore Section */}
          <div className="space-y-3 pt-4 border-t border-slate-800">
            <h3 className="text-sm font-semibold text-slate-100">
              Vraćanje (Dekripcija i oporavak)
            </h3>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={restoreKeyInput}
                onChange={(e) => setRestoreKeyInput(e.target.value)}
                placeholder="Ključ za dekripciju (.iptvbak / Cloud)"
                className="flex-1 bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none"
              />
              <label className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0">
                <FileUp className="w-3.5 h-3.5 text-blue-400" />
                Učitaj lokalnu kopiju
                <input
                  type="file"
                  accept=".iptvbak,.json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleLocalRestore(f);
                  }}
                />
              </label>
            </div>

            {backupFeedback && (
              <div
                className={`text-xs px-3.5 py-2.5 rounded-lg border ${
                  backupFeedback.type === 'ok'
                    ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                    : 'bg-red-950/40 border-red-800 text-red-300'
                }`}
              >
                {backupFeedback.text}
              </div>
            )}

            {/* Cloud Backups List */}
            <div className="space-y-2 pt-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Cloud sigurnosne kopije</span>
                <span className="tabular-nums">{cloudBackups.length}</span>
              </div>
              {cloudBackups.length === 0 ? (
                <p className="text-xs text-slate-500 py-2">
                  {user
                    ? 'Još nemate spremljenih sigurnosnih kopija na Cloudu.'
                    : 'Prijavite se za pregled svojih Cloud sigurnosnih kopija.'}
                </p>
              ) : (
                <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg overflow-hidden">
                  {cloudBackups.map((bak) => (
                    <div
                      key={bak.id}
                      className="p-3 bg-[#0B0F17] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {bak.label}
                        </div>
                        <div className="text-[11px] text-slate-400 tabular-nums truncate">
                          <span>{bak.isEncrypted ? 'AES-256-GCM' : 'Nešifrirano'}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{bak.deviceName}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{bak.itemCount} stavki</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setBusyBackup(true);
                            setBackupFeedback(null);
                            decryptAndRestoreEnvelope(bak)
                              .then(() =>
                                setBackupFeedback({
                                  type: 'ok',
                                  text: `Cloud kopija "${bak.label}" uspješno vraćena.`,
                                }),
                              )
                              .catch((err) =>
                                setBackupFeedback({
                                  type: 'err',
                                  text:
                                    err instanceof Error
                                      ? err.message
                                      : 'Dekripcija nije uspjela.',
                                }),
                              )
                              .finally(() => setBusyBackup(false));
                          }}
                          className="px-2.5 py-1 text-xs font-medium bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 rounded-md whitespace-nowrap shrink-0"
                        >
                          Vrati
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteCloudBackup(bak.id)}
                          aria-label="Obriši Cloud kopiju"
                          className="p-1.5 text-slate-500 hover:text-red-400 rounded-md"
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

        {/* Right: In-App Password & Decryption Key Manager */}
        <div className="lg:col-span-6 bg-[#121824] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <ShieldCheck className="w-4 h-4 text-blue-400" />
                Upravitelj ključeva i lozinki
              </div>
              <p className="text-xs text-slate-400">
                Sigurno pohranite ključ za dekripciju sigurnosnih kopija, Xtream lozinke i MAC adrese.
              </p>
            </div>
            {isVaultUnlocked && (
              <button
                type="button"
                onClick={onLockVault}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-lg whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                Zaključaj
              </button>
            )}
          </div>

          {!isVaultUnlocked ? (
            <form
              onSubmit={handlePinSubmit}
              className="p-5 bg-[#0B0F17] border border-slate-800 rounded-xl space-y-4"
            >
              <div className="flex items-center gap-2.5 text-sm font-medium text-slate-200">
                <KeyRound className="w-4 h-4 text-amber-400" />
                {masterPinSet
                  ? 'Otključajte upravitelj lozinki glavnim PIN-om'
                  : 'Postavite glavni PIN za zaštitu ključeva'}
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                {masterPinSet
                  ? 'Unesite svoj glavni PIN kako biste vidjeli i kopirali spremljeni ključ za dekripciju.'
                  : 'Svi ključevi i lozinke šifriraju se lokalno pomoću PBKDF2 + AES-256-GCM prije pohrane.'}
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="password"
                  required
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="Glavni PIN (npr. 4+ znaka)"
                  className="flex-1 bg-[#121824] border border-slate-800 focus:border-blue-500 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg whitespace-nowrap shrink-0"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  {masterPinSet ? 'Otključaj trezor' : 'Postavi PIN i otključaj'}
                </button>
              </div>
              {pinError && <p className="text-xs text-red-400">{pinError}</p>}
            </form>
          ) : (
            <div className="space-y-5">
              {/* Add new key/credential form */}
              <form
                onSubmit={handleAddVaultEntry}
                className="p-4 bg-[#0B0F17] border border-slate-800 rounded-xl space-y-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={newKeyTitle}
                    onChange={(e) => setNewKeyTitle(e.target.value)}
                    placeholder="Naziv (npr. Ključ za dekripciju)"
                    className="bg-[#121824] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none"
                  />
                  <select
                    value={newKeyCat}
                    onChange={(e) =>
                      setNewKeyCat(e.target.value as VaultKeyEntry['category'])
                    }
                    className="bg-[#121824] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none"
                  >
                    <option value="decryption_key">Ključ za dekripciju kopija</option>
                    <option value="xtream_cred">Xtream Codes lozinka</option>
                    <option value="stalker_mac">Stalker MAC adresa</option>
                    <option value="epg_token">EPG pristupni ključ</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={newKeyIdentifier}
                    onChange={(e) => setNewKeyIdentifier(e.target.value)}
                    placeholder="Korisničko ime / opis (opcionalno)"
                    className="bg-[#121824] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none"
                  />
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      value={newKeySecret}
                      onChange={(e) => setNewKeySecret(e.target.value)}
                      placeholder="Ključ ili lozinka"
                      className="flex-1 min-w-0 bg-[#121824] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setNewKeySecret(generateStrongDecryptionKey())}
                      className="px-2.5 py-2 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg whitespace-nowrap shrink-0"
                    >
                      Generiraj
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <input
                    type="text"
                    value={newKeyHint}
                    onChange={(e) => setNewKeyHint(e.target.value)}
                    placeholder="Podsjetnik (opcionalno)"
                    className="flex-1 bg-[#121824] border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-100 outline-none"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Spremi u trezor
                  </button>
                </div>
              </form>

              {/* Saved Keys List */}
              <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden">
                {vaultEntries.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    Trezor je prazan. Dodajte svoj ključ za dekripciju iznad za brz pristup.
                  </div>
                ) : (
                  vaultEntries.map((entry) => {
                    const isRevealed = Boolean(revealedIds[entry.id]);
                    const secret = entry.secretValue || '';
                    return (
                      <div key={entry.id} className="p-4 bg-[#0B0F17] space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-100 truncate">
                              {entry.title}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              <span>
                                {entry.category === 'decryption_key'
                                  ? 'Ključ za dekripciju'
                                  : entry.category === 'xtream_cred'
                                    ? 'Xtream lozinka'
                                    : entry.category === 'stalker_mac'
                                      ? 'Stalker MAC'
                                      : 'EPG token'}
                              </span>
                              {entry.identifier && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span>{entry.identifier}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {entry.category === 'decryption_key' && secret && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSetActiveDecryptionKey(secret);
                                  setBackupKeyInput(secret);
                                  setRestoreKeyInput(secret);
                                }}
                                className="px-2.5 py-1 text-[11px] font-medium bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 rounded-md whitespace-nowrap shrink-0"
                              >
                                Primijeni za dekripciju
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedIds((prev) => ({
                                  ...prev,
                                  [entry.id]: !prev[entry.id],
                                }))
                              }
                              aria-label={isRevealed ? 'Sakrij tajnu' : 'Prikaži tajnu'}
                              className="p-1.5 text-slate-400 hover:text-slate-100 rounded-md"
                            >
                              {isRevealed ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => secret && handleCopy(entry.id, secret)}
                              aria-label="Kopiraj ključ"
                              className="p-1.5 text-slate-400 hover:text-slate-100 rounded-md"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteVaultKey(entry.id)}
                              aria-label="Obriši unos"
                              className="p-1.5 text-slate-500 hover:text-red-400 rounded-md"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 bg-[#121824] border border-slate-800 rounded-lg px-3 py-1.5">
                          <code className="text-xs font-mono text-slate-200 truncate">
                            {isRevealed ? secret || '(Zaključano)' : '••••••••••••••••••••••••'}
                          </code>
                          {copiedId === entry.id && (
                            <span className="text-[11px] text-emerald-400 whitespace-nowrap shrink-0">
                              Kopirano
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
