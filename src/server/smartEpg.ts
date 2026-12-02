export interface SmartEpgChannelInput {
  id: string;
  name: string;
  tvgId?: string;
  tvgName?: string;
  group?: string;
}

export interface SmartEpgProgramOutput {
  id: string;
  channelId: string;
  channelName?: string;
  channelIcon?: string;
  title: string;
  description?: string;
  category?: string;
  startMs: number;
  stopMs: number;
}

export interface SmartEpgResult {
  programs: SmartEpgProgramOutput[];
  matchedChannels: number;
  totalChannels: number;
  sourcesChecked: number;
  sourcesSucceeded: number;
  matchedFromCache: boolean;
  unmatchedSample: string[];
  fetchedAt: string;
}

interface EpgSourceSpec {
  url: string;
  label: string;
  tags: string[];
}

const BAZA_SF = 'https://epg.serbianforum.org/losmij/';
const BAZA_ES = 'https://epgshare01.online/epgshare01/';
const BAZA_PW = 'https://epg.pw/xmltv/';
const BAZA_OE = 'https://www.open-epg.com/files/';
const BAZA_FE = 'https://www.free-epg.de/api/epg/';

export const SMART_EPG_SOURCES: EpgSourceSpec[] = [
  // EX-YU & Balkan (HR, RS, BA, SI, CG, MK, AL)
  { url: `${BAZA_ES}epg_ripper_HR1.xml.gz`, label: 'epg_ripper_HR1', tags: ['hr', 'exyu'] },
  { url: `${BAZA_OE}croatia.xml.gz`, label: 'croatia.xml.gz', tags: ['hr', 'exyu'] },
  { url: `${BAZA_OE}croatia1.xml.gz`, label: 'croatia1.xml.gz', tags: ['hr', 'exyu'] },
  { url: `${BAZA_FE}hr.xml.gz`, label: 'free-epg hr', tags: ['hr', 'exyu'] },
  { url: 'https://tvprofil.net/xmltv/data/epg_tvprofil.net.xml', label: 'tvprofil.net', tags: ['hr', 'ba', 'rs', 'slo', 'exyu'] },
  { url: 'https://tvprofil.net/xmltv/data/epg_sport_live_tvprofil.net.xml', label: 'tvprofil sport', tags: ['hr', 'ba', 'rs', 'slo', 'exyu', 'sport'] },
  { url: `${BAZA_SF}epg.xml.gz`, label: 'serbianforum epg', tags: ['rs', 'ba', 'hr', 'cg', 'exyu'] },
  { url: `${BAZA_ES}epg_ripper_SPORTKLUB1.xml.gz`, label: 'epg_ripper_SPORTKLUB1', tags: ['hr', 'rs', 'ba', 'slo', 'exyu', 'sport'] },
  { url: `${BAZA_ES}epg_ripper_BA1.xml.gz`, label: 'epg_ripper_BA1', tags: ['ba', 'exyu'] },
  { url: `${BAZA_OE}bosnia1.xml.gz`, label: 'bosnia1.xml.gz', tags: ['ba', 'exyu'] },
  { url: `${BAZA_ES}epg_ripper_RS1.xml.gz`, label: 'epg_ripper_RS1', tags: ['rs', 'exyu'] },
  { url: `${BAZA_OE}serbia.xml.gz`, label: 'serbia.xml.gz', tags: ['rs', 'exyu'] },
  { url: `${BAZA_OE}serbia1.xml.gz`, label: 'serbia1.xml.gz', tags: ['rs', 'exyu'] },
  { url: `${BAZA_OE}slovenia.xml.gz`, label: 'slovenia.xml.gz', tags: ['slo', 'exyu'] },
  { url: `${BAZA_OE}slovenia1.xml.gz`, label: 'slovenia1.xml.gz', tags: ['slo', 'exyu'] },
  { url: `${BAZA_OE}montenegro.xml.gz`, label: 'montenegro.xml.gz', tags: ['cg', 'exyu'] },
  { url: `${BAZA_OE}macedonia1.xml.gz`, label: 'macedonia1.xml.gz', tags: ['mk', 'exyu'] },
  { url: `${BAZA_OE}albania1.xml.gz`, label: 'albania1.xml.gz', tags: ['al'] },
  { url: `${BAZA_FE}al.xml.gz`, label: 'free-epg al', tags: ['al'] },
  { url: 'http://epgtvviet.ddns.net/epg.xml', label: 'epgtvviet', tags: ['exyu'] },

  // DACH (Njemačka, Austrija, Švicarska)
  { url: `${BAZA_ES}epg_ripper_DE1.xml.gz`, label: 'epg_ripper_DE1', tags: ['de'] },
  { url: `${BAZA_PW}epg_DE.xml.gz`, label: 'epg.pw DE', tags: ['de'] },
  { url: `${BAZA_OE}germany.xml.gz`, label: 'germany.xml.gz', tags: ['de'] },
  { url: `${BAZA_OE}germany1.xml.gz`, label: 'germany1.xml.gz', tags: ['de'] },
  { url: `${BAZA_FE}de.xml.gz`, label: 'free-epg de', tags: ['de'] },
  { url: `${BAZA_ES}epg_ripper_AT1.xml.gz`, label: 'epg_ripper_AT1', tags: ['at', 'de'] },
  { url: `${BAZA_OE}austria.xml.gz`, label: 'austria.xml.gz', tags: ['at', 'de'] },
  { url: `${BAZA_OE}austria1.xml.gz`, label: 'austria1.xml.gz', tags: ['at', 'de'] },
  { url: `${BAZA_ES}epg_ripper_CH1.xml.gz`, label: 'epg_ripper_CH1', tags: ['ch', 'de'] },
  { url: `${BAZA_OE}switzerland1.xml.gz`, label: 'switzerland1.xml.gz', tags: ['ch', 'de'] },

  // UK, Irska, SAD, Kanada, Australija, Sport
  { url: `${BAZA_ES}epg_ripper_UK1.xml.gz`, label: 'epg_ripper_UK1', tags: ['uk'] },
  { url: `${BAZA_OE}uk1.xml.gz`, label: 'uk1.xml.gz', tags: ['uk'] },
  { url: `${BAZA_ES}epg_ripper_IE1.xml.gz`, label: 'epg_ripper_IE1', tags: ['ie', 'uk'] },
  { url: `${BAZA_ES}epg_ripper_US2.xml.gz`, label: 'epg_ripper_US2', tags: ['us'] },
  { url: `${BAZA_ES}epg_ripper_US_SPORTS1.xml.gz`, label: 'epg_ripper_US_SPORTS1', tags: ['us', 'sport'] },
  { url: `${BAZA_OE}unitedstates1.xml.gz`, label: 'unitedstates1.xml.gz', tags: ['us'] },
  { url: `${BAZA_OE}unitedstates2.xml.gz`, label: 'unitedstates2.xml.gz', tags: ['us'] },
  { url: `${BAZA_ES}epg_ripper_CA2.xml.gz`, label: 'epg_ripper_CA2', tags: ['ca'] },
  { url: `${BAZA_OE}canada1.xml.gz`, label: 'canada1.xml.gz', tags: ['ca'] },
  { url: `${BAZA_ES}epg_ripper_AU1.xml.gz`, label: 'epg_ripper_AU1', tags: ['au'] },
  { url: `${BAZA_OE}australia1.xml.gz`, label: 'australia1.xml.gz', tags: ['au'] },

  // Zapadna i Južna Europa (IT, FR, ES, PT, NL, BE)
  { url: `${BAZA_ES}epg_ripper_IT1.xml.gz`, label: 'epg_ripper_IT1', tags: ['it'] },
  { url: `${BAZA_OE}italy1.xml.gz`, label: 'italy1.xml.gz', tags: ['it'] },
  { url: `${BAZA_ES}epg_ripper_FR1.xml.gz`, label: 'epg_ripper_FR1', tags: ['fr'] },
  { url: `${BAZA_OE}france.xml.gz`, label: 'france.xml.gz', tags: ['fr'] },
  { url: `${BAZA_OE}france1.xml.gz`, label: 'france1.xml.gz', tags: ['fr'] },
  { url: `${BAZA_FE}fr.xml.gz`, label: 'free-epg fr', tags: ['fr'] },
  { url: `${BAZA_PW}epg_FR.xml.gz`, label: 'epg.pw FR', tags: ['fr'] },
  { url: `${BAZA_ES}epg_ripper_ES1.xml.gz`, label: 'epg_ripper_ES1', tags: ['es'] },
  { url: `${BAZA_OE}spain1.xml.gz`, label: 'spain1.xml.gz', tags: ['es'] },
  { url: `${BAZA_OE}spain2.xml.gz`, label: 'spain2.xml.gz', tags: ['es'] },
  { url: `${BAZA_ES}epg_ripper_PT1.xml.gz`, label: 'epg_ripper_PT1', tags: ['pt'] },
  { url: `${BAZA_OE}portugal1.xml.gz`, label: 'portugal1.xml.gz', tags: ['pt'] },
  { url: `${BAZA_ES}epg_ripper_NL1.xml.gz`, label: 'epg_ripper_NL1', tags: ['nl'] },
  { url: `${BAZA_OE}netherlands.xml.gz`, label: 'netherlands.xml.gz', tags: ['nl'] },
  { url: `${BAZA_OE}netherlands1.xml.gz`, label: 'netherlands1.xml.gz', tags: ['nl'] },
  { url: `${BAZA_OE}belgium.xml.gz`, label: 'belgium.xml.gz', tags: ['be'] },
  { url: `${BAZA_OE}belgium1.xml.gz`, label: 'belgium1.xml.gz', tags: ['be'] },

  // Srednja, Istočna Europa, Balkan i Turska
  { url: `${BAZA_ES}epg_ripper_PL1.xml.gz`, label: 'epg_ripper_PL1', tags: ['pl'] },
  { url: `${BAZA_OE}poland1.xml.gz`, label: 'poland1.xml.gz', tags: ['pl'] },
  { url: `${BAZA_FE}pl.xml.gz`, label: 'free-epg pl', tags: ['pl'] },
  { url: `${BAZA_ES}epg_ripper_CZ1.xml.gz`, label: 'epg_ripper_CZ1', tags: ['cz'] },
  { url: `${BAZA_OE}czech.xml.gz`, label: 'czech.xml.gz', tags: ['cz'] },
  { url: `${BAZA_OE}czech1.xml.gz`, label: 'czech1.xml.gz', tags: ['cz'] },
  { url: `${BAZA_ES}epg_ripper_SK1.xml.gz`, label: 'epg_ripper_SK1', tags: ['sk'] },
  { url: `${BAZA_OE}slovakia.xml.gz`, label: 'slovakia.xml.gz', tags: ['sk'] },
  { url: `${BAZA_OE}slovakia1.xml.gz`, label: 'slovakia1.xml.gz', tags: ['sk'] },
  { url: `${BAZA_ES}epg_ripper_HU1.xml.gz`, label: 'epg_ripper_HU1', tags: ['hu'] },
  { url: `${BAZA_OE}hungary1.xml.gz`, label: 'hungary1.xml.gz', tags: ['hu'] },
  { url: `${BAZA_ES}epg_ripper_RO1.xml.gz`, label: 'epg_ripper_RO1', tags: ['ro'] },
  { url: `${BAZA_OE}romania1.xml.gz`, label: 'romania1.xml.gz', tags: ['ro'] },
  { url: `${BAZA_ES}epg_ripper_BG1.xml.gz`, label: 'epg_ripper_BG1', tags: ['bg'] },
  { url: `${BAZA_OE}bulgaria1.xml.gz`, label: 'bulgaria1.xml.gz', tags: ['bg'] },
  { url: `${BAZA_ES}epg_ripper_GR1.xml.gz`, label: 'epg_ripper_GR1', tags: ['gr'] },
  { url: `${BAZA_OE}greece1.xml.gz`, label: 'greece1.xml.gz', tags: ['gr'] },
  { url: `${BAZA_ES}epg_ripper_TR1.xml.gz`, label: 'epg_ripper_TR1', tags: ['tr'] },
  { url: `${BAZA_OE}turkey1.xml.gz`, label: 'turkey1.xml.gz', tags: ['tr'] },
  { url: `${BAZA_ES}epg_ripper_UA1.xml.gz`, label: 'epg_ripper_UA1', tags: ['ua'] },
  { url: `${BAZA_OE}ukraine1.xml.gz`, label: 'ukraine1.xml.gz', tags: ['ua'] },
  { url: `${BAZA_OE}russia1.xml.gz`, label: 'russia1.xml.gz', tags: ['ru'] },

  // Skandinavija (SE, NO, DK, FI)
  { url: `${BAZA_ES}epg_ripper_SE1.xml.gz`, label: 'epg_ripper_SE1', tags: ['se'] },
  { url: `${BAZA_OE}sweden1.xml.gz`, label: 'sweden1.xml.gz', tags: ['se'] },
  { url: `${BAZA_ES}epg_ripper_NO1.xml.gz`, label: 'epg_ripper_NO1', tags: ['no'] },
  { url: `${BAZA_OE}norway1.xml.gz`, label: 'norway1.xml.gz', tags: ['no'] },
  { url: `${BAZA_ES}epg_ripper_DK1.xml.gz`, label: 'epg_ripper_DK1', tags: ['dk'] },
  { url: `${BAZA_OE}denmark1.xml.gz`, label: 'denmark1.xml.gz', tags: ['dk'] },
  { url: `${BAZA_ES}epg_ripper_FI1.xml.gz`, label: 'epg_ripper_FI1', tags: ['fi'] },
  { url: `${BAZA_OE}finland1.xml.gz`, label: 'finland1.xml.gz', tags: ['fi'] },

  // LatAm, MENA & Global FAST kanali
  { url: `${BAZA_ES}epg_ripper_BR1.xml.gz`, label: 'epg_ripper_BR1', tags: ['br'] },
  { url: `${BAZA_OE}brazil1.xml.gz`, label: 'brazil1.xml.gz', tags: ['br'] },
  { url: `${BAZA_ES}epg_ripper_MX1.xml.gz`, label: 'epg_ripper_MX1', tags: ['mx'] },
  { url: `${BAZA_OE}mexico1.xml.gz`, label: 'mexico1.xml.gz', tags: ['mx'] },
  { url: `${BAZA_OE}argentina1.xml.gz`, label: 'argentina1.xml.gz', tags: ['ar'] },
  { url: `${BAZA_ES}epg_ripper_AE1.xml.gz`, label: 'epg_ripper_AE1', tags: ['ae', 'sport'] },
  { url: `${BAZA_ES}epg_ripper_ZA1.xml.gz`, label: 'epg_ripper_ZA1', tags: ['za', 'sport'] },
  { url: `${BAZA_ES}epg_ripper_PLEX1.xml.gz`, label: 'epg_ripper_PLEX1', tags: ['us', 'uk'] },
];

