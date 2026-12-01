import concurrent.futures
import difflib
import gzip
import json
import os
import re
import sys
import unicodedata
import urllib.request
from datetime import datetime, timedelta, timezone
import xml.etree.ElementTree as ET

print("--- POKRECEM PAMETNI EPG ---", flush=True)

# Postavite M3U URL putem varijable okoline M3U_IZVOR, kao prvi argument skripte
# (python final3_bfd93970.py "http://...") ili koristite lokalnu datoteku lista.m3u.
M3U_IZVOR = (
    sys.argv[1].strip()
    if len(sys.argv) > 1 and sys.argv[1].strip()
    else os.environ.get("M3U_IZVOR", "").strip()
)

BAZA_SF = "https://epg.serbianforum.org/losmij/"
BAZA_ES = "https://epgshare01.online/epgshare01/"
BAZA_PW = "https://epg.pw/xmltv/"
BAZA_OE = "https://www.open-epg.com/files/"
BAZA_FE = "https://www.free-epg.de/api/epg/"

EPG_IZVORI = [
    "http://epgtvviet.ddns.net/epg.xml",
    "https://tvprofil.net/xmltv/data/epg_tvprofil.net.xml",
    "https://tvprofil.net/xmltv/data/epg_sport_live_tvprofil.net.xml",
    BAZA_SF + "epg.xml.gz",
    BAZA_ES + "epg_ripper_HR1.xml.gz",
    BAZA_OE + "croatia.xml.gz",
    BAZA_FE + "hr.xml.gz",
    BAZA_ES + "epg_ripper_BA1.xml.gz",
    BAZA_ES + "epg_ripper_RS1.xml.gz",
    BAZA_OE + "serbia.xml.gz",
    BAZA_OE + "slovenia.xml.gz",
    BAZA_OE + "montenegro.xml.gz",
    BAZA_ES + "epg_ripper_SPORTKLUB1.xml.gz",
    BAZA_PW + "epg_DE.xml.gz",
    BAZA_ES + "epg_ripper_DE1.xml.gz",
    BAZA_OE + "germany.xml.gz",
    BAZA_FE + "de.xml.gz",
    BAZA_ES + "epg_ripper_AT1.xml.gz",
    BAZA_OE + "austria.xml.gz",
    BAZA_ES + "epg_ripper_CH1.xml.gz",
    BAZA_OE + "france.xml.gz",
    BAZA_FE + "fr.xml.gz",
    BAZA_ES + "epg_ripper_IT1.xml.gz",
    BAZA_ES + "epg_ripper_UK1.xml.gz",
    BAZA_OE + "netherlands.xml.gz",
    BAZA_OE + "belgium.xml.gz",
    BAZA_OE + "czech.xml.gz",
    BAZA_OE + "slovakia.xml.gz",
    BAZA_FE + "pl.xml.gz",
    BAZA_FE + "al.xml.gz",
]

EPGPW_JSON_KANALI = ["381834"]
IZLAZNI_FAJL = "moj_epg.xml.gz"

