#!/usr/bin/env python3
"""Pré-extraction des points de contact La Poste via laposte-poincont2 (Dept 80)."""

import json
import os
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "laposte-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/1.1 (+https://github.com/sommeetm)"
DATASET_LINES_URL = "https://data.laposte.fr/data-fair/api/v1/datasets/laposte-poincont2/lines"


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch_json(url: str, timeout: int = 30, max_retries: int = 3):
    last_exc = None
    for attempt in range(max_retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 400:
                raise
            if exc.code == 429 or exc.code >= 500:
                time.sleep(2 * (2 ** attempt))
                continue
            raise
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * (attempt + 1))
    raise last_exc


def normalize_str(val: str) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return " ".join(s.lower().split())


def pick_first(row: dict, candidates: list[str]) -> str:
    for key in candidates:
        if key in row and row[key] not in (None, ""):
            return str(row[key]).strip()
    return ""


def parse_float(val) -> float | None:
    if val in (None, ""):
        return None
    try:
        return float(str(val).replace(",", "."))
    except (ValueError, TypeError):
        return None


def is_dept_80(row: dict) -> bool:
    insee = pick_first(row, ["code_insee", "_reverse_geoloc-commune.insee_com"])
    if insee.startswith("80"):
        return True
    cp = pick_first(row, ["code_postal"])
    if cp.startswith("80"):
        return True
    dep = pick_first(row, ["_reverse_geoloc-departement.insee_dep"])
    return dep == "80"


def map_point_type(raw_type: str, nom: str) -> str:
    blob = normalize_str(f"{raw_type} {nom}")
    if "agence postale" in blob or "apc" in blob.split():
        return "agence_postale_communale"
    if "relais" in blob:
        return "relais_poste"
    return "bureau_de_poste"


def normalize_row(row: dict) -> dict | None:
    nom = pick_first(row, ["libelle_du_site"])
    raw_type = pick_first(row, ["caracteristique_du_site"])
    insee = pick_first(row, ["code_insee", "_reverse_geoloc-commune.insee_com"])
    cp = pick_first(row, ["code_postal"])
    commune = pick_first(row, ["localite", "_reverse_geoloc-commune.nom_com"])
    adresse_rue = pick_first(row, ["adresse"])

    adresse = adresse_rue
    if commune or cp:
        cp_commune = f"{cp} {commune}".strip()
        if cp_commune and cp_commune.lower() not in adresse.lower():
            adresse = f"{adresse}, {cp_commune}".strip(", ").strip()

    lat = parse_float(row.get("latitude"))
    lon = parse_float(row.get("longitude"))
    if (lat is None or lon is None) and isinstance(row.get("_geopoint"), dict):
        lat = lat if lat is not None else parse_float(row["_geopoint"].get("lat"))
        lon = lon if lon is not None else parse_float(row["_geopoint"].get("lon"))

    tel = pick_first(row, ["numero_de_telephone"]) or None
    identifiant = pick_first(row, ["identifiant_a", "_id"])

    if not nom and not identifiant:
        return None

    point_type = map_point_type(raw_type, nom)
    nom_affiche = nom or f"La Poste - {commune or insee}"

    return {
        "siret": "",
        "laposte_id": identifiant,
        "type_point": point_type,
        "type_origine": raw_type or None,
        "nom": nom_affiche,
        "code_insee": insee,
        "code_postal": cp,
        "adresse": adresse,
        "latitude": lat,
        "longitude": lon,
        "telephone": tel,
        "horaires": [],
    }


def collect_laposte_somme() -> list[dict]:
    page = 1
    size = 100
    items: list[dict] = []
    seen_keys: set[str] = set()

    # Filtrage direct sur le département 80 via Data Fair (qs)
    qs_query = 'code_insee:80* OR code_postal:80*'

    while True:
        params = urllib.parse.urlencode({
            "size": size,
            "page": page,
            "qs": qs_query,
        })
        url = f"{DATASET_LINES_URL}?{params}"
        try:
            data = fetch_json(url, timeout=30)
        except urllib.error.HTTPError as exc:
            if exc.code == 400 and page > 1:
                log(f"[La Poste DataFair] Fin de pagination à la page {page} (400).")
                break
            raise

        results = data.get("results") if isinstance(data, dict) else None
        if not isinstance(results, list) or not results:
            break

        for row in results:
            if not isinstance(row, dict) or not is_dept_80(row):
                continue
            norm = normalize_row(row)
            if not norm:
                continue
            dedupe_key = (
                norm["laposte_id"]
                or f"{normalize_str(norm['nom'])}|{normalize_str(norm['adresse'])}"
            )
            if dedupe_key in seen_keys:
                continue
            seen_keys.add(dedupe_key)
            items.append(norm)

        total = data.get("total")
        if len(results) < size or (isinstance(total, int) and page * size >= total):
            break
        page += 1
        time.sleep(0.15)

    items.sort(key=lambda x: (x["code_insee"], x["nom"]))
    counts = {
        "bureau_de_poste": sum(1 for x in items if x["type_point"] == "bureau_de_poste"),
        "agence_postale_communale": sum(
            1 for x in items if x["type_point"] == "agence_postale_communale"
        ),
        "relais_poste": sum(1 for x in items if x["type_point"] == "relais_poste"),
    }
    log(
        f"[La Poste DataFair] Somme (80) : {len(items)} points retenus "
        f"(Bureaux: {counts['bureau_de_poste']}, "
        f"Agences postales: {counts['agence_postale_communale']}, "
        f"Relais: {counts['relais_poste']})."
    )
    return items


def main() -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    items: list[dict] = []
    try:
        items = collect_laposte_somme()
    except Exception as exc:
        log(f"[La Poste DataFair] Erreur extraction : {exc}")

    if not items and os.path.exists(OUTPUT_PATH):
        log("[La Poste DataFair] Source indisponible : conservation du cache existant.")
        return

    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump({"dept": "80", "points_poste": items}, f, ensure_ascii=False, indent=2)

    log(f"[La Poste DataFair] Écrit {OUTPUT_PATH} ({len(items)} points).")


if __name__ == "__main__":
    main()