const EPGPW_JSON_CHANNELS = ['381834'];

export const SMART_EPG_SYNONYMS: Record<string, string> = {
  htv1: 'hrt1',
  hrt1hr: 'hrt1',
  htv2: 'hrt2',
  hrt2hr: 'hrt2',
  htv3: 'hrt3',
  hrt3hr: 'hrt3',
  htv4: 'hrt4',
  hrt4hr: 'hrt4',
  rtlhr: 'rtl',
  rtl2hr: 'rtl2',
  rtlkockicahr: 'rtlkockica',
  rtllivinghr: 'rtlliving',
  rtladriahr: 'rtladria',
  rtlcrimehr: 'rtlcrime',
  rtlpassionhr: 'rtlpassion',
  rtlcroworld: 'rtlcroatiaworld',
  rtlworld: 'rtlcroatiaworld',
  novahr: 'novatv',
  domahr: 'domatv',
  novasrs: 'novas',
  novabhba: 'novabh',
  n1: 'n1ba',
  n1bih: 'n1ba',
  n1cro: 'n1hr',
  n1srb: 'n1rs',
  prvasrpskatv: 'prva',
  prvatv: 'prva',
  prvars: 'prva',
  prvacg: 'prvatvcg',
  rtvvojvodina: 'rtv1',
  tvsarajevo: 'tvsa',
  tvcg1: 'rtcg1',
  tvcg2: 'rtcg2',
  hbo: 'hbo1',
  hbohr: 'hbo1',
  hbors: 'hbo1',
  hbocomedy: 'hbo2',
  hbo2hr: 'hbo2',
  hbo2rs: 'hbo2',
  hbo3hr: 'hbo3',
  hbo3rs: 'hbo3',
  cinemax: 'cinemax1',
  cinemaxhr: 'cinemax1',
  cinemax2hr: 'cinemax2',
  cinestar: 'cinestartv1',
  cinestartv: 'cinestartv1',
  cinestar1: 'cinestartv1',
  cinestartv2: 'cinestartv2',
  cinestar2: 'cinestartv2',
  cinestarpremiere: 'cinestarpremiere1',
  cinestarprem1: 'cinestarpremiere1',
  cinestartvpremiere1: 'cinestarpremiere1',
  cinestarpremiere2: 'cinestarpremiere2',
  cinestarprem2: 'cinestarpremiere2',
  cinestartvpremiere2: 'cinestarpremiere2',
  cinestarcomedy: 'cinestartvcomedy',
  cinestartvcomedyfamily: 'cinestartvcomedy',
  cinestaractionthriller: 'cinestaraction',
  cinestartvactionthriller: 'cinestaraction',
  cinestarat: 'cinestaraction',
  cinestarfantasy: 'cinestartvfantasy',
  klasiktv: 'klasik',
  fox: 'star',
  foxtv: 'star',
  foxlife: 'starlife',
  foxcrime: 'starcrime',
  foxmovies: 'starmovies',
  universal: 'diva',
  universalchannel: 'diva',
  tv1000balkan: 'viasatkinobalkan',
  tv1000: 'viasatkinobalkan',
  discoveryeurope: 'discoverychannel',
  discovery: 'discoverychannel',
  discoverytlc: 'tlc',
  discoveryanimal: 'animalplanet',
  nationalgeographicwild: 'natgeowild',
  historychannel: 'history',
  historychannel2: 'history2',
  crimeinvestigation: 'ci',
  maxsport1hr: 'maxsport1',
  maxsport2hr: 'maxsport2',
  sportklubhr: 'sportklub1hr',
  sportklub1: 'sportklub1hr',
  sk1hr: 'sportklub1hr',
  sk1: 'sportklub1hr',
  sportklubplushr: 'sportklub2hr',
  sportklub2: 'sportklub2hr',
  sk2hr: 'sportklub2hr',
  sk2: 'sportklub2hr',
  sportklubplusprimesrbija: 'sportklub3hr',
  sportklub3: 'sportklub3hr',
  sk3hr: 'sportklub3hr',
  sk3: 'sportklub3hr',
  sportklub4: 'sportklub4hr',
  sk4: 'sportklub4hr',
  sportklub5: 'sportklub5hr',
  sk5: 'sportklub5hr',
  sportklub6: 'sportklub6hr',
  sk6: 'sportklub6hr',
  sportklub7: 'sportklub7sr',
  sk7: 'sportklub7sr',
  sportklub8: 'sportklub8sr',
  sk8: 'sportklub8sr',
  sportklub9: 'sportklub9sr',
  sk9: 'sportklub9sr',
  sportklub10: 'sportklub10sr',
  sk10: 'sportklub10sr',
  skhd: 'sportklubhd',
  sportklub: 'sportklubhd',
  skfight: 'fightchannel',
  skesports: 'sportklubesports',
  skgolf: 'sportklubgolf',
  arenasport1: 'arenasport1hr',
  arenasport2: 'arenasport2hr',
  arenasport3: 'arenasport3hr',
  arenasport4: 'arenasport4hr',
  arenasport5: 'arenasport5hr',
  arenasport6: 'arenasport6hr',
  arenasport7: 'arenasport7hr',
  arenasport8: 'arenasport8hr',
  arenasport9: 'arenasport9hr',
  arenasport10: 'arenasport10hr',
  arenasport1ba: 'arenasport1bih',
  arenasport2ba: 'arenasport2bih',
  arenasport3ba: 'arenasport3bih',
  arenapremium1: 'arenasport1premium',
  arenapremium2: 'arenasport2premium',
  arenapremium3: 'arenasport3premium',
  arenapremium4: 'arenasport4premium',
  arenapremium5: 'arenasport5premium',
  eurosport: 'eurosport1',
  eurosport1hr: 'eurosport1',
  eurosport2hr: 'eurosport2',
  novacinema1: 'novacinema',
  novasport: 'novasport1',
  maxsport1: 'maxsport1hr',
  maxsport2: 'maxsport2hr',
  hrt1croatia: 'hrt1',
  hrt2croatia: 'hrt2',
  rts1: 'rts1rs',
  rts2: 'rts2rs',
  rts3: 'rts3rs',
  b92: 'b92rs',
  pink: 'pinktv',
  pink1: 'pinktv',
  slovenija1: 'tvslovenija1',
  slovenija2: 'tvslovenija2',
  tvslo1: 'tvslovenija1',
  tvslo2: 'tvslovenija2',
  pop: 'poptv',
  kanal_a: 'kanala',
  skycinema: 'skycinemapremiere',
  skysportsfootball: 'skysportsfball',
  skysportspl: 'skysportspremierleague',
  tntsports1: 'tntsports1uk',
  tntsports2: 'tntsports2uk',
  dazn1de: 'dazn1',
  dazn2de: 'dazn2',
};

