export type StreamFormat = 'auto' | 'm3u8' | 'ts' | 'dash' | 'rtsp' | 'mp4' | 'mkv';
export type PlayerEngine = 'media3_exoplayer' | 'media_kit' | 'vlc';
export type DecoderMode = 'auto' | 'hw' | 'hw_plus' | 'sw';
export type VideoUpscaleMode = 'cas' | 'cinema' | 'sharp' | 'off';
export type UiThemeId =
  | 'dark_studio'
  | 'oled_cinema'
  | 'emerald_tv'
  | 'ocean_blue'
  | 'warm_orange'
  | 'amber_gold';
export type PlaylistSourceType = 'm3u_url' | 'm3u_file' | 'xtream' | 'stalker';
export type AppTab = 'live' | 'vod' | 'series' | 'epg' | 'sources' | 'vault';

export interface SeriesMeta {
  serverUrl: string;
  username: string;
  password: string;
  seriesId: string | number;
}

export interface ImdbRecommendedTitle {
  imdbId?: string;
  title: string;
  year?: string;
  posterUrl?: string;
  imdbUrl?: string;
  genres?: string[];
}

export interface ActorFilmographyItem {
  imdbId?: string;
  title: string;
  year?: string;
  posterUrl?: string;
  imdbUrl?: string;
}

export interface ActorProfile {
  name: string;
  imdbId?: string;
  photoUrl?: string;
  birthDate?: string;
  birthPlace?: string;
  bio?: string;
  imdbUrl?: string;
  sourceLabel?: string;
  filmography: ActorFilmographyItem[];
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
  similarTitles?: ImdbRecommendedTitle[];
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
  format: 'm3u8' | 'ts' | 'dash' | 'rtsp' | 'mp4' | 'mkv' | 'unknown';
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
  expDateIso?: string;
  maxConnections?: number;
  activeConnections?: number;
  accountStatus?: string;
  isLocked?: boolean;
}

export interface PlaylistPinConfig {
  hash: string;
  salt: string;
  updatedIso: string;
}

export interface EpgSource {
  id: string;
  name: string;
  url?: string;
  kind: 'playlist_primary' | 'url' | 'file' | 'smart_auto';
  isPrimary: boolean;
  enabled: boolean;
  programCount: number;
  lastFetchedIso?: string;
  playlistSourceId?: string;
  errorMsg?: string;
}

export interface EpgProgram {
  id: string;
  channelId: string;
  channelName?: string;
  channelIcon?: string;
  epgSourceId?: string;
  epgSourceName?: string;
  title: string;
  description?: string;
  category?: string;
  startMs: number;
  stopMs: number;
}

export interface DeviceIdentity {
  macAddress: string;
  deviceKey: string;
  createdIso: string;
}

export interface UserSettings {
  autoRefreshOnStart: boolean;
  preferredFormat: StreamFormat;
  playerEngine: PlayerEngine;
  decoderMode: DecoderMode;
  prefer4k: boolean;
  videoUpscaleMode: VideoUpscaleMode;
  uiTheme: UiThemeId;
  tvRemoteMode: boolean;
  hideAdultContent: boolean;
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
