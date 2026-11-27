export interface FlutterFileSpec {
  path: string;
  language: 'yaml' | 'dart' | 'kotlin' | 'xml';
  summary: string;
  content: string;
}

export const FLUTTER_PROJECT_FILES: FlutterFileSpec[] = [
  {
    path: 'pubspec.yaml',
    language: 'yaml',
    summary: 'Svi ključni paketi: video_player (Media3 ExoPlayer), media_kit (libmpv), flutter_vlc_player (libVLC), http, file_picker, shared_preferences, xml, encrypt i Firebase Cloud Sync.',
    content: `name: streamvault_iptv
description: IPTV TV Box & Mobile aplikacija s Media3 ExoPlayerom, MediaKit (libmpv) i VLC (libVLC) podrškom, M3U, Xtream Codes, Stalker Portalom, EPG vodičem, Cloud sinkronizacijom i AES-256 enkriptiranim sigurnosnim kopijama.
publish_to: 'none'
version: 1.0.0+1

environment:
  sdk: '>=3.4.0 <4.0.0'

dependencies:
  flutter:
    sdk: flutter

  # Defaultni Android TV Box player pokretan putem AndroidX Media3 ExoPlayera
  video_player: ^2.9.2

  # Mrežno spajanje na M3U linkove, Xtream Codes API (player_api.php) i Stalker Portal (portal.php)
  http: ^1.2.2

  # Odabir lokalne .m3u / .xml / .iptvbak datoteke s memorije TV Boxa ili USB-a
  file_picker: ^8.1.4

  # Alternativni/napredni video player za Flutter (.ts, .m3u8, .mp4, .mkv) bez trzanja
  media_kit: ^1.1.11
  media_kit_video: ^1.2.5
  media_kit_libs_video: ^1.0.5

  # VLC Player (libVLC) za univerzalnu reprodukciju svih IPTV formata
  flutter_vlc_player: ^7.4.2

  # Spremanje lista, korisničkih podataka, EPG URL-a i MAC adrese
  shared_preferences: ^2.3.3

  # XMLTV EPG parser za prikaz TV programa uživo
  xml: ^6.5.0

  # AES-256 enkripcija sigurnosnih kopija i siguran upravitelj ključeva/lozinki
  encrypt: ^5.0.3
  crypto: ^3.0.6
  flutter_secure_storage: ^9.2.2
  path_provider: ^2.1.5

  # Sinkronizacija između više uređaja putem korisničkog računa u oblaku
  firebase_core: ^3.8.0
  firebase_auth: ^5.3.3
  cloud_firestore: ^5.5.0

dev_dependencies:
  flutter_test:
    sdk: flutter
  flutter_lints: ^5.0.0

flutter:
  uses-material-design: true
`,
  },
  {
    path: 'lib/main.dart',
    language: 'dart',
    summary: 'Pokretanje MediaKit enginea, podrška za 4 teme sučelja, 4K UHD, automatsko ažuriranje i D-Pad daljinske prečace za Android TV i Amazon Fire TV.',
    content: `import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:media_kit/media_kit.dart';
import 'services/iptv_service.dart';
import 'services/epg_service.dart';
import 'screens/player_screen.dart';

enum AppUiTheme { darkStudio, oledCinema, emeraldTv, lightDay }

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Obavezna inicijalizacija media_kit video enginea (podrška za .ts, 4K HEVC, HW/HW+)
  MediaKit.ensureInitialized();
  runApp(const StreamVaultApp());
}

class StreamVaultApp extends StatefulWidget {
  const StreamVaultApp({super.key});

  @override
  State<StreamVaultApp> createState() => _StreamVaultAppState();
}

class _StreamVaultAppState extends State<StreamVaultApp> with WidgetsBindingObserver {
  final IptvService _iptvService = IptvService();
  final EpgService _epgService = EpgService();
  AppUiTheme _uiTheme = AppUiTheme.darkStudio;
  bool _prefer4k = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _autoRefreshOnEntry();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Automatsko ažuriranje liste prilikom svakog ponovnog ulaska u aplikaciju
    if (state == AppLifecycleState.resumed) {
      _autoRefreshOnEntry();
    }
  }

  Future<void> _autoRefreshOnEntry() async {
    final enabled = await _iptvService.isAutoRefreshEnabled();
    if (enabled) {
      await _iptvService.refreshAllSavedPlaylists();
      await _epgService.refreshSavedEpg();
    }
  }

  ThemeData _buildTheme(AppUiTheme theme) {
    switch (theme) {
      case AppUiTheme.oledCinema:
        return ThemeData.dark(useMaterial3: true).copyWith(
          scaffoldBackgroundColor: Colors.black,
          colorScheme: const ColorScheme.dark(
            primary: Color(0xFFD97706),
            surface: Color(0xFF0A0D12),
          ),
        );
      case AppUiTheme.emeraldTv:
        return ThemeData.dark(useMaterial3: true).copyWith(
          scaffoldBackgroundColor: const Color(0xFF050F0C),
          colorScheme: const ColorScheme.dark(
            primary: Color(0xFF059669),
            surface: Color(0xFF0C1B17),
          ),
        );
      case AppUiTheme.lightDay:
        return ThemeData.light(useMaterial3: true).copyWith(
          scaffoldBackgroundColor: const Color(0xFFF3F5F8),
          colorScheme: const ColorScheme.light(
            primary: Color(0xFF2563EB),
            surface: Colors.white,
          ),
        );
      case AppUiTheme.darkStudio:
        return ThemeData.dark(useMaterial3: true).copyWith(
          scaffoldBackgroundColor: const Color(0xFF0B0F17),
          colorScheme: const ColorScheme.dark(
            primary: Color(0xFF3B82F6),
            surface: Color(0xFF121824),
          ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Shortcuts(
      shortcuts: <LogicalKeySet, Intent>{
        LogicalKeySet(LogicalKeyboardKey.select): const ActivateIntent(),
        LogicalKeySet(LogicalKeyboardKey.enter): const ActivateIntent(),
      },
      child: FocusTraversalGroup(
        policy: ReadingOrderTraversalPolicy(),
        child: MaterialApp(
          title: 'StreamVault IPTV',
          theme: _buildTheme(_uiTheme),
          home: PlayerScreen(
            iptvService: _iptvService,
            epgService: _epgService,
            uiTheme: _uiTheme,
            prefer4k: _prefer4k,
            onCycleTheme: () {
              final all = AppUiTheme.values;
              setState(() {
                _uiTheme = all[(all.indexOf(_uiTheme) + 1) % all.length];
              });
            },
            onToggle4k: () => setState(() => _prefer4k = !_prefer4k),
          ),
        ),
      ),
    );
  }
}
`,
  },
  {
    path: 'lib/services/iptv_service.dart',
    language: 'dart',
    summary: 'Spajanje na M3U linkove, lokalne datoteke putem file_picker, Xtream Codes (player_api.php) i Stalker Portal (portal.php + MAC).',
    content: `import 'dart:convert';
import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class IptvChannel {
  final String name;
  final String url;
  final String? tvgId;
  final String? logo;
  final String group;
  final String contentType; // live, vod, series

  IptvChannel({
    required this.name,
    required this.url,
    this.tvgId,
    this.logo,
    this.group = 'Općenito',
    this.contentType = 'live',
  });
}

class IptvService {
  static const _keySources = 'saved_sources_json';
  static const _keyMac = 'stalker_mac_address';
  static const _keyAutoRefresh = 'auto_refresh_on_start';

  Future<bool> isAutoRefreshEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_keyAutoRefresh) ?? true;
  }

  Future<void> setAutoRefreshEnabled(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_keyAutoRefresh, value);
  }

  Future<void> saveMacAddress(String mac) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_keyMac, mac.trim().toUpperCase());
  }

  Future<String?> getSavedMacAddress() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_keyMac);
  }

  /// 1. Dohvaćanje M3U liste putem URL-a
  Future<List<IptvChannel>> fetchM3uFromUrl(String url) async {
    final res = await http.get(Uri.parse(url)).timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) {
      throw Exception('Greška pri dohvaćanju M3U liste: HTTP \${res.statusCode}');
    }
    return parseM3uContent(res.body);
  }

  /// 2. Odabir lokalne .m3u datoteke s TV Boxa ili USB memorije
  Future<List<IptvChannel>> pickLocalM3uFile() async {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['m3u', 'm3u8'],
    );
    if (result == null || result.files.single.path == null) return [];
    final file = File(result.files.single.path!);
    final content = await file.readAsString();
    return parseM3uContent(content);
  }

  /// 3. Xtream Codes API (player_api.php)
  Future<List<IptvChannel>> fetchXtreamLiveStreams({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    final base = serverUrl.replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.parse(
      '$base/player_api.php?username=\${Uri.encodeComponent(username)}&password=\${Uri.encodeComponent(password)}&action=get_live_streams',
    );
    final res = await http.get(uri).timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) throw Exception('Xtream API greška: \${res.statusCode}');

    final List<dynamic> items = jsonDecode(res.body) as List<dynamic>;
    final live = items.map((item) {
      final streamId = item['stream_id'];
      final chName = item['name']?.toString() ?? 'Kanal';
      final url = '$base/live/$username/$password/$streamId.ts';
      return IptvChannel(
        name: chName,
        url: url,
        tvgId: item['epg_channel_id']?.toString(),
        logo: item['stream_icon']?.toString(),
        group: categorizeChannel(null, chName, url: url),
        contentType: 'live',
      );
    }).toList();

    final vodList = await fetchXtreamVodStreams(
      serverUrl: serverUrl,
      username: username,
      password: password,
    );
    final seriesList = await fetchXtreamSeries(
      serverUrl: serverUrl,
      username: username,
      password: password,
    );
    return [...live, ...vodList, ...seriesList];
  }

  /// 3b. Xtream Codes VOD filmovi i kategorije (get_vod_categories + get_vod_streams)
  Future<List<IptvChannel>> fetchXtreamVodStreams({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    final base = serverUrl.replaceAll(RegExp(r'/+$'), '');
    final catUri = Uri.parse(
      '$base/player_api.php?username=\${Uri.encodeComponent(username)}&password=\${Uri.encodeComponent(password)}&action=get_vod_categories',
    );
    final vodUri = Uri.parse(
      '$base/player_api.php?username=\${Uri.encodeComponent(username)}&password=\${Uri.encodeComponent(password)}&action=get_vod_streams',
    );
    try {
      final catRes = await http.get(catUri).timeout(const Duration(seconds: 15));
      final vodRes = await http.get(vodUri).timeout(const Duration(seconds: 15));
      if (vodRes.statusCode != 200) return [];

      final catMap = <String, String>{};
      if (catRes.statusCode == 200) {
        final List<dynamic> cats = jsonDecode(catRes.body) as List<dynamic>;
        for (final c in cats) {
          catMap[c['category_id'].toString()] = c['category_name']?.toString() ?? 'Filmovi';
        }
      }

      final List<dynamic> items = jsonDecode(vodRes.body) as List<dynamic>;
      return items.map((item) {
        final streamId = item['stream_id'];
        final ext = (item['container_extension']?.toString() ?? 'mp4').isEmpty
            ? 'mp4'
            : item['container_extension'].toString();
        final chName = item['name']?.toString() ?? 'VOD Naslov';
        final rawCat = catMap[item['category_id']?.toString() ?? ''];
        final url = '$base/movie/$username/$password/$streamId.$ext';
        return IptvChannel(
          name: chName,
          url: url,
          logo: item['stream_icon']?.toString(),
          group: categorizeChannel(rawCat, chName, url: url, forceVod: true),
          contentType: 'vod',
        );
      }).toList();
    } catch (_) {
      return [];
    }
  }

  /// 3c. Xtream Codes Serije i kategorije (get_series_categories + get_series)
  Future<List<IptvChannel>> fetchXtreamSeries({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    final base = serverUrl.replaceAll(RegExp(r'/+$'), '');
    final catUri = Uri.parse(
      '$base/player_api.php?username=\${Uri.encodeComponent(username)}&password=\${Uri.encodeComponent(password)}&action=get_series_categories',
    );
    final serUri = Uri.parse(
      '$base/player_api.php?username=\${Uri.encodeComponent(username)}&password=\${Uri.encodeComponent(password)}&action=get_series',
    );
    try {
      final catRes = await http.get(catUri).timeout(const Duration(seconds: 15));
      final serRes = await http.get(serUri).timeout(const Duration(seconds: 15));
      if (serRes.statusCode != 200) return [];

      final catMap = <String, String>{};
      if (catRes.statusCode == 200) {
        final List<dynamic> cats = jsonDecode(catRes.body) as List<dynamic>;
        for (final c in cats) {
          catMap[c['category_id'].toString()] = c['category_name']?.toString() ?? 'Serije';
        }
      }

      final List<dynamic> items = jsonDecode(serRes.body) as List<dynamic>;
      return items.map((item) {
        final seriesId = item['series_id'];
        final chName = item['name']?.toString() ?? 'Serija';
        final rawCat = catMap[item['category_id']?.toString() ?? ''];
        return IptvChannel(
          name: chName,
          url: '$base/player_api.php?username=$username&password=$password&action=get_series_info&series_id=$seriesId',
          logo: item['cover']?.toString(),
          group: categorizeChannel(rawCat, chName, forceSeries: true),
          contentType: 'series',
        );
      }).toList();
    } catch (_) {
      return [];
    }
  }

  /// 4. Stalker Portal (portal.php) s MAC adresom
  Future<List<IptvChannel>> fetchStalkerChannels({
    required String portalUrl,
    required String macAddress,
  }) async {
    await saveMacAddress(macAddress);
    final endpoint = portalUrl.endsWith('.php') ? portalUrl : '$portalUrl/portal.php';
    final headers = {
      'Cookie': 'mac=$macAddress; stb_lang=hr; timezone=Europe/Zagreb',
      'X-User-Agent': 'Model: MAG250; Link: WiFi',
    };

    final hs = await http.get(
      Uri.parse('$endpoint?type=stb&action=handshake&token=&JsHttpRequest=1-xml'),
      headers: headers,
    );
    final token = jsonDecode(hs.body)['js']?['token'] as String?;
    if (token == null) throw Exception('Stalker portal nije izdao token.');

    final listRes = await http.get(
      Uri.parse('$endpoint?type=itv&action=get_all_channels&JsHttpRequest=1-xml'),
      headers: {...headers, 'Authorization': 'Bearer $token'},
    );
    final List<dynamic> data = jsonDecode(listRes.body)['js']?['data'] ?? [];
    return data.map((row) {
      final cmd = (row['cmd']?.toString() ?? '').replaceFirst(RegExp(r'^ffmpeg\\s+'), '');
      final chName = row['name']?.toString() ?? 'Stalker Kanal';
      final ser = isSeriesStream(null, cmd, chName);
      final vod = !ser && isVodStream(null, cmd, chName);
      return IptvChannel(
        name: chName,
        url: cmd,
        tvgId: row['xmltv_id']?.toString(),
        logo: row['logo']?.toString(),
        group: categorizeChannel(null, chName, url: cmd, forceVod: vod, forceSeries: ser),
        contentType: ser ? 'series' : (vod ? 'vod' : 'live'),
      );
    }).toList();
  }

  static bool isSeriesStream(String? rawGroup, String? url, String name) {
    final grp = (rawGroup ?? '').trim();
    final cleanUrl = (url ?? '').split('?').first.toLowerCase();
    if (RegExp(r'/series/').hasMatch(cleanUrl)) return true;
    if (RegExp(r'\\b(serij|series|tv\\s*shows?|axn|fox|star channel)\\b', caseSensitive: false).hasMatch(grp)) return true;
    if (RegExp(r'\\bs\\d{1,2}\\s*e\\d{1,2}\\b', caseSensitive: false).hasMatch(name)) return true;
    return false;
  }

  static bool isVodStream(String? rawGroup, String? url, String name) {
    if (isSeriesStream(rawGroup, url, name)) return false;
    final grp = (rawGroup ?? '').trim();
    final cleanUrl = (url ?? '').split('?').first.toLowerCase();
    if (RegExp(r'\\b(vod|videoteka|filmoteka|on\\s*demand)\\b', caseSensitive: false).hasMatch(grp)) return true;
    if (RegExp(r'/(movie|movies|vod)/').hasMatch(cleanUrl)) return true;
    if (RegExp(r'\\.(mp4|mkv|avi|mov)\$').hasMatch(cleanUrl)) return true;
    return false;
  }

  static String categorizeChannel(String? rawGroup, String name, {String? url, bool forceVod = false, bool forceSeries = false}) {
    final grp = (rawGroup ?? '').trim();
    final hay = '\$grp \$name'.toLowerCase();
    final series = forceSeries || isSeriesStream(rawGroup, url, name);
    final vod = !series && (forceVod || isVodStream(rawGroup, url, name));
    if (series) {
      if (RegExp(r'\\bvod\\b').hasMatch(hay)) return 'VOD Serije';
      return grp.isNotEmpty && grp.toLowerCase() != 'serije' ? 'Serije · \$grp' : 'SERIJE';
    }
    if (vod) {
      if (RegExp(r'^vod\\b', caseSensitive: false).hasMatch(grp) && grp.length > 3) {
        return grp.replaceFirst(RegExp(r'^vod\\b', caseSensitive: false), 'VOD');
      }
      if (RegExp(r'\\b(hrvatsk|doma[cć]|croat|ex-?yu|balkan)\\b').hasMatch(hay)) return 'VOD Domaći';
      if (RegExp(r'\\b(dokument|docu|nat geo|discovery|history)\\b').hasMatch(hay)) return 'VOD Dokumentarni';
      if (RegExp(r'\\b(djec|kids|crtani|animir|disney|pixar)\\b').hasMatch(hay)) return 'VOD Djeca';
      return grp.isNotEmpty && grp.toLowerCase() != 'vod' ? 'VOD · \$grp' : 'VOD Filmovi';
    }
    if (RegExp(r'\\b(sport|arena|sportklub|eurosport|maxsport|dazn|espn|nba|nfl|ufc|f1|nogomet)\\b').hasMatch(hay)) return 'SPORT';
    if (RegExp(r'\\b(film|movie|cinema|kino|hbo|cinestar|cinemax|filmbox|pickbox)\\b').hasMatch(hay)) return 'FILM';
    if (RegExp(r'\\b(hrvatska|croatia|hrt|nova tv|doma tv|rtl|n1 hr|cmc|sportska tv|kockica)\\b').hasMatch(hay)) return 'Hrvatska';
    if (RegExp(r'\\b(dokument|docu|discovery|nat geo|history|viasat|animal planet)\\b').hasMatch(hay)) return 'DOKUMENTARNI';
    if (RegExp(r'\\b(vijesti|news|cnn|bbc|euronews)\\b').hasMatch(hay)) return 'VIJESTI';
    if (RegExp(r'\\b(djeca|kids|cartoon|nickelodeon|minimax|disney)\\b').hasMatch(hay)) return 'DJECA';
    if (RegExp(r'\\b(glazba|music|mtv|vh1|mezzo)\\b').hasMatch(hay)) return 'GLAZBA';
    return grp.isNotEmpty && grp.toLowerCase() != 'općenito' ? grp : 'Ostalo';
  }

  List<IptvChannel> parseM3uContent(String raw) {
    final lines = const LineSplitter().convert(raw);
    final channels = <IptvChannel>[];
    String? name;
    String? tvgId;
    String? logo;
    String group = 'Ostalo';

    for (final rawLine in lines) {
      final line = rawLine.trim();
      if (line.startsWith('#EXTINF:')) {
        tvgId = RegExp(r'tvg-id="([^"]*)"').firstMatch(line)?.group(1);
        logo = RegExp(r'tvg-logo="([^"]*)"').firstMatch(line)?.group(1);
        group = RegExp(r'group-title="([^"]*)"').firstMatch(line)?.group(1) ?? 'Ostalo';
        final comma = line.lastIndexOf(',');
        name = comma >= 0 ? line.substring(comma + 1).trim() : 'Kanal';
      } else if (line.startsWith('http://') || line.startsWith('https://')) {
        final chName = name ?? 'Kanal \${channels.length + 1}';
        final ser = isSeriesStream(group, line, chName);
        final vod = !ser && isVodStream(group, line, chName);
        channels.add(IptvChannel(
          name: chName,
          url: line,
          tvgId: tvgId,
          logo: logo,
          group: categorizeChannel(group, chName, url: line, forceVod: vod, forceSeries: ser),
          contentType: ser ? 'series' : (vod ? 'vod' : 'live'),
        ));
        name = null;
      }
    }
    return channels;
  }

  /// Ručno ili automatsko osvježavanje svih spremljenih URL izvora
  Future<void> refreshAllSavedPlaylists() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_keySources);
    if (raw == null) return;
    final List<dynamic> sources = jsonDecode(raw) as List<dynamic>;
    for (final src in sources) {
      final url = src['url'] as String?;
      if (url != null && url.isNotEmpty) {
        await fetchM3uFromUrl(url);
      }
    }
  }
}
`,
  },
  {
    path: 'lib/services/epg_service.dart',
    language: 'dart',
    summary: 'XMLTV i M3U EPG parser za prikaz TV programa uživo (trenutna i sljedeća emisija).',
    content: `import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:xml/xml.dart';

class EpgEntry {
  final String channelId;
  final String title;
  final String? description;
  final DateTime start;
  final DateTime stop;

  EpgEntry({
    required this.channelId,
    required this.title,
    this.description,
    required this.start,
    required this.stop,
  });
}

class EpgService {
  static const _keyEpgUrl = 'saved_xmltv_epg_url';
  final Map<String, List<EpgEntry>> _cache = {};

  Future<void> saveEpgUrl(String url) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_keyEpgUrl, url.trim());
  }

  Future<void> refreshSavedEpg() async {
    final prefs = await SharedPreferences.getInstance();
    final url = prefs.getString(_keyEpgUrl);
    if (url != null && url.isNotEmpty) {
      await fetchXmltv(url);
    }
  }

  /// Ekstrahira url-tvg iz M3U zaglavlja (#EXTM3U url-tvg="...")
  String? extractEpgUrlFromM3u(String m3uContent) {
    final match = RegExp(r'(?:url-tvg|x-tvg-url)=["\\x27]([^"\\x27]+)["\\x27]').firstMatch(m3uContent);
    return match?.group(1);
  }

  Future<void> fetchXmltv(String url) async {
    final res = await http.get(Uri.parse(url)).timeout(const Duration(seconds: 20));
    if (res.statusCode != 200) throw Exception('XMLTV greška: HTTP \${res.statusCode}');
    parseXmltv(res.body);
  }

  void parseXmltv(String xmlString) {
    _cache.clear();
    final doc = XmlDocument.parse(xmlString);
    for (final prog in doc.findAllElements('programme')) {
      final channel = prog.getAttribute('channel');
      final startStr = prog.getAttribute('start');
      final stopStr = prog.getAttribute('stop');
      if (channel == null || startStr == null || stopStr == null) continue;

      final title = prog.getElement('title')?.innerText ?? 'Bez naslova';
      final desc = prog.getElement('desc')?.innerText;

      final entry = EpgEntry(
        channelId: channel,
        title: title,
        description: desc,
        start: _parseXmltvTimestamp(startStr),
        stop: _parseXmltvTimestamp(stopStr),
      );
      _cache.putIfAbsent(channel, () => []).add(entry);
    }
  }

  EpgEntry? getCurrentProgram(String tvgId) {
    final now = DateTime.now().toUtc();
    final list = _cache[tvgId];
    if (list == null) return null;
    for (final p in list) {
      if (now.isAfter(p.start) && now.isBefore(p.stop)) return p;
    }
    return null;
  }

  List<EpgEntry> getNextPrograms(String tvgId, {int limit = 4}) {
    final now = DateTime.now().toUtc();
    final list = _cache[tvgId];
    if (list == null) return [];
    final upcoming = list.where((p) => p.start.isAfter(now)).toList()
      ..sort((a, b) => a.start.compareTo(b.start));
    return upcoming.take(limit).toList();
  }

  DateTime _parseXmltvTimestamp(String raw) {
    final clean = raw.trim().split(' ').first;
    final y = int.parse(clean.substring(0, 4));
    final m = int.parse(clean.substring(4, 6));
    final d = int.parse(clean.substring(6, 8));
    final h = int.parse(clean.substring(8, 10));
    final min = int.parse(clean.substring(10, 12));
    final s = int.parse(clean.substring(12, 14));
    return DateTime.utc(y, m, d, h, min, s);
  }
}
`,
  },
  {
    path: 'lib/services/backup_crypto_service.dart',
    language: 'dart',
    summary: 'Izrada sigurnosnih kopija postavki na lokalni/USB spremnik ili u cloud s opcionalnom AES-256 enkripcijom.',
    content: `import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:encrypt/encrypt.dart' as enc;
import 'package:file_picker/file_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

class BackupCryptoService {
  /// Generira siguran 256-bitni ključ za enkripciju sigurnosnih kopija
  String generateRandomDecryptionKey() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    final rand = Random.secure();
    return List.generate(24, (i) {
      final sep = (i > 0 && i % 6 == 0) ? '-' : '';
      return '$sep\${chars[rand.nextInt(chars.length)]}';
    }).join();
  }

  enc.Key _deriveKey(String passphrase) {
    final digest = sha256.convert(utf8.encode(passphrase)).bytes;
    return enc.Key.fromBase64(base64Encode(digest));
  }

  Future<Map<String, dynamic>> buildBackupEnvelope({
    required bool encryptBackup,
    String? decryptionKey,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    final rawSettings = {
      'exportedAt': DateTime.now().toIso8601String(),
      'sources': prefs.getString('saved_sources_json') ?? '[]',
      'macAddress': prefs.getString('stalker_mac_address') ?? '',
      'epgUrl': prefs.getString('saved_xmltv_epg_url') ?? '',
      'autoRefresh': prefs.getBool('auto_refresh_on_start') ?? true,
    };
    final jsonString = jsonEncode(rawSettings);

    if (!encryptBackup) {
      return {
        'isEncrypted': false,
        'algorithm': 'NONE',
        'payload': base64Encode(utf8.encode(jsonString)),
      };
    }

    if (decryptionKey == null || decryptionKey.length < 4) {
      throw Exception('Potreban je ključ za enkripciju sigurnosne kopije.');
    }

    final key = _deriveKey(decryptionKey);
    final iv = enc.IV.fromSecureRandom(16);
    final encrypter = enc.Encrypter(enc.AES(key, mode: enc.AESMode.gcm));
    final encrypted = encrypter.encrypt(jsonString, iv: iv);

    return {
      'isEncrypted': true,
      'algorithm': 'AES-256-GCM',
      'iv': iv.base64,
      'payload': encrypted.base64,
    };
  }

  /// Spremanje sigurnosne kopije na vanjski lokalni spremnik (USB / interna memorija)
  Future<File> exportToLocalStorage({
    required bool encryptBackup,
    String? decryptionKey,
  }) async {
    final envelope = await buildBackupEnvelope(
      encryptBackup: encryptBackup,
      decryptionKey: decryptionKey,
    );
    final dir = await getExternalStorageDirectory() ?? await getApplicationDocumentsDirectory();
    final outFile = File('\${dir.path}/streamvault_backup_\${DateTime.now().millisecondsSinceEpoch}.iptvbak');
    return outFile.writeAsString(jsonEncode(envelope));
  }

  /// Učitavanje i dekripcija sigurnosne kopije s lokalnog spremnika
  Future<void> restoreFromLocalFile({String? decryptionKey}) async {
    final picked = await FilePicker.platform.pickFiles(type: FileType.any);
    if (picked == null || picked.files.single.path == null) return;
    final raw = await File(picked.files.single.path!).readAsString();
    final envelope = jsonDecode(raw) as Map<String, dynamic>;

    String decodedJson;
    if (envelope['isEncrypted'] == true) {
      if (decryptionKey == null) throw Exception('Unesite ključ za dekripciju.');
      final key = _deriveKey(decryptionKey);
      final iv = enc.IV.fromBase64(envelope['iv'] as String);
      final encrypter = enc.Encrypter(enc.AES(key, mode: enc.AESMode.gcm));
      decodedJson = encrypter.decrypt64(envelope['payload'] as String, iv: iv);
    } else {
      decodedJson = utf8.decode(base64Decode(envelope['payload'] as String));
    }

    final data = jsonDecode(decodedJson) as Map<String, dynamic>;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('saved_sources_json', data['sources'] as String);
    await prefs.setString('stalker_mac_address', data['macAddress'] as String);
    await prefs.setString('saved_xmltv_epg_url', data['epgUrl'] as String);
    await prefs.setBool('auto_refresh_on_start', data['autoRefresh'] as bool);
  }
}
`,
  },
  {
    path: 'lib/services/password_vault_service.dart',
    language: 'dart',
    summary: 'Ugrađeni upravitelj lozinki i ključeva za dekripciju putem FlutterSecureStorage (Android Keystore / iOS Keychain).',
    content: `import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class VaultCredential {
  final String id;
  final String title;
  final String category; // decryption_key, xtream_cred, stalker_mac
  final String secretValue;

  VaultCredential({
    required this.id,
    required this.title,
    required this.category,
    required this.secretValue,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'category': category,
    'secretValue': secretValue,
  };

  factory VaultCredential.fromJson(Map<String, dynamic> map) => VaultCredential(
    id: map['id'] as String,
    title: map['title'] as String,
    category: map['category'] as String,
    secretValue: map['secretValue'] as String,
  );
}

class PasswordVaultService {
  static const _storage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );
  static const _vaultKey = 'streamvault_secure_credentials';
  static const _pinKey = 'streamvault_master_pin';

  Future<void> setMasterPin(String pin) => _storage.write(key: _pinKey, value: pin);

  Future<bool> verifyMasterPin(String pin) async {
    final stored = await _storage.read(key: _pinKey);
    return stored == null || stored == pin;
  }

  Future<List<VaultCredential>> loadCredentials() async {
    final raw = await _storage.read(key: _vaultKey);
    if (raw == null) return [];
    final List<dynamic> list = jsonDecode(raw) as List<dynamic>;
    return list.map((e) => VaultCredential.fromJson(e as Map<String, dynamic>)).toList();
  }

  Future<void> saveCredential(VaultCredential cred) async {
    final existing = await loadCredentials();
    existing.removeWhere((c) => c.id == cred.id);
    existing.add(cred);
    await _storage.write(
      key: _vaultKey,
      value: jsonEncode(existing.map((c) => c.toJson()).toList()),
    );
  }
}
`,
  },
  {
    path: 'lib/services/cloud_sync_service.dart',
    language: 'dart',
    summary: 'Sinkronizacija lista, postavki i šifriranih sigurnosnih kopija između više uređaja putem Cloud Firestorea.',
    content: `import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'backup_crypto_service.dart';

class CloudSyncService {
  final FirebaseFirestore _db = FirebaseFirestore.instance;
  final FirebaseAuth _auth = FirebaseAuth.instance;
  final BackupCryptoService _backupService = BackupCryptoService();

  Future<void> uploadBackupToCloud({
    required String label,
    required bool encryptBackup,
    String? decryptionKey,
  }) async {
    final user = _auth.currentUser;
    if (user == null) throw Exception('Prijavite se za sinkronizaciju u oblaku.');

    final envelope = await _backupService.buildBackupEnvelope(
      encryptBackup: encryptBackup,
      decryptionKey: decryptionKey,
    );

    final id = 'bak_\${DateTime.now().millisecondsSinceEpoch}';
    await _db.collection('users').doc(user.uid).collection('backups').doc(id).set({
      'id': id,
      'ownerId': user.uid,
      'label': label,
      'isEncrypted': envelope['isEncrypted'],
      'algorithm': envelope['algorithm'],
      'iv': envelope['iv'] ?? '',
      'cipherPayload': envelope['payload'],
      'createdAt': FieldValue.serverTimestamp(),
    });
  }

  Stream<QuerySnapshot<Map<String, dynamic>>> watchSyncedPlaylists() {
    final user = _auth.currentUser;
    if (user == null) return const Stream.empty();
    return _db.collection('users').doc(user.uid).collection('playlists').snapshots();
  }
}
`,
  },
  {
    path: 'lib/screens/player_screen.dart',
    language: 'dart',
    summary: 'Media3 ExoPlayer (HLS, DASH, RTSP), MediaKit (libmpv MPEG-TS/4K) i libVLC s HW/HW+/SW dekodiranjem, 4 sljedeće EPG emisije i Fire TV D-Pad tipkama.',
    content: `import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_vlc_player/flutter_vlc_player.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';
import 'package:video_player/video_player.dart';
import '../main.dart';
import '../services/iptv_service.dart';
import '../services/epg_service.dart';

enum TvPlayerEngine { media3ExoPlayer, mediaKit, vlc }
enum TvDecoderMode { auto, hw, hwPlus, sw }

class _PrevChannelIntent extends Intent {
  const _PrevChannelIntent();
}

class _NextChannelIntent extends Intent {
  const _NextChannelIntent();
}

class _PlayPauseIntent extends Intent {
  const _PlayPauseIntent();
}

class PlayerScreen extends StatefulWidget {
  final IptvService iptvService;
  final EpgService epgService;
  final AppUiTheme uiTheme;
  final bool prefer4k;
  final VoidCallback onCycleTheme;
  final VoidCallback onToggle4k;

  const PlayerScreen({
    super.key,
    required this.iptvService,
    required this.epgService,
    required this.uiTheme,
    required this.prefer4k,
    required this.onCycleTheme,
    required this.onToggle4k,
  });

  @override
  State<PlayerScreen> createState() => _PlayerScreenState();
}

class _PlayerScreenState extends State<PlayerScreen> {
  // Defaultni engine: AndroidX Media3 ExoPlayer (HLS, DASH, RTSP)
  TvPlayerEngine _engine = TvPlayerEngine.media3ExoPlayer;
  TvDecoderMode _decoderMode = TvDecoderMode.hwPlus;
  VideoPlayerController? _exoController;
  VlcPlayerController? _vlcController;

  // Sekundarni engine za MPEG-TS (.ts) i 4K HEVC streamove
  late final Player _mediaKitPlayer;
  late final VideoController _mediaKitController;

  List<IptvChannel> _channels = [];
  String? _openedCategory = 'Sve';
  String _contentTypeFilter = 'live'; // live, vod, series
  IptvChannel? _activeChannel;

  @override
  void initState() {
    super.initState();
    _mediaKitPlayer = Player();
    _mediaKitController = VideoController(_mediaKitPlayer);
    _applyMediaKitDecoder();
  }

  @override
  void dispose() {
    _exoController?.dispose();
    _vlcController?.dispose();
    _mediaKitPlayer.dispose();
    super.dispose();
  }

  Future<void> _applyMediaKitDecoder() async {
    final platform = _mediaKitPlayer.platform;
    if (platform is NativePlayer) {
      final hwdec = switch (_decoderMode) {
        TvDecoderMode.hw => 'mediacodec',
        TvDecoderMode.hwPlus => 'mediacodec-copy',
        TvDecoderMode.sw => 'no',
        TvDecoderMode.auto => 'auto',
      };
      await platform.setProperty('hwdec', hwdec);
      if (widget.prefer4k) {
        await platform.setProperty('scale', 'ewa_lanczossharp');
      }
    }
  }

  HwAcc _vlcHwAcc() {
    return switch (_decoderMode) {
      TvDecoderMode.hw => HwAcc.decoding,
      TvDecoderMode.hwPlus => HwAcc.full,
      TvDecoderMode.sw => HwAcc.disabled,
      TvDecoderMode.auto => HwAcc.auto,
    };
  }

  Future<void> _tuneChannel(IptvChannel ch) async {
    setState(() => _activeChannel = ch);
    await _exoController?.dispose();
    _exoController = null;
    await _vlcController?.dispose();
    _vlcController = null;

    if (_engine == TvPlayerEngine.vlc) {
      final vlc = VlcPlayerController.network(
        ch.url,
        hwAcc: _vlcHwAcc(),
        autoPlay: true,
        options: VlcPlayerOptions(),
      );
      _vlcController = vlc;
      if (mounted) setState(() {});
      return;
    }

    if (_engine == TvPlayerEngine.media3ExoPlayer) {
      final controller = VideoPlayerController.networkUrl(Uri.parse(ch.url));
      _exoController = controller;
      try {
        await controller.initialize();
        await controller.play();
        if (mounted) setState(() {});
        return;
      } catch (_) {
        // Automatski fallback na MediaKit ako Media3 ExoPlayer odbije MPEG-TS / RTSP stream
      }
    }

    await _applyMediaKitDecoder();
    await _mediaKitPlayer.open(Media(ch.url));
  }

  void _stepChannel(int delta) {
    final scoped = _channels.where((c) => c.contentType == _contentTypeFilter).toList();
    if (scoped.isEmpty) return;
    final currentIndex = _activeChannel == null
        ? -1
        : scoped.indexWhere((c) => c.url == _activeChannel!.url);
    final nextIndex = currentIndex < 0
        ? 0
        : (currentIndex + delta + scoped.length) % scoped.length;
    _tuneChannel(scoped[nextIndex]);
  }

  Future<void> _togglePause() async {
    if (_engine == TvPlayerEngine.vlc && _vlcController != null) {
      final playing = await _vlcController!.isPlaying() ?? false;
      if (playing) {
        await _vlcController!.pause();
      } else {
        await _vlcController!.play();
      }
      return;
    }
    if (_engine == TvPlayerEngine.media3ExoPlayer && _exoController != null) {
      if (_exoController!.value.isPlaying) {
        await _exoController!.pause();
      } else {
        await _exoController!.play();
      }
      return;
    }
    await _mediaKitPlayer.playOrPause();
  }

  Future<void> _stopPlayback() async {
    if (_engine == TvPlayerEngine.vlc && _vlcController != null) {
      await _vlcController!.stop();
      return;
    }
    if (_engine == TvPlayerEngine.media3ExoPlayer && _exoController != null) {
      await _exoController!.pause();
      await _exoController!.seekTo(Duration.zero);
      return;
    }
    await _mediaKitPlayer.pause();
    await _mediaKitPlayer.seek(Duration.zero);
  }

  Future<void> _seekRelative(int seconds) async {
    if (_engine == TvPlayerEngine.vlc && _vlcController != null) {
      final pos = await _vlcController!.getPosition();
      final next = pos + Duration(seconds: seconds);
      await _vlcController!.seekTo(next.isNegative ? Duration.zero : next);
      return;
    }
    if (_engine == TvPlayerEngine.media3ExoPlayer && _exoController != null) {
      final pos = _exoController!.value.position;
      final next = pos + Duration(seconds: seconds);
      await _exoController!.seekTo(next.isNegative ? Duration.zero : next);
      return;
    }
    final pos = _mediaKitPlayer.state.position;
    final next = pos + Duration(seconds: seconds);
    await _mediaKitPlayer.seek(next.isNegative ? Duration.zero : next);
  }

  Future<void> _pickLocalM3u() async {
    final loaded = await widget.iptvService.pickLocalM3uFile();
    if (loaded.isNotEmpty) {
      setState(() {
        _channels = loaded;
        _openedCategory = 'Sve';
      });
      await _tuneChannel(loaded.first);
    }
  }

  String _formatTime(DateTime dt) {
    final local = dt.toLocal();
    final hh = local.hour.toString().padLeft(2, '0');
    final mm = local.minute.toString().padLeft(2, '0');
    return '$hh:$mm';
  }

  @override
  Widget build(BuildContext context) {
    final currentEpg = _activeChannel?.tvgId != null
        ? widget.epgService.getCurrentProgram(_activeChannel!.tvgId!)
        : null;
    final nextFourEpg = _activeChannel?.tvgId != null
        ? widget.epgService.getNextPrograms(_activeChannel!.tvgId!, limit: 4)
        : <EpgEntry>[];

    final scopedChannels = _channels
        .where((c) => c.contentType == _contentTypeFilter)
        .toList();
    final categories = ['Sve', ...scopedChannels.map((c) => c.group).toSet()];
    final visibleChannels = _openedCategory == null
        ? <IptvChannel>[]
        : scopedChannels
            .where((c) => _openedCategory == 'Sve' || c.group == _openedCategory)
            .toList();

    return Shortcuts(
      shortcuts: <LogicalKeySet, Intent>{
        LogicalKeySet(LogicalKeyboardKey.mediaPlayPause): const _PlayPauseIntent(),
        LogicalKeySet(LogicalKeyboardKey.channelUp): const _PrevChannelIntent(),
        LogicalKeySet(LogicalKeyboardKey.channelDown): const _NextChannelIntent(),
      },
      child: Actions(
        actions: <Type, Action<Intent>>{
          _PlayPauseIntent: CallbackAction<_PlayPauseIntent>(
            onInvoke: (_) {
              _togglePause();
              return null;
            },
          ),
          _PrevChannelIntent: CallbackAction<_PrevChannelIntent>(
            onInvoke: (_) {
              _stepChannel(-1);
              return null;
            },
          ),
          _NextChannelIntent: CallbackAction<_NextChannelIntent>(
            onInvoke: (_) {
              _stepChannel(1);
              return null;
            },
          ),
        },
        child: Scaffold(
          appBar: AppBar(
            title: const Text('StreamVault IPTV'),
            actions: [
              DropdownButton<TvPlayerEngine>(
                value: _engine,
                underline: const SizedBox.shrink(),
                items: const [
                  DropdownMenuItem(
                    value: TvPlayerEngine.media3ExoPlayer,
                    child: Text('Media3 (HLS/DASH/RTSP)'),
                  ),
                  DropdownMenuItem(
                    value: TvPlayerEngine.mediaKit,
                    child: Text('libmpv (MPEG-TS/4K)'),
                  ),
                  DropdownMenuItem(
                    value: TvPlayerEngine.vlc,
                    child: Text('VLC (libVLC)'),
                  ),
                ],
                onChanged: (val) {
                  if (val == null) return;
                  setState(() => _engine = val);
                  if (_activeChannel != null) _tuneChannel(_activeChannel!);
                },
              ),
              const SizedBox(width: 8),
              DropdownButton<TvDecoderMode>(
                value: _decoderMode,
                underline: const SizedBox.shrink(),
                items: const [
                  DropdownMenuItem(value: TvDecoderMode.auto, child: Text('Dekoder: Auto')),
                  DropdownMenuItem(value: TvDecoderMode.hw, child: Text('HW (Hardverski)')),
                  DropdownMenuItem(value: TvDecoderMode.hwPlus, child: Text('HW+ (Napredni)')),
                  DropdownMenuItem(value: TvDecoderMode.sw, child: Text('SW (Softverski)')),
                ],
                onChanged: (val) {
                  if (val == null) return;
                  setState(() => _decoderMode = val);
                  _applyMediaKitDecoder();
                  if (_activeChannel != null) _tuneChannel(_activeChannel!);
                },
              ),
              IconButton(
                tooltip: widget.prefer4k ? '4K UHD aktivan' : 'Uključi 4K UHD',
                icon: Icon(widget.prefer4k ? Icons.four_k : Icons.hd_outlined),
                onPressed: widget.onToggle4k,
              ),
              IconButton(
                tooltip: 'Promijeni temu sučelja',
                icon: const Icon(Icons.palette_outlined),
                onPressed: widget.onCycleTheme,
              ),
              IconButton(
                tooltip: 'Odaberi lokalnu .m3u datoteku',
                icon: const Icon(Icons.folder_open),
                onPressed: _pickLocalM3u,
              ),
              IconButton(
                tooltip: 'Ručno osvježi liste',
                icon: const Icon(Icons.refresh),
                onPressed: () => widget.iptvService.refreshAllSavedPlaylists(),
              ),
            ],
          ),
          body: Row(
            children: [
              // 1. Lijevi stupac: Kategorije i grupe (TV Uživo, VOD, Serije)
              Container(
                width: 225,
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surface,
                  border: const Border(right: BorderSide(color: Color(0xFF1E293B))),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Padding(
                      padding: EdgeInsets.fromLTRB(14, 12, 14, 8),
                      child: Text(
                        'Kategorije i grupe',
                        style: TextStyle(fontWeight: FontWeight.w600),
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 0, 10, 10),
                      child: SegmentedButton<String>(
                        segments: const [
                          ButtonSegment(value: 'live', label: Text('TV')),
                          ButtonSegment(value: 'vod', label: Text('VOD')),
                          ButtonSegment(value: 'series', label: Text('Serije')),
                        ],
                        selected: {_contentTypeFilter == 'all' ? 'live' : _contentTypeFilter},
                        onSelectionChanged: (val) => setState(() {
                          _contentTypeFilter = val.first;
                          _openedCategory = 'Sve';
                        }),
                      ),
                    ),
                    const Divider(height: 1, color: Color(0xFF1E293B)),
                    Expanded(
                      child: ListView(
                        children: categories.map((cat) {
                          final count = cat == 'Sve'
                              ? scopedChannels.length
                              : scopedChannels.where((c) => c.group == cat).length;
                          final isOpen = _openedCategory == cat;
                          return ListTile(
                            selected: isOpen,
                            selectedTileColor: Theme.of(context).colorScheme.primary,
                            selectedColor: Colors.white,
                            title: Text(cat, overflow: TextOverflow.ellipsis),
                            trailing: Text('\$count'),
                            onTap: () => setState(() => _openedCategory = cat),
                          );
                        }).toList(),
                      ),
                    ),
                  ],
                ),
              ),

              // 2. Bočni stupac: Kanali za otvorenu kategoriju
              if (_openedCategory != null)
                Container(
                  width: 265,
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surface,
                    border: const Border(right: BorderSide(color: Color(0xFF1E293B))),
                  ),
                  child: Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                '\${_openedCategory!} (\${visibleChannels.length})',
                                style: const TextStyle(fontWeight: FontWeight.w600),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            IconButton(
                              tooltip: 'Zatvori popis kanala',
                              icon: const Icon(Icons.close, size: 18),
                              onPressed: () => setState(() => _openedCategory = null),
                            ),
                          ],
                        ),
                      ),
                      const Divider(height: 1, color: Color(0xFF1E293B)),
                      Expanded(
                        child: _channels.isEmpty
                            ? const Center(
                                child: Padding(
                                  padding: EdgeInsets.all(20),
                                  child: Text(
                                    'Samo player: povežite vlastiti Xtream login, M3U listu ili Stalker portal.',
                                    textAlign: TextAlign.center,
                                  ),
                                ),
                              )
                            : ListView(
                                children: visibleChannels
                                    .map((ch) => ListTile(
                                          selected: _activeChannel?.url == ch.url,
                                          title: Text(ch.name),
                                          subtitle: Text(ch.group),
                                          onTap: () => _tuneChannel(ch),
                                        ))
                                    .toList(),
                              ),
                      ),
                    ],
                  ),
                ),

              // 3. Video player + EPG (Lijevo: Trenutno na programu, Desno: Sljedeće 4 emisije)
              Expanded(
                child: Column(
                  children: [
                    Expanded(
                      child: _engine == TvPlayerEngine.vlc && _vlcController != null
                          ? Center(
                              child: VlcPlayer(
                                controller: _vlcController!,
                                aspectRatio: 16 / 9,
                                placeholder: const Center(child: CircularProgressIndicator()),
                              ),
                            )
                          : _engine == TvPlayerEngine.media3ExoPlayer &&
                                  _exoController != null &&
                                  _exoController!.value.isInitialized
                              ? Center(
                                  child: AspectRatio(
                                    aspectRatio: _exoController!.value.aspectRatio,
                                    child: VideoPlayer(_exoController!),
                                  ),
                                )
                              : Video(controller: _mediaKitController),
                    ),
                    if (_activeChannel != null)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(14),
                        color: Theme.of(context).colorScheme.surface,
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Text(
                                    'TRENUTNO NA PROGRAMU',
                                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    currentEpg != null
                                        ? '\${_formatTime(currentEpg.start)} – \${_formatTime(currentEpg.stop)} · \${currentEpg.title}'
                                        : '\${_activeChannel!.name} · Nema EPG podataka',
                                    style: const TextStyle(fontWeight: FontWeight.w600),
                                  ),
                                  if (currentEpg?.description != null)
                                    Text(
                                      currentEpg!.description!,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 12),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 16),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Text(
                                    'SLJEDEĆE 4 EMISIJE',
                                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600),
                                  ),
                                  const SizedBox(height: 4),
                                  if (nextFourEpg.isEmpty)
                                    const Text('Nema nadolazećih emisija', style: TextStyle(fontSize: 12))
                                  else
                                    ...nextFourEpg.map(
                                      (p) => Text(
                                        '\${_formatTime(p.start)} · \${p.title}',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(fontSize: 12),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            if (_activeChannel!.contentType == 'vod' ||
                                _activeChannel!.contentType == 'series') ...[
                              IconButton(
                                tooltip: 'Premotaj nazad 10s',
                                icon: const Icon(Icons.replay_10),
                                onPressed: () => _seekRelative(-10),
                              ),
                              IconButton(
                                tooltip: 'Pauza / Reproduciraj',
                                icon: const Icon(Icons.play_pause),
                                onPressed: _togglePause,
                              ),
                              IconButton(
                                tooltip: 'Stop',
                                icon: const Icon(Icons.stop),
                                onPressed: _stopPlayback,
                              ),
                              IconButton(
                                tooltip: 'Premotaj naprijed 10s',
                                icon: const Icon(Icons.forward_10),
                                onPressed: () => _seekRelative(10),
                              ),
                            ],
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
`,
  },
  {
    path: 'android/app/build.gradle.kts',
    language: 'kotlin',
    summary: 'Android Gradle konfiguracija za Media3 ExoPlayer (HLS, DASH, RTSP), 4K MediaCodec i HW/HW+ dekodiranje.',
    content: `android {
    defaultConfig {
        minSdk = 21
        targetSdk = 34
    }
}

dependencies {
    val media3Version = "1.5.1"

    // Defaultni AndroidX Media3 ExoPlayer za sve Android uređaje, Android TV i Fire TV
    implementation("androidx.media3:media3-exoplayer:$media3Version")
    implementation("androidx.media3:media3-exoplayer-hls:$media3Version")
    implementation("androidx.media3:media3-exoplayer-dash:$media3Version")
    implementation("androidx.media3:media3-exoplayer-rtsp:$media3Version")
    implementation("androidx.media3:media3-ui:$media3Version")
}
`,
  },
  {
    path: 'android/app/src/main/AndroidManifest.xml',
    language: 'xml',
    summary: 'AndroidManifest.xml s Leanback i D-Pad podrškom za sve Android mobitele, tablete, Android TV i Amazon Fire TV uređaje.',
    content: `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />

    <!-- Kompatibilnost za sve Android uređaje, Android TV Boxove i Amazon Fire TV -->
    <uses-feature android:name="android.software.leanback" android:required="false" />
    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />

    <application
        android:label="StreamVault IPTV"
        android:usesCleartextTraffic="true"
        android:banner="@mipmap/ic_launcher">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:launchMode="singleTop"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|locale|layoutDirection|fontScale|screenLayout|density|uiMode"
            android:hardwareAccelerated="true"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
  },
];