const MAPA_DRZAVA: Record<string, string> = {
  cro: 'hr',
  hrvatska: 'hr',
  bih: 'ba',
  bosna: 'ba',
  sr: 'rs',
  srb: 'rs',
  srbija: 'rs',
  me: 'cg',
  si: 'slo',
  slovenija: 'slo',
  mkd: 'mk',
  makedonija: 'mk',
  ger: 'de',
  germany: 'de',
  deutschland: 'de',
  france: 'fr',
  aut: 'at',
  austria: 'at',
  sui: 'ch',
  swiss: 'ch',
  ita: 'it',
  italy: 'it',
  esp: 'es',
  spain: 'es',
  por: 'pt',
  portugal: 'pt',
  gb: 'uk',
  uk: 'uk',
  ire: 'ie',
  ireland: 'ie',
  usa: 'us',
  can: 'ca',
  canada: 'ca',
  aus: 'au',
  australia: 'au',
  netherlands: 'nl',
  ned: 'nl',
  belgium: 'be',
  bel: 'be',
  czech: 'cz',
  cze: 'cz',
  slovakia: 'sk',
  svk: 'sk',
  hun: 'hu',
  hungary: 'hu',
  rom: 'ro',
  romania: 'ro',
  bul: 'bg',
  bulgaria: 'bg',
  gre: 'gr',
  greece: 'gr',
  tur: 'tr',
  turkey: 'tr',
  pol: 'pl',
  poland: 'pl',
  alb: 'al',
  albania: 'al',
  rus: 'ru',
  russia: 'ru',
  ukr: 'ua',
  ukraine: 'ua',
  swe: 'se',
  sweden: 'se',
  nor: 'no',
  norway: 'no',
  den: 'dk',
  denmark: 'dk',
  fin: 'fi',
  finland: 'fi',
  bra: 'br',
  brazil: 'br',
  mex: 'mx',
  mexico: 'mx',
  arg: 'ar',
  argentina: 'ar',
};

