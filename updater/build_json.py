#!/usr/bin/env python3
"""Assemble le JSON final des forfaits Hajj Nusuk depuis les caches NDJSON.

Entrées  : updater/cache/{packages,details,flights,lists}.ndjson
Référentiel quartiers : updater/quartiers_makkah.json
Sortie   : nusuk_packages_full.json (par défaut, à la racine du projet)

Usage :
    python3 updater/build_json.py
    python3 updater/build_json.py --out nusuk_packages_full.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, OrderedDict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
DEFAULT_OUT = ROOT.parent / "nusuk_packages_full.json"
QUARTIERS_FILE = ROOT / "quartiers_makkah.json"

QUARTIERS_VALIDES = ("Ajyad", "Ibrahim Al Khalil", "Haram", "Azizia")
ZONE_RE = re.compile(r"\b([ABCM])\b", re.I)


# --------------------------------------------------------------------------- #
# Utilitaires
# --------------------------------------------------------------------------- #
def norm_name(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "")).strip().casefold()


def clean_str(s):
    if not isinstance(s, str):
        return s
    return re.sub(r"\s+", " ", s.replace("\u00a0", " ")).strip()


def to_int(v):
    if v is None or isinstance(v, bool):
        return None
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def to_float(v):
    if v is None or isinstance(v, bool):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def load_ndjson(name: str, cache_dir: Path) -> list:
    path = cache_dir / f"{name}.ndjson"
    if not path.is_file():
        return []
    rows = []
    for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"{path}:{lineno} : JSON invalide ({exc})")
    return rows


def by_uuid(items: list) -> "OrderedDict[str, dict]":
    out: OrderedDict[str, dict] = OrderedDict()
    for it in items:
        if not isinstance(it, dict) or not it.get("uuid"):
            continue
        if it["uuid"] in out:
            del out[it["uuid"]]
        out[it["uuid"]] = it
    return out


def zone_letter(label: str | None) -> str | None:
    if not label:
        return None
    m = ZONE_RE.search(str(label))
    return m.group(1).upper() if m else None


def zone_label(letter: str | None) -> str | None:
    return f"Zone {letter}" if letter else None


# --------------------------------------------------------------------------- #
# Quartier Makkah : référentiel + heuristique de secours
# --------------------------------------------------------------------------- #
def load_quartiers(path: Path) -> dict:
    if not path.is_file():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    hotels = raw.get("hotels", raw)
    out = {}
    for k, v in hotels.items():
        if not isinstance(v, dict):
            continue
        q = v.get("quartier")
        if q not in QUARTIERS_VALIDES:
            continue
        out[norm_name(v.get("nom") or k)] = {"quartier": q, "nom": v.get("nom") or k, "base": v.get("base")}
    return out


def guess_district(text: str | None) -> str | None:
    """Heuristique de secours pour un hôtel Makkah absent du référentiel.

    Les motifs ciblent des mentions explicites de quartier, pas de simples
    distances (« kilometers » ne doit pas déclencher « meters »).
    """
    t = (text or "").lower()
    if re.search(r"\bajyad\b|\bajyaad\b|\bajiad\b|أجياد|اجياد", t):
        return "Ajyad"
    if re.search(r"ibrahim\s*(?:al[\s-]*)?khalil|إبراهيم الخليل|ابراهيم الخليل", t):
        return "Ibrahim Al Khalil"
    if re.search(r"azizi(?:yah|ya|ah|yyah|a)\b|al[\s-]*aziziy|north aziziyah|العزيزية|عزيزية", t):
        return "Azizia"
    if re.search(r"(?:al[\s-]*)?haram\s+(?:district|area)|district\s+(?:of\s+)?(?:al[\s-]*)?haram|حي\s*(?:ال)?حرم", t):
        return "Haram"
    if re.search(r"\bal[\s-]*misfalah\b|\bmisfalah\b|\bal masfala district\b", t):
        return "Haram"
    if re.search(r"clock towers|king fahd gate|jabal al[\s-]*kaaba", t):
        return "Ajyad"
    if re.search(r"jabal[\s-]*omar", t):
        return "Haram"
    if re.search(
        r"\b(?:steps?|meters?|metres?|minutes?|walk(?:ing)? distance|adjacent|overlook(?:s|ing)?|facing|direct access|first line|few (?:steps|minutes))\b"
        r"[^.]{0,80}(?:al[\s-]*masjid al[\s-]*haram|al[\s-]*haram|holy mosque|grand mosque|kaaba|masjid al-haram)",
        t,
    ):
        return "Haram"
    if re.search(
        r"(?:al[\s-]*masjid al[\s-]*haram|holy mosque|grand mosque|kaaba|masjid al-haram)"
        r"[^.]{0,80}\b(?:steps?|meters?|metres?|direct access|overlooking|facing|adjacent)\b",
        t,
    ):
        return "Haram"
    m = re.search(r"\b(\d{2,4})\s*(?:m|meters?|metres?|متر)\b[^.]{0,80}(?:haram|mosque|kaaba)", t)
    if m and int(m.group(1)) <= 500:
        return "Haram"
    return None


def district_in_list_desc(list_desc: str | None, hotel_name: str | None) -> str | None:
    """Cherche une mention explicite des 4 quartiers à proximité du nom de l'hôtel."""
    if not list_desc or not hotel_name:
        return None
    desc = re.sub(r"\s+", " ", list_desc)
    name = re.sub(r"\s+", " ", hotel_name).strip()
    if not name:
        return None
    # 1) occurrence complète du nom, 2) sinon les mots significatifs du nom
    spans = [(m.start(), m.end()) for m in re.finditer(re.escape(name), desc, re.I)]
    if not spans:
        tokens = [w for w in re.findall(r"[A-Za-z]{4,}", name)
                  if w.lower() not in {"hotel", "hotels", "makkah", "mecca", "company", "towers", "services"}]
        for m in re.finditer(re.escape(tokens[0]), desc, re.I) if tokens else []:
            spans.append((m.start(), m.end()))
    for start, end in spans[:6]:
        window = desc[max(0, start - 220): min(len(desc), end + 260)].lower()
        if re.search(r"\bajyad\b|أجياد", window):
            return "Ajyad"
        if re.search(r"ibrahim\s*(?:al[\s-]*)?khalil|إبراهيم الخليل", window):
            return "Ibrahim Al Khalil"
        if re.search(r"azizi(?:yah|ya|ah)|al[\s-]*aziziy|العزيزية", window):
            return "Azizia"
        if re.search(r"haram\s+district|district\s+(?:of\s+)?(?:al[\s-]*)?haram|حي\s*(?:ال)?حرم|next to al[\s-]*masjid al[\s-]*haram|beside al[\s-]*masjid al[\s-]*haram", window):
            return "Haram"
    return None


