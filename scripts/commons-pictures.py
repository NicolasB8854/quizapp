#!/usr/bin/env python3
"""Bilderrätsel-Fotos von Wikimedia Commons (nur Public Domain / CC0).

Pro Motiv (Slug aus scripts/picture-questions.json): Commons-Suche, Filter auf
gemeinfreie Lizenzen und Mindestgröße, die besten Kandidaten laden, per
kiro-cli bewerten (wie generate-images.py --review). Ergebnis in
.audit-work/brand/candidates/pic-<slug>-commons-<n>.jpg + .review.txt + .license.json.
Danach übernimmt scripts/merge-picture-questions.py wie gewohnt das beste Bild.

Aufruf: python3 scripts/commons-pictures.py [slug ...]   (ohne Slugs: alle ohne Bild)
        --no-review  nur Kandidaten + Lizenz laden; die Sichtprüfung schreibt danach
                     pro Kandidat eine .review.txt im selben Format (Welle 3: manuell).
        --per=N      Kandidaten pro Motiv (Standard 4)
"""
import html
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / ".audit-work/brand/candidates"
UA = {"User-Agent": "quizo-private-quiz/1.0 (picture search; non-commercial)"}
PER_MOTIF = 4
FREE = re.compile(r"^(public domain|pd\b|cc0|cc-zero|no restrictions)", re.I)
SKIP = re.compile(r"\b(map|karte|diagram|drawing|illustration|logo|stamp|briefmarke|coat of arms|plate \d|engraving|museum label)\b", re.I)

# Suchbegriffe (englisch/wissenschaftlich; Welle 3: Allgemeinnamen, wo der lateinische Name kaum Fotos traf) liefert auf Commons die besten Treffer)
QUERY = {
    "sitar": "sitar instrument", "steeldrum": "steel pan", "drehleier": "hurdy-gurdy instrument",
    "nautilus": "Nautilus pompilius", "kasuar": "cassowary", "schuhschnabel": "Balaeniceps rex",
    "rechenschieber": "slide rule", "astrolabium": "astrolabe", "okapi": "okapi",
    "axolotl": "Ambystoma mexicanum", "theremin": "theremin player", "sextant": "sextant navigation",
    "didgeridoo": "didgeridoo", "romanesco": "romanesco broccoli", "geige": "violin",
    "tapir": "tapir", "okra": "okra pods", "kohlrabi": "kohlrabi", "pastinake": "parsnip",
    "dudelsack": "bagpiper", "abakus": "abacus", "igelfisch": "Diodon porcupinefish",
    "venusfliegenfalle": "venus flytrap", "nasenaffe": "proboscis monkey", "mandrill": "mandrill",
    "sternfrucht": "carambola star fruit", "metronom": "metronome", "stimmgabel": "tuning fork",
    "rotes-panda": "Ailurus fulgens", "pfeilgiftfrosch": "Dendrobates", "baobab": "baobab",
    "tukan": "Ramphastos toco", "ameisenbaer": "giant anteater", "seeotter": "Enhydra lutris",
    "durian": "durian fruit", "kakaofrucht": "cocoa pod", "bandoneon": "bandoneon", "hackbrett": "hammered dulcimer",
    # Welle 3: leichte Motive (Stufe 1–2)
    "ananas": "pineapple fruit", "flamingo": "Phoenicopterus flamingo", "koala": "koala",
    "pinguin": "penguin", "igel": "Erinaceus europaeus", "leuchtturm": "lighthouse",
    "wassermelone": "watermelon fruit", "eichhoernchen": "Sciurus vulgaris", "zebra": "zebra",
    "schildkroete": "tortoise", "kaktus": "cactus", "marienkaefer": "ladybird",
    "stethoskop": "stethoscope", "kompass": "magnetic compass", "schreibmaschine": "typewriter",
}


def fetch(url: str) -> bytes:
    """GET mit Drossel und Wiederholung bei 429 (Wikimedia-API-Etikette)."""
    for attempt in range(6):
        time.sleep(1.5)
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 5:
                raise
            time.sleep(int(e.headers.get("Retry-After") or 0) or 10 * 2 ** attempt)
    raise RuntimeError("unreachable")


def api(params):
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({"format": "json", **params})
    return json.loads(fetch(url))