const DRZAVE_SET = new Set([
  'hr',
  'cro',
  'hrvatska',
  'bih',
  'ba',
  'bosna',
  'rs',
  'sr',
  'srb',
  'srbija',
  'cg',
  'me',
  'slo',
  'si',
  'slovenija',
  'mk',
  'mkd',
  'makedonija',
  'al',
  'alb',
  'albania',
  'exyu',
  'yu',
  'de',
  'ger',
  'germany',
  'deutschland',
  'fr',
  'france',
  'at',
  'aut',
  'austria',
  'ch',
  'sui',
  'swiss',
  'it',
  'ita',
  'italy',
  'es',
  'esp',
  'spain',
  'pt',
  'por',
  'portugal',
  'uk',
  'gb',
  'ie',
  'ire',
  'ireland',
  'us',
  'usa',
  'ca',
  'can',
  'canada',
  'au',
  'aus',
  'australia',
  'nl',
  'ned',
  'netherlands',
  'be',
  'bel',
  'belgium',
  'cz',
  'cze',
  'czech',
  'sk',
  'svk',
  'slovakia',
  'hu',
  'hun',
  'hungary',
  'ro',
  'rom',
  'romania',
  'bg',
  'bul',
  'bulgaria',
  'gr',
  'gre',
  'greece',
  'tr',
  'tur',
  'turkey',
  'pl',
  'pol',
  'poland',
  'ru',
  'rus',
  'russia',
  'ua',
  'ukr',
  'ukraine',
  'se',
  'swe',
  'sweden',
  'no',
  'nor',
  'norway',
  'dk',
  'den',
  'denmark',
  'fi',
  'fin',
  'finland',
  'br',
  'bra',
  'brazil',
  'mx',
  'mex',
  'mexico',
  'ar',
  'arg',
  'argentina',
  'ae',
  'za',
]);