SINONIMI = {
    "htv1": "hrt1", "hrt1hr": "hrt1", "htv2": "hrt2", "hrt2hr": "hrt2",
    "htv3": "hrt3", "hrt3hr": "hrt3", "htv4": "hrt4", "hrt4hr": "hrt4",
    "rtlhr": "rtl", "rtl2hr": "rtl2", "rtlkockicahr": "rtlkockica",
    "rtllivinghr": "rtlliving", "rtladriahr": "rtladria", "rtlcrimehr": "rtlcrime",
    "rtlpassionhr": "rtlpassion", "rtlcroworld": "rtlcroatiaworld", "rtlworld": "rtlcroatiaworld",
    "novahr": "novatv", "domahr": "domatv", "novasrs": "novas", "novabhba": "novabh",
    "n1": "n1ba", "n1bih": "n1ba", "n1cro": "n1hr", "n1srb": "n1rs",
    "prvasrpskatv": "prva", "prvatv": "prva", "prvars": "prva", "prvacg": "prvatvcg",
    "rtvvojvodina": "rtv1", "tvsarajevo": "tvsa", "tvcg1": "rtcg1", "tvcg2": "rtcg2",
    "hbo": "hbo1", "hbohr": "hbo1", "hbors": "hbo1", "hbocomedy": "hbo2",
    "hbo2hr": "hbo2", "hbo2rs": "hbo2", "hbo3hr": "hbo3", "hbo3rs": "hbo3",
    "cinemax": "cinemax1", "cinemaxhr": "cinemax1", "cinemax2hr": "cinemax2",
    "cinestar": "cinestartv1", "cinestartv": "cinestartv1", "cinestar1": "cinestartv1",
    "cinestartv2": "cinestartv2", "cinestar2": "cinestartv2",
    "cinestarpremiere": "cinestarpremiere1", "cinestarprem1": "cinestarpremiere1", "cinestartvpremiere1": "cinestarpremiere1",
    "cinestarpremiere2": "cinestarpremiere2", "cinestarprem2": "cinestarpremiere2", "cinestartvpremiere2": "cinestarpremiere2",
    "cinestarcomedy": "cinestartvcomedy", "cinestartvcomedyfamily": "cinestartvcomedy",
    "cinestaractionthriller": "cinestaraction", "cinestartvactionthriller": "cinestaraction", "cinestarat": "cinestaraction",
    "cinestarfantasy": "cinestartvfantasy", "klasiktv": "klasik",
    "fox": "star", "foxtv": "star", "foxlife": "starlife", "foxcrime": "starcrime", "foxmovies": "starmovies",
    "universal": "diva", "universalchannel": "diva", "tv1000balkan": "viasatkinobalkan", "tv1000": "viasatkinobalkan",
    "discoveryeurope": "discoverychannel", "discovery": "discoverychannel", "discoverytlc": "tlc",
    "discoveryanimal": "animalplanet", "nationalgeographicwild": "natgeowild",
    "historychannel": "history", "historychannel2": "history2", "crimeinvestigation": "ci",
    "maxsport1hr": "maxsport1", "maxsport2hr": "maxsport2",
    "sportklubhr": "sportklub1hr", "sportklub1": "sportklub1hr", "sk1hr": "sportklub1hr", "sk1": "sportklub1hr",
    "sportklubplushr": "sportklub2hr", "sportklub2": "sportklub2hr", "sk2hr": "sportklub2hr", "sk2": "sportklub2hr",
    "sportklubplusprimesrbija": "sportklub3hr", "sportklub3": "sportklub3hr", "sk3hr": "sportklub3hr", "sk3": "sportklub3hr",
    "sportklub4": "sportklub4hr", "sk4": "sportklub4hr", "sportklub5": "sportklub5hr", "sk5": "sportklub5hr",
    "sportklub6": "sportklub6hr", "sk6": "sportklub6hr", "sportklub7": "sportklub7sr", "sk7": "sportklub7sr",
    "sportklub8": "sportklub8sr", "sk8": "sportklub8sr", "sportklub9": "sportklub9sr", "sk9": "sportklub9sr",
    "sportklub10": "sportklub10sr", "sk10": "sportklub10sr", "skhd": "sportklubhd", "sportklub": "sportklubhd",
    "skfight": "fightchannel", "skesports": "sportklubesports", "skgolf": "sportklubgolf",
    "arenasport1": "arenasport1hr", "arenasport2": "arenasport2hr", "arenasport3": "arenasport3hr",
    "arenasport4": "arenasport4hr", "arenasport5": "arenasport5hr", "arenasport6": "arenasport6hr",
    "arenasport7": "arenasport7hr", "arenasport8": "arenasport8hr", "arenasport9": "arenasport9hr", "arenasport10": "arenasport10hr",
    "arenasport1ba": "arenasport1bih", "arenasport2ba": "arenasport2bih", "arenasport3ba": "arenasport3bih",
    "arenapremium1": "arenasport1premium", "arenapremium2": "arenasport2premium", "arenapremium3": "arenasport3premium",
    "arenapremium4": "arenasport4premium", "arenapremium5": "arenasport5premium", "eurosport": "eurosport1",
}

MAPA_DRZAVA = {
    "cro": "hr", "hrvatska": "hr", "bih": "ba", "bosna": "ba",
    "sr": "rs", "srb": "rs", "srbija": "rs", "me": "cg", "si": "slo",
    "ger": "de", "germany": "de", "france": "fr", "aut": "at", "sui": "ch",
    "ita": "it", "gb": "uk", "usa": "us", "netherlands": "nl",
    "belgium": "be", "czech": "cz", "slovakia": "sk", "pol": "pl", "poland": "pl",
    "alb": "al", "albania": "al"
}