def resolve_quartier(hotel: dict, mapping: dict, list_desc: str | None) -> tuple[str | None, str | None]:
    """Retourne (quartier, source)."""
    name = hotel.get("nom")
    entry = mapping.get(norm_name(name))
    if entry:
        return entry["quartier"], "table_correspondance"
    # valeur déjà calculée côté page (heuristique nusuk_core.js)
    q = hotel.get("quartier")
    if q in QUARTIERS_VALIDES:
        return q, "description"
    # heuristique élargie sur la description de l'hôtel
    blob = " ".join([name or "", hotel.get("description") or "", hotel.get("zone_ou_secteur") or ""])
    q = guess_district(blob)
    if q:
        return q, "description"
    # mention explicite dans la description du forfait, près du nom de l'hôtel
    q = district_in_list_desc(list_desc, name)
    if q:
        return q, "description_forfait"
    return None, None


# --------------------------------------------------------------------------- #
# Normalisation hôtels / vols
# --------------------------------------------------------------------------- #
def normalize_hotel(h: dict, mapping: dict, list_desc: str | None) -> dict:
    ville = h.get("ville")
    quartier = source = None
    if ville == "makkah":
        quartier, source = resolve_quartier(h, mapping, list_desc)
    return {
        "ville": ville,
        "nom": clean_str(h.get("nom")),
        "quartier": quartier,
        "quartier_source": source,
        "zone_ou_secteur": clean_str(h.get("zone_ou_secteur")) or None,
        "etoiles": to_int(h.get("etoiles")),
        "classement": clean_str(h.get("classement")) or None,
        "nuits": to_int(h.get("nuits")),
        "arrivee": h.get("arrivee"),
        "depart": h.get("depart"),
        "hotel_uuid": h.get("hotel_uuid"),
        "types_chambres": list(h.get("types_chambres") or []),
    }


def normalize_escales(raw) -> list:
    out = []
    for e in raw or []:
        if not isinstance(e, dict):
            continue
        out.append({"ville": clean_str(e.get("ville")) or None, "duree": clean_str(e.get("duree")) or None})
    return out