const PREFIKSI_SET = new Set([
  ...DRZAVE_SET,
  'ex-yu',
  'ex yu',
  'sky',
  'sport',
  'sports',
  'film',
  'movies',
  'doc',
  'kids',
  'music',
  'news',
  'info',
  'vip',
  'general',
  'ostalo',
]);

const SMETNJE_RIJECI = new Set([
  'hd',
  'fhd',
  'uhd',
  '4k',
  '8k',
  'hevc',
  'hevec',
  'h264',
  'h265',
  'x264',
  'x265',
  'sd',
  'lq',
  'hq',
  'raw',
  'vip',
  'backup',
  'bkp',
  '1080p',
  '720p',
  '50fps',
  '60fps',
  'channel',
  'televizija',
  'tv',
]);

function makniZagrade(tekst: string): string {
  const out: string[] = [];
  let depth = 0;
  for (const ch of tekst) {
    if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      if (depth > 0) depth -= 1;
      out.push(' ');
    } else if (depth === 0) {
      out.push(ch);
    }
  }
  return out.join('');
}

function podijeliPrefiks(t: string): [string, string] {
  for (const sep of [':', '|', '/', ' - ', '-']) {
    const idx = t.indexOf(sep);
    if (idx >= 0) {
      return [t.slice(0, idx).trim(), t.slice(idx + sep.length).trim()];
    }
  }
  return ['', t];
}

export function izvadiDrzavu(tekst: string): string {
  if (!tekst) return '';
  const t = makniZagrade(tekst).trim();
  const [lijevo] = podijeliPrefiks(t);
  const kod = lijevo.toLowerCase();
  if (DRZAVE_SET.has(kod)) {
    return MAPA_DRZAVA[kod] ?? (kod.length === 2 ? kod : '');
  }
  const tokens = t.toLowerCase().match(/[a-z]+/g) || [];
  for (const token of tokens) {
    if (MAPA_DRZAVA[token]) return MAPA_DRZAVA[token];
  }
  return '';
}

export function ocistiPrefikse(tekst: string): string {
  if (!tekst) return '';
  let t = makniZagrade(tekst).trim();
  t = t.replace(/^[0-9.\-|:\s)]+/, '').trim();
  for (let i = 0; i < 2; i += 1) {
    const [lijevo, desno] = podijeliPrefiks(t);
    if (PREFIKSI_SET.has(lijevo.toLowerCase()) && desno) {
      t = desno;
    } else {
      break;
    }
  }
  return t.split(/\s+/).filter(Boolean).join(' ');
}

export function ocistiKanalKljuc(tekst: string): string {
  if (!tekst) return '';
  let t = ocistiPrefikse(tekst);
  t = t
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .trim();

  t = t.replace(
    /\.(hr|rs|srb|ba|bih|si|slo|mk|me|de|at|ch|fr|it|uk|nl|be|cz|sk|pl|al|es|pt|hu|ro|bg|gr|tr|ua|ru|se|no|dk|fi|us|ca|au|ie|br|mx|ar|ae|za|tv|com|net|org|eu|info)$/i,
    '',
  );

  const rijeci = t.match(/[a-z0-9]+/g) || [];
  if (rijeci.length > 1 && DRZAVE_SET.has(rijeci[rijeci.length - 1])) {
    rijeci.pop();
  }
  if (rijeci.length > 1 && rijeci[0] === 'tv') {
    rijeci.shift();
  }
  let cisto = rijeci.filter((r) => !SMETNJE_RIJECI.has(r)).join('');

  if (/^htv\d+$/.test(cisto)) {
    cisto = `hrt${cisto.slice(3)}`;
  } else if (/^sk\d+$/.test(cisto)) {
    cisto = `sportklub${cisto.slice(2)}`;
  } else if (/^as\d+$/.test(cisto)) {
    cisto = `arenasport${cisto.slice(2)}`;
  }

  return SMART_EPG_SYNONYMS[cisto] || cisto;
}

// Python difflib.SequenceMatcher.ratio() equivalent (Gestalt pattern matching)
function sequenceMatcherRatio(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;

  const findLongestMatch = (aStart: number, aEnd: number, bStart: number, bEnd: number) => {
    let bestI = aStart;
    let bestJ = bStart;
    let bestSize = 0;
    let j2len = new Map<number, number>();

    for (let i = aStart; i < aEnd; i += 1) {
      const nextJ2len = new Map<number, number>();
      for (let j = bStart; j < bEnd; j += 1) {
        if (a[i] === b[j]) {
          const k = (j2len.get(j - 1) || 0) + 1;
          nextJ2len.set(j, k);
          if (k > bestSize) {
            bestSize = k;
            bestI = i - k + 1;
            bestJ = j - k + 1;
          }
        }
      }
      j2len = nextJ2len;
    }
    return { i: bestI, j: bestJ, size: bestSize };
  };

  let matches = 0;
  const stack: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  while (stack.length > 0) {
    const [a0, a1, b0, b1] = stack.pop()!;
    const { i, j, size } = findLongestMatch(a0, a1, b0, b1);
    if (size > 0) {
      matches += size;
      if (a0 < i && b0 < j) stack.push([a0, i, b0, j]);
      if (i + size < a1 && j + size < b1) stack.push([i + size, a1, j + size, b1]);
    }
  }
  return (2 * matches) / (a.length + b.length);
}