DRZAVE_SET = {
    "hr", "cro", "hrvatska", "bih", "ba", "bosna", "rs", "sr", "srb", "srbija",
    "cg", "me", "slo", "si", "mk", "al", "alb", "albania", "exyu", "yu",
    "de", "ger", "germany", "fr", "france", "at", "aut", "ch", "sui",
    "it", "ita", "uk", "gb", "us", "usa", "nl", "netherlands",
    "be", "belgium", "cz", "czech", "sk", "slovakia", "pl", "pol", "poland"
}

PREFIKSI_SET = DRZAVE_SET | {
    "ex-yu", "ex yu", "sky", "sport", "sports", "film", "movies",
    "doc", "kids", "music", "news", "info", "vip", "general", "ostalo"
}

SMETNJE_RIJECI = {
    "hd", "fhd", "uhd", "4k", "8k", "hevc", "hevec", "h264", "h265",
    "x264", "x265", "sd", "lq", "hq", "raw", "vip", "backup", "bkp",
    "1080p", "720p", "50fps", "60fps", "channel", "televizija", "tv"
}


def makni_zagrade(tekst: str) -> str:
    rez = []
    dubina = 0
    for ch in tekst:
        if ch in "([":
            dubina += 1
        elif ch in ")]":
            if dubina > 0:
                dubina -= 1
            rez.append(" ")
        elif dubina == 0:
            rez.append(ch)
    return "".join(rez)


def podijeli_prefiks(t: str):
    for sep in (":", "|", "/", " - ", "-"):
        if sep in t:
            lijevo, desno = t.split(sep, 1)
            return lijevo.strip(), desno.strip()
    return "", t


def izvadi_drzavu(tekst: str) -> str:
    if not tekst:
        return ""
    t = makni_zagrade(tekst).strip()
    lijevo, _ = podijeli_prefiks(t)
    kod = lijevo.lower()
    if kod in DRZAVE_SET:
        return MAPA_DRZAVA.get(kod, kod if len(kod) == 2 else "")
    for token in re.findall(r"[a-z]+", t.lower()):
        if token in MAPA_DRZAVA:
            return MAPA_DRZAVA[token]
    return ""


def ocisti_prefikse(tekst: str) -> str:
    if not tekst:
        return ""
    t = makni_zagrade(tekst).strip()
    t = t.lstrip("0123456789.-|:) ").strip()
    for _ in range(2):
        lijevo, desno = podijeli_prefiks(t)
        if lijevo.lower() in PREFIKSI_SET and desno:
            t = desno
        else:
            break
    return " ".join(t.split())


def ocisti(tekst: str) -> str:
    if not tekst:
        return ""
    t = ocisti_prefikse(tekst)
    t = t.replace("đ", "d").replace("Đ", "d")
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii").lower().strip()
    for ext in (".hr", ".rs", ".ba", ".si", ".de", ".at", ".ch", ".fr", ".it", ".uk", ".nl", ".be", ".cz", ".sk", ".pl", ".al"):
        if t.endswith(ext):
            t = t[:-len(ext)]
    rijeci = re.findall(r"[a-z0-9]+", t)
    if rijeci and rijeci[-1] in DRZAVE_SET and len(rijeci) > 1:
        rijeci.pop()
    if rijeci and rijeci[0] == "tv" and len(rijeci) > 1:
        rijeci.pop(0)
    filtrirano = [r for r in rijeci if r not in SMETNJE_RIJECI]
    cisto = "".join(filtrirano)
    if cisto.startswith("htv") and len(cisto) > 3 and cisto[3:].isdigit():
        cisto = "hrt" + cisto[3:]
    elif cisto.startswith("sk") and len(cisto) > 2 and cisto[2:].isdigit():
        cisto = "sportklub" + cisto[2:]
    elif cisto.startswith("as") and len(cisto) > 2 and cisto[2:].isdigit():
        cisto = "arenasport" + cisto[2:]
    return SINONIMI.get(cisto, cisto)