def normalize_vol(v: dict) -> dict:
    prix = v.get("prix")
    if not isinstance(prix, dict):
        prix = {"total": prix}
    aller_detail = normalize_escales(v.get("escales_detail_aller") or v.get("attentes_aller"))
    retour_detail = normalize_escales(v.get("escales_detail_retour") or v.get("attentes_retour"))
    compagnie = clean_str(v.get("compagnie")) or None
    compagnies = [clean_str(c) for c in (v.get("compagnies") or []) if c]
    if not compagnies and compagnie:
        compagnies = [compagnie]
    escales_aller = to_int(v.get("escales_aller"))
    escales_retour = to_int(v.get("escales_retour"))
    return {
        "compagnie_aerienne": compagnie or (compagnies[0] if compagnies else None),
        "compagnies": compagnies,
        # Aller : départ -> arrivée
        "ville_depart_aller": clean_str(v.get("ville_depart_aller")) or None,
        "date_depart_aller": v.get("date_depart_aller"),
        "heure_depart_aller": v.get("heure_depart_aller"),
        "ville_arrivee_aller": clean_str(v.get("ville_arrivee_aller")) or None,
        "date_arrivee_aller": v.get("date_arrivee_aller"),
        "heure_arrivee_aller": v.get("heure_arrivee_aller"),
        "aeroport_arrivee_aller": clean_str(v.get("aeroport_arrivee_aller")) or None,
        "numero_vol_aller": clean_str(v.get("numero_vol_aller")) or None,
        "escales_aller": escales_aller if escales_aller is not None else len(aller_detail),
        "escales_detail_aller": aller_detail,
        # Retour : départ -> arrivée
        "ville_depart_retour": clean_str(v.get("ville_depart_retour")) or None,
        "date_depart_retour": v.get("date_depart_retour"),
        "heure_depart_retour": v.get("heure_depart_retour"),
        "aeroport_depart_retour": clean_str(v.get("aeroport_depart_retour")) or None,
        "ville_arrivee_retour": clean_str(v.get("ville_arrivee_retour")) or None,
        "date_arrivee_retour": v.get("date_arrivee_retour"),
        "heure_arrivee_retour": v.get("heure_arrivee_retour"),
        "numero_vol_retour": clean_str(v.get("numero_vol_retour")) or None,
        "escales_retour": escales_retour if escales_retour is not None else len(retour_detail),
        "escales_detail_retour": retour_detail,
        # Prix
        "prix": to_float(prix.get("total")),
        "prix_ht": to_float(prix.get("ht")),
        "tva": to_float(prix.get("tva")),
        "devise": prix.get("devise") or "SAR",
        "contract_id": v.get("contract_id"),
    }