function findClosestKey(target: string, candidates: string[], cutoff = 0.9): string | null {
  if (target.length < 5 || /\d/.test(target)) return null;
  let bestKey: string | null = null;
  let bestScore = cutoff;
  for (const cand of candidates) {
    const maxLen = Math.max(target.length, cand.length);
    const minLen = Math.min(target.length, cand.length);
    if ((2 * minLen) / (target.length + cand.length) < cutoff) continue;
    if (Math.abs(target.length - cand.length) > Math.ceil(maxLen * 0.25)) continue;
    const score = sequenceMatcherRatio(target, cand);
    if (score >= bestScore) {
      bestScore = score;
      bestKey = cand;
    }
  }
  return bestKey;
}

function decodeXmlEntities(text: string): string {
  const unwrapped = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return unwrapped
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function parseXmltvDate(raw: string): number {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}:?\d{2}|Z|UTC|GMT)?/i,
  );
  if (match) {
    const [, y, m, d, hh, mm, ss = '00', rawTz] = match;
    const isoBase = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    if (!rawTz || /^(Z|UTC|GMT)$/i.test(rawTz)) {
      return Date.parse(`${isoBase}Z`);
    }
    const cleanTz = rawTz.includes(':') ? rawTz : `${rawTz.slice(0, 3)}:${rawTz.slice(3)}`;
    return Date.parse(`${isoBase}${cleanTz}`);
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? NaN : parsed;
}

interface CompactXmltvChannel {
  ecid: string;
  ecidLower: string;
  keys: string[];
  icon?: string;
}

interface CompactXmltvProg {
  startMs: number;
  stopMs: number;
  title: string;
  description?: string;
  category?: string;
  icon?: string;
}

interface ParsedXmltvSource {
  label: string;
  channels: CompactXmltvChannel[];
  programmesByChannelLower: Map<string, CompactXmltvProg[]>;
  parsedAt: number;
}

const SOURCE_CACHE_TTL_MS = 30 * 60 * 1000;
const smartEpgSourceCache = new Map<string, { expiresAt: number; data: ParsedXmltvSource }>();

function buildCompactSourceFromXml(xml: string, label: string): ParsedXmltvSource {
  const channelsMap = new Map<string, CompactXmltvChannel>();
  const channelRegex = /<channel\s+[^>]*id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/channel>/gi;
  let chMatch: RegExpExecArray | null;
  while ((chMatch = channelRegex.exec(xml)) !== null) {
    const ecid = decodeXmlEntities(chMatch[1]);
    if (!ecid) continue;
    const ecidLower = ecid.toLowerCase();
    const keySet = new Set<string>();
    const cidKey = ocistiKanalKljuc(ecid);
    if (cidKey) keySet.add(cidKey);

    const dnRegex = /<display-name[^>]*>([\s\S]*?)<\/display-name>/gi;
    let dnMatch: RegExpExecArray | null;
    while ((dnMatch = dnRegex.exec(chMatch[2])) !== null) {
      const dn = decodeXmlEntities(dnMatch[1]);
      if (!dn) continue;
      const dk = ocistiKanalKljuc(dn);
      if (dk) keySet.add(dk);
    }

    const iconMatch = chMatch[2].match(/<icon[^>]*\bsrc=["']([^"']+)["'][^>]*>/i);
    const rawIcon = iconMatch?.[1] ? decodeXmlEntities(iconMatch[1]) : undefined;
    const icon = rawIcon && /^https?:\/\//i.test(rawIcon) ? rawIcon : undefined;

    channelsMap.set(ecidLower, {
      ecid,
      ecidLower,
      keys: Array.from(keySet),
      icon,
    });
  }

  const now = Date.now();
  const minMs = now - 4 * 60 * 60 * 1000;
  const maxMs = now + 26 * 60 * 60 * 1000;
  const programmesByChannelLower = new Map<string, CompactXmltvProg[]>();
  const progRegex = /<programme\s+([^>]*)>([\s\S]*?)<\/programme>/gi;
  let pMatch: RegExpExecArray | null;

  while ((pMatch = progRegex.exec(xml)) !== null) {
    const attrs = pMatch[1];
    const startAttr = attrs.match(/start=["']([^"']+)["']/i)?.[1];
    const stopAttr = attrs.match(/stop=["']([^"']+)["']/i)?.[1];
    const chanAttr = attrs.match(/channel=["']([^"']+)["']/i)?.[1];
    if (!startAttr || !chanAttr) continue;

    const startMs = parseXmltvDate(startAttr);
    if (Number.isNaN(startMs)) continue;
    let stopMs = stopAttr ? parseXmltvDate(stopAttr) : NaN;
    if (Number.isNaN(stopMs)) stopMs = startMs + 60 * 60 * 1000;
    if (stopMs < minMs || startMs > maxMs) continue;

    const ecid = decodeXmlEntities(chanAttr);
    const ecidLower = ecid.toLowerCase();
    if (!channelsMap.has(ecidLower)) {
      const k = ocistiKanalKljuc(ecid);
      if (k) {
        channelsMap.set(ecidLower, { ecid, ecidLower, keys: [k] });
      }
    }

    let bucket = programmesByChannelLower.get(ecidLower);
    if (!bucket) {
      bucket = [];
      programmesByChannelLower.set(ecidLower, bucket);
    }
    if (bucket.length >= 20) continue;

    const body = pMatch[2];
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = body.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i);
    const catMatch = body.match(/<category[^>]*>([\s\S]*?)<\/category>/i);
    const progIconMatch = body.match(/<icon[^>]*\bsrc=["']([^"']+)["'][^>]*>/i);
    const progIconRaw = progIconMatch?.[1] ? decodeXmlEntities(progIconMatch[1]) : undefined;
    const icon = progIconRaw && /^https?:\/\//i.test(progIconRaw) ? progIconRaw : undefined;

    bucket.push({
      startMs,
      stopMs,
      title: titleMatch ? decodeXmlEntities(titleMatch[1]) || 'Program' : 'Program',
      description: descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 260) || undefined : undefined,
      category: catMatch ? decodeXmlEntities(catMatch[1]) || undefined : undefined,
      icon,
    });
  }

  return {
    label,
    channels: Array.from(channelsMap.values()).filter((c) => c.keys.length > 0),
    programmesByChannelLower,
    parsedAt: now,
  };
}

