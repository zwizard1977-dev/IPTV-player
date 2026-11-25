export type StreamFormat = 'auto' | 'm3u8' | 'ts' | 'mp4' | 'mkv';
export type PlayerEngine = 'media3_exoplayer' | 'media_kit' | 'vlc';
export type PlaylistSourceType = 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker';
export type AppTab = 'live' | 'vod' | 'series' | 'epg' | 'sources' | 'vault' | 'flutter';

export interface SeriesMeta {
  serverUrl: string;
  username: string;
  password: string;
  seriesId: string | number;
}

export interface ImdbMetadata {
  imdbId?: string;
  title: string;
  originalTitle?: string;
  year?: string;
  rating?: string;
  runtime?: string;
  genres?: string[];
  posterUrl?: string;
  plot?: string;
  shortPlot?: string;
  cast?: string[];
  director?: string;
  imdbUrl?: string;
  sourceLabel?: string;
}

export interface Channel {
  id: string;
  sourceId: string;
  name: string;
  url: string;
  logo?: string;
  group: string;
  contentType?: 'live' | 'vod' | 'series';
  seriesMeta?: SeriesMeta;
  tvgId?: string;
  tvgName?: string;
  format: 'm3u8' | 'ts' | 'mp4' | 'mkv' | 'unknown';
  epgUrl?: string;
  catchupDays?: number;
  isFavorite?: boolean;
  plot?: string;
  year?: string;
  rating?: string;
  genre?: string;
  cast?: string;
  director?: string;
}

export interface PlaylistSource {
  id: string;
  name: string;
  sourceType: PlaylistSourceType;
  url?: string;
  username?: string;
  password?: string;
  macAddress?: string;
  epgUrl?: string;
  autoRefresh: boolean;
  channelCount: number;
  lastRefreshedIso?: string;
  rawM3uContent?: string;
}

export interface EpgProgram {
  id: string;
  channelId: string;
  channelName?: string;
  title: string;
  description?: string;
  category?: string;
  startMs: number;
  stopMs: number;
}

export interface UserSettings {
  autoRefreshOnStart: boolean;
  preferredFormat: StreamFormat;
  playerEngine: PlayerEngine;
  defaultEpgUrl: string;
  activeDeviceName: string;
  useStreamProxy: boolean;
}

export interface VaultKeyEntry {
  id: string;
  title: string;
  category: 'decryption_key' | 'xtream_cred' | 'stalker_mac' | 'epg_token';
  identifier?: string;
  secretValue?: string; // Available only when vault is unlocked in memory
  wrappedSecret: string;
  salt: string;
  iv: string;
  hint?: string;
  updatedIso: string;
}

export interface CloudBackupRecord {
  id: string;
  label: string;
  isEncrypted: boolean;
  algorithm: 'AES-256-GCM' | 'NONE';
  salt?: string;
  iv?: string;
  cipherPayload: string;
  deviceName: string;
  itemCount: number;
  createdIso: string;
}

export interface BackupBundle {
  version: number;
  exportedAt: string;
  deviceName: string;
  settings: UserSettings;
  sources: PlaylistSource[];
  favorites: string[];
  epgSources: string[];
}
