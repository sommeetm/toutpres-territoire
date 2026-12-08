#!/usr/bin/env python3
"""Pré-extraction des brigades de gendarmerie officielles (Annuaire Service Public) pour le département 80."""

import json
import os
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "gendarmerie-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/0.3 (+https://github.com/sommeetm)"
BASE_URL = (
    "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
    "api-lannuaire-administration/records"
)


def fetch_json(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_json_field(val):
    if val is None:
        return None
    if isinstance(val, (list, dict)):
        return val
    if isinstance(val, str):
        s = val.strip()
        if s.startswith("[") or s.startswith("{"):
            try:
                return json.loads(s)
            except Exception:
                return None
    return None


def extract_phone(raw_tel) -> str:
    parsed = parse_json_field(raw_tel)
    if isinstance(parsed, list) and parsed:
        return str(parsed[0].get("valeur") or "").strip()
    if isinstance(parsed, dict):
        return str(parsed.get("valeur") or "").strip()
    return str(raw_tel or "").strip()


def extract_url(raw_url) -> str:
    parsed = parse_json_field(raw_url)
    if isinstance(parsed, list) and parsed:
        return str(parsed[0].get("valeur") or "").strip()
    if isinstance(parsed, dict):
        return str(parsed.get("valeur") or "").strip()
    return str(raw_url or "").strip()


def extract_address_and_coords(raw_adr):
    parsed = parse_json_field(raw_adr)
    adr_obj = None
    if isinstance(parsed, list) and parsed:
        adr_obj = parsed[0]
    elif isinstance(parsed, dict):
        adr_obj = parsed

    if not isinstance(adr_obj, dict):
        return "", "", "", None, None

    lignes = [
        str(adr_obj.get("numero_voie") or "").strip(),
        str(adr_obj.get("complement1") or "").strip(),
        str(adr_obj.get("complement2") or "").strip(),
    ]
    voie = ", ".join([x for x in lignes if x])
    cp = str(adr_obj.get("code_postal") or "").strip()
    commune = str(adr_obj.get("nom_commune") or "").strip()

    lat = None
    lon = None
    try:
        if adr_obj.get("latitude") not in (None, ""):
            lat = float(adr_obj["latitude"])
        if adr_obj.get("longitude") not in (None, ""):
            lon = float(adr_obj["longitude"])
    except (ValueError, TypeError):
        lat, lon = None, None

    return voie, cp, commune, lat, lon


def collect_gendarmerie_somme() -> list[dict]:
    where = urllib.parse.quote(
        'startswith(code_insee_commune, "80") and (search(nom, "gendarmerie") or search(pivot, "gendarmerie"))'
    )
    url = f"{BASE_URL}?where={where}&limit=100"
    data = fetch_json(url, timeout=45)
    rows = data.get("results") or []

    items = []
    for row in rows:
        sp_id = str(row.get("id") or "").strip()
        nom = str(row.get("nom") or "").strip()
        insee = str(row.get("code_insee_commune") or "").strip()
        if not nom or not insee.startswith("80"):
            continue

        voie, cp, commune_nom, lat, lon = extract_address_and_coords(row.get("adresse"))
        telephone = extract_phone(row.get("telephone"))
        site_web = extract_url(row.get("site_internet"))
        url_sp = str(row.get("url_service_public") or "").strip()
        plages = parse_json_field(row.get("plage_ouverture"))

        items.append(
            {
                "id": sp_id,
                "nom": nom,
                "code_insee": insee,
                "voie": voie,
                "code_postal": cp,
                "commune": commune_nom,
                "telephone": telephone,
                "site_web": site_web,
                "url_service_public": url_sp,
                "plages_ouverture": plages if isinstance(plages, list) else [],
                "latitude": lat,
                "longitude": lon,
            }
        )

    items.sort(key=lambda x: (x["code_insee"], x["nom"]))
    print(
        f"[Gendarmerie Python] Service-Public (80) : {len(items)} unités extraites."
    )
    return items


def main() -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    items = []
    try:
        items = collect_gendarmerie_somme()
    except Exception as exc:
        print(f"[Gendarmerie Python] Erreur Service-Public : {exc}")

    if not items and os.path.exists(OUTPUT_PATH):
        print("[Gendarmerie Python] Source indisponible : conservation du cache existant.")
        return

    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump({"dept": "80", "gendarmerie": items}, f, ensure_ascii=False, indent=2)

    print(f"[Gendarmerie Python] Écrit {OUTPUT_PATH} ({len(items)} unités).")


if __name__ == "__main__":
    main()