async function fetchXmltvSourceCached(
  spec: EpgSourceSpec,
  fetchText: (url: string, timeoutMs: number) => Promise<string>,
  forceRefresh: boolean,
): Promise<{ data: ParsedXmltvSource; fromCache: boolean }> {
  const cached = smartEpgSourceCache.get(spec.url);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { data: cached.data, fromCache: true };
  }

  const xml = await fetchText(spec.url, 12_000);
  const parsed = buildCompactSourceFromXml(xml, spec.label);
  if (smartEpgSourceCache.size >= 120) {
    const oldest = smartEpgSourceCache.keys().next().value;
    if (oldest) smartEpgSourceCache.delete(oldest);
  }
  smartEpgSourceCache.set(spec.url, {
    expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
    data: parsed,
  });
  return { data: parsed, fromCache: false };
}

async function fetchEpgPwJsonCached(
  chId: string,
  fetchText: (url: string, timeoutMs: number) => Promise<string>,
  forceRefresh: boolean,
): Promise<{ data: ParsedXmltvSource; fromCache: boolean }> {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const cacheKey = `epgpw_json_${chId}_${today}`;
  const cached = smartEpgSourceCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { data: cached.data, fromCache: true };
  }

  const rawJson = await fetchText(
    `https://epg.pw/api/epg.json?lang=en&date=${today}&channel_id=${encodeURIComponent(chId)}`,
    8_000,
  );
  const parsedJson = JSON.parse(rawJson) as {
    name?: string;
    epg_list?: Array<{ start_date?: string; title?: string }>;
  };

  const label = `epg.pw (${(parsedJson.name || chId).trim()})`;
  const cid = `epgpw_${chId}`;
  const cidLower = cid.toLowerCase();
  const chName = (parsedJson.name || cid).trim();
  const keys = Array.from(new Set([ocistiKanalKljuc(chName), ocistiKanalKljuc(cid)].filter(Boolean)));
  const rawList = Array.isArray(parsedJson.epg_list) ? parsedJson.epg_list : [];

  const now = Date.now();
  const minMs = now - 4 * 60 * 60 * 1000;
  const maxMs = now + 26 * 60 * 60 * 1000;
  const progs: CompactXmltvProg[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item?.start_date) continue;
    const startMs = Date.parse(item.start_date);
    if (Number.isNaN(startMs)) continue;
    const nextStart = rawList[i + 1]?.start_date ? Date.parse(rawList[i + 1].start_date!) : NaN;
    const stopMs = !Number.isNaN(nextStart) && nextStart > startMs ? nextStart : startMs + 2 * 60 * 60 * 1000;
    if (stopMs < minMs || startMs > maxMs) continue;
    progs.push({
      startMs,
      stopMs,
      title: (item.title || 'Program').trim(),
    });
    if (progs.length >= 20) break;
  }

  const data: ParsedXmltvSource = {
    label,
    channels: keys.length > 0 ? [{ ecid: cid, ecidLower: cidLower, keys }] : [],
    programmesByChannelLower: new Map([[cidLower, progs]]),
    parsedAt: now,
  };
  smartEpgSourceCache.set(cacheKey, {
    expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
    data,
  });
  return { data, fromCache: false };
}