def strip(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def candidates(term: str):
    data = api({
        "action": "query", "generator": "search", "gsrsearch": f"filetype:bitmap {term}", "gsrnamespace": "6",
        "gsrlimit": "50", "prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": "1200",
        "iiextmetadatafilter": "LicenseShortName|Artist|ObjectName",
    })
    pages = sorted((data.get("query", {}).get("pages") or {}).values(), key=lambda p: p.get("index", 999))
    for p in pages:
        ii = p["imageinfo"][0]
        meta = ii.get("extmetadata", {})
        lic = meta.get("LicenseShortName", {}).get("value", "")
        if not FREE.match(lic) or ii["width"] < 900 or ii["height"] < 600 or SKIP.search(p["title"]):
            continue
        if ii["width"] / ii["height"] > 2.2 or ii["height"] / ii["width"] > 1.6:
            continue
        # Die Commons-Suche ist unscharf: Suchwort muss im Dateinamen vorkommen.
        words = [w.lower() for w in re.split(r"[\s-]+", term) if len(w) > 3]
        if words and not any(w[:6] in p["title"].lower() for w in words):
            continue
        yield {
            "title": p["title"], "license": lic, "artist": strip(meta.get("Artist", {}).get("value", "")),
            "url": ii.get("thumburl") or ii["url"], "page": ii["descriptionurl"],
        }


def review(img: Path, q: dict) -> str:
    opts = q["options"]
    prompt = (
        f"Lies das Bild {img} mit deinem Datei-Lesetool (Bildmodus). Es ist ein echtes Foto für eine Quizfrage 'Was ist das?' "
        f"mit den Antworten {opts}. Richtig ist '{opts[q['correct']]}'. Prüfe streng: Zeigt das Foto eindeutig und gut erkennbar "
        f"'{opts[q['correct']]}' als Hauptmotiv (nicht verwechselbar mit den anderen Optionen)? Gibt es Text, Beschriftungen, "
        "Wasserzeichen, Rahmen, Collagen, Personen im Vordergrund oder schlechte Qualität? "
        "Antworte NUR mit: SCORE: <1-10> | PASST: <ja/nein> | FEHLER: <...> | STIMMUNG: <1 Satz> | TIPP: <1 Satz>"
    )
    out = subprocess.run(["kiro-cli", "chat", "--no-interactive", "--model", "claude-opus-5.5", "--trust-tools=fs_read", prompt],
                         capture_output=True, text=True, timeout=600).stdout
    lines = [ln for ln in out.splitlines() if "SCORE" in ln]
    text = re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", lines[-1].strip() if lines else out.strip()[-600:])
    img.with_suffix(".review.txt").write_text(text, encoding="utf-8")
    return text


def main():
    qs = {q["slug"]: q for q in json.loads((ROOT / "scripts/picture-questions.json").read_text(encoding="utf-8"))}
    have = {p.stem for p in (ROOT / "public/img/pictures").glob("*.jpg")}
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    slugs = args or [s for s in qs if s not in have]
    per = next((int(a.split("=", 1)[1]) for a in sys.argv if a.startswith("--per=")), PER_MOTIF)
    OUT.mkdir(parents=True, exist_ok=True)
    for slug in slugs:
        term = QUERY.get(slug)
        if not term:
            print(f"{slug}: kein Suchbegriff", flush=True)
            continue
        done = sorted(OUT.glob(f"pic-{slug}-commons-*.review.txt")) or sorted(OUT.glob(f"pic-{slug}-commons-*.license.json"))
        if done and "--again" not in sys.argv:
            print(f"{slug}: schon geprüft ({len(done)})", flush=True)
            continue
        try:
            found = list(candidates(term))
        except Exception as e:  # noqa: BLE001 - Netzfehler: Motiv überspringen, Rest weiter
            print(f"{slug}: Suche fehlgeschlagen ({e})", flush=True)
            continue
        n = 0
        for c in found:
            raw = OUT / f"pic-{slug}-commons-{n}.src"
            try:
                raw.write_bytes(fetch(c["url"]))
            except Exception as e:  # noqa: BLE001
                print(f"{slug}: Download fehlgeschlagen ({e})", flush=True)
                continue
            img = raw.with_suffix(".jpg")
            subprocess.run(["sips", "-Z", "1200", "-s", "format", "jpeg", str(raw), "--out", str(img)], check=True, capture_output=True)
            raw.unlink()
            img.with_suffix(".license.json").write_text(json.dumps(c, ensure_ascii=False, indent=1), encoding="utf-8")
            verdict = "" if "--no-review" in sys.argv else review(img, qs[slug])[:90]
            print(f"{img.name}  {c['license']}  {verdict}", flush=True)
            n += 1
            if n >= per:
                break
        if n == 0:
            print(f"{slug}: keine freien Fotos gefunden", flush=True)


if __name__ == "__main__":
    main()