def dohvati(url: str, ua: str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36") -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=35) as resp:
        podaci = resp.read()
    return gzip.decompress(podaci) if (url.endswith(".gz") or podaci[:2] == b"\x1f\x8b") else podaci


def pretvori_epgpw_json(ch_id: str):
    danas = datetime.now(timezone.utc).strftime("%Y%m%d")
    podaci = json.loads(
        dohvati(f"https://epg.pw/api/epg.json?lang=en&date={danas}&channel_id={ch_id}").decode("utf-8", errors="ignore")
    )
    tv = ET.Element("tv")
    naziv = podaci.get("name", f"epgpw_{ch_id}").strip()
    cid = f"epgpw_{ch_id}"
    ET.SubElement(ET.SubElement(tv, "channel", {"id": cid}), "display-name").text = naziv
    emisije = podaci.get("epg_list", [])
    for i, item in enumerate(emisije):
        if not item.get("start_date"):
            continue
        dt_s = datetime.fromisoformat(item["start_date"])
        dt_e = (
            datetime.fromisoformat(emisije[i + 1]["start_date"])
            if (i + 1 < len(emisije) and emisije[i + 1].get("start_date"))
            else (dt_s + timedelta(hours=2))
        )
        pr = ET.SubElement(
            tv,
            "programme",
            {
                "start": dt_s.strftime("%Y%m%d%H%M%S +0000"),
                "stop": dt_e.strftime("%Y%m%d%H%M%S +0000"),
                "channel": cid,
            },
        )
        ET.SubElement(pr, "title").text = item.get("title", "Program")
    return tv, naziv


print("1. Ucitavam i indeksiram M3U listu...", flush=True)
tekst = ""
if M3U_IZVOR:
    try:
        sirovi_m3u = dohvati(M3U_IZVOR, ua="VLC/3.0.20 LibVLC/3.0.20")
        tekst = sirovi_m3u.decode("utf-8", errors="ignore")
        with open("lista.m3u", "w", encoding="utf-8") as f:
            f.write(tekst)
        print(f"   Skinuto {len(tekst)} znakova iz M3U liste.", flush=True)
    except Exception as e:
        print(f"   [GRESKA M3U] Ne mogu skinuti s interneta: {e}", flush=True)

if not tekst:
    if not os.path.exists("lista.m3u"):
        raise SystemExit(
            "Nedostaje M3U lista. Pokrenite skriptu s M3U_IZVOR=... ili stavite lista.m3u u mapu."
        )
    with open("lista.m3u", "r", encoding="utf-8", errors="ignore") as f:
        tekst = f.read()
    print("   Ucitana lokalna lista.m3u!", flush=True)

svi_kanali, id_u_imena, kljuc_u_id = set(), {}, {}
linije = tekst.splitlines()

for idx, linija in enumerate(linije):
    if not linija.startswith("#EXTINF"):
        continue
    url_sljedeca = ""
    for j in range(idx + 1, min(idx + 4, len(linije))):
        cand = linije[j].strip()
        if cand and not cand.startswith("#"):
            url_sljedeca = cand.lower()
            break
    if "/movie/" in url_sljedeca or "/series/" in url_sljedeca:
        continue

    id_m = re.search(r'tvg-id="([^"]*)"', linija, re.IGNORECASE)
    name_m = re.search(r'tvg-name="([^"]*)"', linija, re.IGNORECASE)
    grp_m = re.search(r'group-title="([^"]*)"', linija, re.IGNORECASE)

    tvg_id = id_m.group(1).strip() if id_m else ""
    ime_kraj = linija.split(",")[-1].strip()
    tvg_name = name_m.group(1).strip() if name_m else ime_kraj
    grupa = grp_m.group(1).strip() if grp_m else ""

    cid = tvg_id if tvg_id else ime_kraj
    if not cid:
        continue

    svi_kanali.add(cid)
    cisto_ime = ocisti_prefikse(ime_kraj)
    id_u_imena.setdefault(cid, set()).update([v for v in (tvg_id, ime_kraj, tvg_name, cisto_ime) if v])
    drzava = izvadi_drzavu(ime_kraj) or izvadi_drzavu(tvg_name) or izvadi_drzavu(grupa)
    osnovni_kljucevi = {ocisti(tvg_id), ocisti(tvg_name), ocisti(ime_kraj)} - {""}
    svi_kljucevi = set(osnovni_kljucevi)
    if drzava:
        for ok in osnovni_kljucevi:
            if not ok.endswith(drzava):
                svi_kljucevi.add(SINONIMI.get(ok + drzava, ok + drzava))
    for k in svi_kljucevi:
        kljuc_u_id.setdefault(k, set()).add(cid)

print(f"   Pronadjeno {len(svi_kanali)} TV kanala (indeksirano {len(kljuc_u_id)} kljuceva).", flush=True)
root = ET.Element("tv", {"generator-info-name": "Pametni EPG"})
spojeni, izvjestaj, ukupno_em = set(), [], 0
seen_programmes = set()
kljucevi_bez_brojeva = [k for k in kljuc_u_id.keys() if not any(c.isdigit() for c in k)]


def obradi(izvor_root, ime_izvora: str):
    global ukupno_em
    kandidati = {}
    ikone = {}
    for ch in izvor_root.findall("channel"):
        cid = ch.get("id", "").strip()
        if cid:
            kandidati[cid] = ({ocisti(cid)} | {ocisti(d.text) for d in ch.findall("display-name") if d.text}) - {""}
            icon_el = ch.find("icon")
            if icon_el is not None and icon_el.get("src"):
                ikone[cid] = icon_el.get("src")
    for pr in izvor_root.findall("programme"):
        cid = pr.get("channel", "").strip()
        if cid and cid not in kandidati and ocisti(cid):
            kandidati[cid] = {ocisti(cid)}

    mapa, novi = {}, 0
    for ecid, eklj in kandidati.items():
        pog = set()
        for ek in eklj:
            if ek in kljuc_u_id:
                pog.update(kljuc_u_id[ek])
        if not pog:
            for ek in eklj:
                if len(ek) >= 5 and not any(c.isdigit() for c in ek):
                    for s in difflib.get_close_matches(ek, kljucevi_bez_brojeva, n=1, cutoff=0.90):
                        pog.update(kljuc_u_id[s])
        novi_id = [m for m in pog if m not in spojeni]
        if novi_id:
            mapa[ecid] = novi_id
            for m in novi_id:
                spojeni.add(m)
                novi += 1
                izvjestaj.append(f"{m} <-- {ecid} ({ime_izvora})")
                ch_el = ET.SubElement(root, "channel", {"id": m})
                for iv in sorted(id_u_imena.get(m, {m})):
                    ET.SubElement(ch_el, "display-name").text = iv
                if ecid in ikone:
                    ET.SubElement(ch_el, "icon", {"src": ikone[ecid]})

    for pr in izvor_root.findall("programme"):
        ecid = pr.get("channel", "").strip()
        if ecid in mapa:
            title_el = pr.find("title")
            title_txt = (title_el.text or "").strip() if title_el is not None else ""
            start_attr = pr.get("start", "")
            for m in mapa[ecid]:
                dedupe_key = (m, start_attr, title_txt)
                if dedupe_key in seen_programmes:
                    continue
                seen_programmes.add(dedupe_key)
                novi_pr = ET.SubElement(
                    root,
                    "programme",
                    {
                        "start": start_attr,
                        "stop": pr.get("stop", ""),
                        "channel": m,
                    },
                )
                for dijete in pr:
                    novi_pr.append(dijete)
                ukupno_em += 1
    print(f"   [{ime_izvora}] Spojeno novih kanala: {novi} (ukupno emisija: {ukupno_em})", flush=True)


def dohvati_xml_izvor(url: str):
    ime = url.split("/")[-1]
    xml_podaci = dohvati(url)
    return ime, ET.fromstring(xml_podaci)


print("2. Dohvacam i obradjujem EPG izvore (paralelno)...", flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
    future_to_url = {executor.submit(dohvati_xml_izvor, url): url for url in EPG_IZVORI}
    for future in concurrent.futures.as_completed(future_to_url):
        url = future_to_url[future]
        ime = url.split("/")[-1]
        try:
            _, izvor_root = future.result()
            obradi(izvor_root, ime)
        except Exception as e:
            print(f"   [GRESKA] {ime}: {e}", flush=True)

for ch_id in EPGPW_JSON_KANALI:
    try:
        izvor_root, naziv = pretvori_epgpw_json(ch_id)
        obradi(izvor_root, f"epg.pw JSON ({naziv})")
    except Exception as e:
        print(f"   [GRESKA] epg.pw JSON {ch_id}: {e}", flush=True)

print(f"3. Spremam {IZLAZNI_FAJL} (spojeno {len(spojeni)}/{len(svi_kanali)} kanala)...", flush=True)
xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
with gzip.open(IZLAZNI_FAJL, "wb") as f:
    f.write(xml_bytes)

novi_red = "\n"
with open("izvjestaj.txt", "w", encoding="utf-8") as f:
    f.write(novi_red.join(sorted(izvjestaj)))

nespojeni = sorted(svi_kanali - spojeni)
with open("nespojeni.txt", "w", encoding="utf-8") as f:
    f.write(novi_red.join(nespojeni))

print(f"Gotovo! Kreirani su izvjestaj.txt i nespojeni.txt ({len(nespojeni)} kanala bez EPG-a).", flush=True)