export async function runSmartEpg(params: {
  channels: SmartEpgChannelInput[];
  forceRefresh?: boolean;
  fetchText: (url: string, timeoutMs: number) => Promise<string>;
}): Promise<SmartEpgResult> {
  const { channels, forceRefresh = false, fetchText } = params;
  const startedAt = Date.now();

  const sviKanali = new Set<string>();
  const channelMetaByCid = new Map<string, { cid: string; name: string }>();
  const kljucUId = new Map<string, Set<string>>();
  const detectedCountries = new Set<string>();

  for (const ch of channels) {
    const cleanName = (ch.name || '').trim();
    const cleanTvgId = (ch.tvgId || '').trim();
    const cleanTvgName = (ch.tvgName || '').trim();
    const cid = cleanTvgId || cleanName;
    if (!cid) continue;

    sviKanali.add(cid);
    if (!channelMetaByCid.has(cid)) {
      channelMetaByCid.set(cid, { cid, name: cleanName || cid });
    }

    const drzava =
      izvadiDrzavu(cleanName) ||
      izvadiDrzavu(cleanTvgName) ||
      izvadiDrzavu(ch.group || '');
    if (drzava) detectedCountries.add(drzava);

    const osnovniKljucevi = new Set(
      [ocistiKanalKljuc(cleanTvgId), ocistiKanalKljuc(cleanTvgName), ocistiKanalKljuc(cleanName)].filter(
        Boolean,
      ),
    );
    const sviKljucevi = new Set<string>(osnovniKljucevi);
    if (drzava) {
      for (const ok of osnovniKljucevi) {
        if (!ok.endsWith(drzava)) {
          const combined = ok + drzava;
          sviKljucevi.add(SMART_EPG_SYNONYMS[combined] || combined);
        }
      }
    }

    for (const k of sviKljucevi) {
      let bucket = kljucUId.get(k);
      if (!bucket) {
        bucket = new Set<string>();
        kljucUId.set(k, bucket);
      }
      bucket.add(cid);
    }
  }

  if (sviKanali.size === 0) {
    return {
      programs: [],
      matchedChannels: 0,
      totalChannels: 0,
      sourcesChecked: 0,
      sourcesSucceeded: 0,
      matchedFromCache: false,
      unmatchedSample: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  const kljuceviBezBrojeva = Array.from(kljucUId.keys()).filter((k) => !/\d/.test(k));

  // Prioritize sources whose country/region tags match detected playlist countries first
  const hasBalkan = ['hr', 'ba', 'rs', 'slo', 'cg'].some((c) => detectedCountries.has(c));
  const prioritizedSources = [...SMART_EPG_SOURCES].sort((a, b) => {
    const score = (spec: EpgSourceSpec) => {
      let s = 0;
      for (const tag of spec.tags) {
        if (detectedCountries.has(tag)) s += 100;
      }
      if ((hasBalkan || detectedCountries.size === 0) && spec.tags.includes('exyu')) s += 45;
      if (spec.tags.includes('sport')) s += 20;
      const cached = smartEpgSourceCache.get(spec.url);
      if (cached && cached.expiresAt > Date.now()) s += 10;
      return s;
    };
    return score(b) - score(a);
  });

  const spojeni = new Set<string>();
  const seenProgrammes = new Set<string>();
  const collectedPrograms: SmartEpgProgramOutput[] = [];
  let sourcesChecked = 0;
  let sourcesSucceeded = 0;
  let usedCache = false;

  const processParsedSource = (sourceData: ParsedXmltvSource) => {
    const matchedMap = new Map<string, { cids: string[]; icon?: string; progs: CompactXmltvProg[] }>();
    for (const ch of sourceData.channels) {
      const progs = sourceData.programmesByChannelLower.get(ch.ecidLower);
      if (!progs || progs.length === 0) continue;

      const pog = new Set<string>();
      for (const ek of ch.keys) {
        const direct = kljucUId.get(ek);
        if (direct) {
          direct.forEach((cid) => pog.add(cid));
        }
      }
      if (pog.size === 0) {
        for (const ek of ch.keys) {
          const fuzzy = findClosestKey(ek, kljuceviBezBrojeva, 0.9);
          if (fuzzy) {
            kljucUId.get(fuzzy)?.forEach((cid) => pog.add(cid));
          }
        }
      }
      const newCids = Array.from(pog).filter((cid) => !spojeni.has(cid));
      if (newCids.length > 0) {
        matchedMap.set(ch.ecidLower, { cids: newCids, icon: ch.icon, progs });
        newCids.forEach((cid) => spojeni.add(cid));
      }
    }

    matchedMap.forEach(({ cids, icon: channelIcon, progs }) => {
      for (const cid of cids) {
        const meta = channelMetaByCid.get(cid);
        for (const pr of progs) {
          const dedupeKey = `${cid}::${pr.startMs}::${pr.title}`;
          if (seenProgrammes.has(dedupeKey)) continue;
          seenProgrammes.add(dedupeKey);
          collectedPrograms.push({
            id: `smart_${collectedPrograms.length + 1}_${pr.startMs}`,
            channelId: cid,
            channelName: meta?.name || cid,
            channelIcon: pr.icon || channelIcon,
            title: pr.title,
            description: pr.description,
            category: pr.category,
            startMs: pr.startMs,
            stopMs: pr.stopMs,
          });
        }
      }
    });
  };

  // Process cached sources immediately first so matched channels are skipped before network fetches
  const pendingNetworkSources: EpgSourceSpec[] = [];
  for (const spec of prioritizedSources) {
    const cached = !forceRefresh ? smartEpgSourceCache.get(spec.url) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      sourcesChecked += 1;
      sourcesSucceeded += 1;
      usedCache = true;
      processParsedSource(cached.data);
    } else {
      pendingNetworkSources.push(spec);
    }
  }

  // Fetch uncached sources in parallel waves of 6 within extended budget
  const WAVE_SIZE = 6;
  const TIME_BUDGET_MS = 28_000;
  for (let i = 0; i < pendingNetworkSources.length; i += WAVE_SIZE) {
    if (spojeni.size >= sviKanali.size) break;
    if (Date.now() - startedAt > TIME_BUDGET_MS && sourcesSucceeded > 0) break;

    const batch = pendingNetworkSources.slice(i, i + WAVE_SIZE);
    sourcesChecked += batch.length;
    const results = await Promise.allSettled(
      batch.map((spec) => fetchXmltvSourceCached(spec, fetchText, forceRefresh)),
    );
    for (const res of results) {
      if (res.status === 'fulfilled') {
        sourcesSucceeded += 1;
        if (res.value.fromCache) usedCache = true;
        processParsedSource(res.value.data);
      }
    }
  }

  // Optional epg.pw JSON channels when unmatched channels remain and within budget
  if (spojeni.size < sviKanali.size && Date.now() - startedAt < TIME_BUDGET_MS) {
    const jsonResults = await Promise.allSettled(
      EPGPW_JSON_CHANNELS.map((chId) => fetchEpgPwJsonCached(chId, fetchText, forceRefresh)),
    );
    for (const res of jsonResults) {
      sourcesChecked += 1;
      if (res.status === 'fulfilled') {
        sourcesSucceeded += 1;
        if (res.value.fromCache) usedCache = true;
        processParsedSource(res.value.data);
      }
    }
  }

  // Sort & cap at 18,000 programmes so client storage & rendering remain fast
  const nowMs = Date.now();
  collectedPrograms.sort((a, b) => {
    const aLive = nowMs >= a.startMs && nowMs < a.stopMs ? 0 : 1;
    const bLive = nowMs >= b.startMs && nowMs < b.stopMs ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return a.startMs - b.startMs;
  });

  const unmatchedSample = Array.from(sviKanali)
    .filter((cid) => !spojeni.has(cid))
    .slice(0, 20);

  return {
    programs: collectedPrograms.slice(0, 18000),
    matchedChannels: spojeni.size,
    totalChannels: sviKanali.size,
    sourcesChecked,
    sourcesSucceeded,
    matchedFromCache: usedCache,
    unmatchedSample,
    fetchedAt: new Date().toISOString(),
  };
}