# --------------------------------------------------------------------------- #
# Assemblage
# --------------------------------------------------------------------------- #
def build(cache_dir: Path, quartiers_file: Path, out_path: Path, allow_missing: bool = False) -> dict:
    packages_rows = load_ndjson("packages", cache_dir)
    details_map = by_uuid(load_ndjson("details", cache_dir))
    flights_map = by_uuid(load_ndjson("flights", cache_dir))
    lists_map = by_uuid(load_ndjson("lists", cache_dir))
    mapping = load_quartiers(quartiers_file)

    if not packages_rows:
        raise SystemExit(f"Aucun package dans {cache_dir / 'packages.ndjson'} (lancer d'abord update.py).")

    packages_out = []
    errors = []
    q_counter = Counter()
    q_unique = {}
    stats = Counter()

    for p in packages_rows:
        uuid = p.get("uuid")
        if not uuid:
            continue
        detail = details_map.get(uuid)
        flight = flights_map.get(uuid)
        if detail is None:
            errors.append(f"détail manquant : {uuid} ({p.get('nameEn')})")
            if not allow_missing:
                continue
        if flight is None:
            errors.append(f"vols manquants : {uuid} ({p.get('nameEn')})")
            if not allow_missing:
                continue

        detail = detail or {}
        flight = flight or {"disponible": False, "vols": []}
        list_desc = (lists_map.get(uuid) or {}).get("description")

        raw_hotels = detail.get("hotels") or []
        hotels = [normalize_hotel(h, mapping, list_desc) for h in raw_hotels]
        hotels_makkah = [h for h in hotels if h["ville"] == "makkah"]
        hotels_medina = [h for h in hotels if h["ville"] == "medina"]

        for h in hotels_makkah:
            q_counter[h["quartier"] or "non_déterminé"] += 1
            q_unique[norm_name(h["nom"])] = h["quartier"]

        infos = detail.get("infos") or {}
        rep = infos.get("repartition_nuits") or {}

        # Zone de proximité : libellé forfait, sinon zones des hôtels
        pkg_zone_raw = p.get("zoneNameEn") or p.get("housingZoneNameEn") or infos.get("zone")
        pkg_letter = zone_letter(pkg_zone_raw) if pkg_zone_raw and "|" not in str(pkg_zone_raw) else None
        hotel_zones = []
        for label in [infos.get("zone")] + [h["zone_ou_secteur"] for h in hotels]:
            if not label:
                continue
            for part in str(label).split("|"):
                letter = zone_letter(part)
                if letter and letter not in hotel_zones:
                    hotel_zones.append(letter)
        if pkg_letter is None and hotel_zones:
            pkg_letter = hotel_zones[0]

        # Vols
        vols = [normalize_vol(v) for v in (flight.get("vols") or [])]
        vols_dispo = bool(flight.get("disponible")) or bool(vols)

        # Prix
        prix_total = to_float(p.get("totalPrice"))
        prix_ht = to_float(p.get("price"))
        tva = to_float(p.get("vat"))

        # Dates / durée
        date_debut = infos.get("date_debut") or (str(p.get("startDate"))[:10] if p.get("startDate") else None)
        date_fin = infos.get("date_fin") or (str(p.get("endDate"))[:10] if p.get("endDate") else None)
        nuits = to_int(infos.get("nuits"))
        if nuits is None:
            nuits = sum(h["nuits"] or 0 for h in hotels) or None

        nom = clean_str(p.get("nameEn") or detail.get("nom"))
        provider = clean_str(detail.get("provider") or p.get("serviceProviderNameEn"))

        pkg_obj = {
            "uuid": uuid,
            "nom": nom,
            "nom_ar": clean_str(p.get("nameAr")) or None,
            "provider": provider,
            "categorie": clean_str(p.get("packageCategoryName")) or None,
            "type_forfait": infos.get("type_forfait"),
            "duree_jours": to_int(p.get("packageDurationDays")),
            "nuits": nuits,
            "date_debut": date_debut,
            "date_fin": date_fin,
            "prix": prix_total,
            "prix_ht": prix_ht,
            "tva": tva,
            "devise": "SAR",
            "mention_prix": clean_str(detail.get("mention_prix")) or None,
            "zone_proximite": pkg_letter,
            "zone_proximite_libelle": zone_label(pkg_letter),
            "zones_proximite": hotel_zones,
            "repartition_nuits": {
                "makkah": to_int(rep.get("makkah")),
                "medina": to_int(rep.get("medina")),
            } if rep else None,
            "hotel_makkah": hotels_makkah[0] if hotels_makkah else None,
            "hotel_medina": hotels_medina[0] if hotels_medina else None,
            "hotels_makkah": hotels_makkah,
            "hotels_medina": hotels_medina,
            "hotels": hotels,
            "vols_disponibles": vols_dispo,
            "nombre_vols": len(vols),
            "vols": vols,
        }
        packages_out.append(pkg_obj)

        stats["packages"] += 1
        stats["avec_vols"] += 1 if vols_dispo else 0
        stats["sans_vols"] += 0 if vols_dispo else 1
        stats["options_vols"] += len(vols)
        stats["hotels_makkah"] += len(hotels_makkah)
        stats["hotels_medina"] += len(hotels_medina)
        stats["sans_hotel_makkah"] += 0 if hotels_makkah else 1
        stats["shifting"] += 1 if len(hotels_makkah) > 1 else 0
        stats["sans_quartier"] += sum(1 for h in hotels_makkah if not h["quartier"])

    if errors and not allow_missing:
        raise SystemExit("Assemblage impossible, données manquantes :\n  - " + "\n  - ".join(errors[:30])
                         + (f"\n  ... ({len(errors)} au total)" if len(errors) > 30 else ""))

    # Champs requis des vols
    missing_vol_fields = Counter()
    for pkg in packages_out:
        for v in pkg["vols"]:
            for k in ("compagnie_aerienne", "ville_depart_aller", "date_depart_aller", "heure_depart_aller",
                      "ville_arrivee_aller", "ville_depart_retour", "date_depart_retour", "heure_depart_retour", "prix"):
                if v.get(k) in (None, ""):
                    missing_vol_fields[k] += 1
    if missing_vol_fields:
        print("ATTENTION champs vols manquants :", dict(missing_vol_fields), file=sys.stderr)

    meta = {
        "source": "https://hajj.nusuk.sa/packages",
        "genere_le": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "devise": "SAR",
        "nombre_packages": stats["packages"],
        "nombre_packages_avec_vols": stats["avec_vols"],
        "nombre_packages_sans_vols": stats["sans_vols"],
        "nombre_options_vols": stats["options_vols"],
        "nombre_hotels_makkah": stats["hotels_makkah"],
        "nombre_hotels_medina": stats["hotels_medina"],
        "nombre_packages_shifting": stats["shifting"],
        "nombre_packages_sans_hotel_makkah": stats["sans_hotel_makkah"],
        "quartiers_makkah": list(QUARTIERS_VALIDES),
        "repartition_hotels_makkah_par_quartier": dict(q_counter),
        "quartiers_makkah_non_determines": stats["sans_quartier"],
        "methodologie": {
            "quartier_makkah": (
                "Le site Nusuk n'expose pas de champ quartier structuré. Le quartier (Ajyad, Ibrahim Al Khalil, "
                "Haram, Azizia) est déduit du nom et des descriptions (hôtel et forfait) via le référentiel "
                "updater/quartiers_makkah.json ; le champ quartier_source indique l'origine de la valeur."
            ),
            "zone_proximite": (
                "Lettre de zone de proximité (A/B/C/M) du forfait ; zones_proximite liste les zones des hôtels "
                "lorsque le forfait est en hébergement itinérant (shifting)."
            ),
            "vols": (
                "Vols lus sur l'étape 4 du parcours de réservation (nécessite une réservation brouillon active). "
                "Prix TTC en SAR pour 1 passager. Les forfaits sans vols disponibles ont vols = []."
            ),
            "prix": "Prix TTC du forfait en SAR (prix), prix hors taxes (prix_ht) et TVA (tva).",
            "dates": "Dates ISO AAAA-MM-JJ ; les dates de chaque hôtel sont dans hotels[] (arrivee/depart/nuits).",
        },
        "notes": [
            "6 forfaits 'Saudia Madina' n'ont aucun hôtel à La Mecque (séjour à Médine uniquement) : hotel_makkah = null.",
            "Les forfaits 'shifting' comportent 2 hôtels à La Mecque : hotel_makkah donne le premier séjour et hotels_makkah la liste complète avec les dates de chaque séjour.",
            "Les hôtels de Médine n'ont pas de quartier (quartier = null).",
            "Les valeurs de quartier pour les hôtels dont le site ne précise pas le secteur sont des estimations documentées dans updater/quartiers_makkah.json (champ base).",
        ],
        "avertissements": [f"{k} manquant dans {n} vol(s)" for k, n in missing_vol_fields.items()],
    }

    result = {"meta": meta, "packages": packages_out}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(out_path)

    return {"meta": meta, "stats": dict(stats), "q_counter": dict(q_counter), "errors": errors, "out": str(out_path)}


def main() -> int:
    ap = argparse.ArgumentParser(description="Assemble nusuk_packages_full.json depuis updater/cache/.")
    ap.add_argument("--cache", default=str(CACHE), help="dossier des caches NDJSON (défaut : updater/cache)")
    ap.add_argument("--quartiers", default=str(QUARTIERS_FILE), help="référentiel quartiers Makkah")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="fichier JSON de sortie")
    ap.add_argument("--allow-missing", action="store_true", help="continuer malgré des détails/vols manquants")
    ap.add_argument("--summary-only", action="store_true", help="afficher seulement le résumé")
    args = ap.parse_args()

    res = build(Path(args.cache), Path(args.quartiers), Path(args.out), allow_missing=args.allow_missing)
    s = res["stats"]
    print(f"OK -> {res['out']}")
    print(f"  packages            : {s['packages']}")
    print(f"  avec vols           : {s['avec_vols']}  (options vols : {s['options_vols']})")
    print(f"  sans vols           : {s['sans_vols']}")
    print(f"  hôtels Makkah       : {s['hotels_makkah']}  (shifting : {s['shifting']}, sans hôtel Makkah : {s['sans_hotel_makkah']})")
    print(f"  hôtels Médine       : {s['hotels_medina']}")
    print(f"  quartiers Makkah    : {res['q_counter']}  (non déterminés : {s['sans_quartier']})")
    if res["errors"]:
        print(f"  erreurs ignorées    : {len(res['errors'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
