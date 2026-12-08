#!/usr/bin/env python3
"""Pré-extraction des points de contact La Poste via laposte-poincont2 + horaires Service-Public (Dept 80)."""

import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "laposte-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/1.4 (+https://github.com/sommeetm)"
DATASET_LINES_URL = "https://data.laposte.fr/data-fair/api/v1/datasets/laposte-poincont2/lines"
SERVICE_PUBLIC_URL = (
    "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
    "api-lannuaire-administration/records"
)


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
    if (
        "agence postale" in blob
        or "agence communale" in blob
        or bool(re.search(r"\b(apc|ap)\b", blob))
    ):
        return "agence_postale_communale"
    if "relais" in blob:
        return "relais_poste"
    return "bureau_de_poste"


def format_commune_display(commune_raw: str, commune_geoloc: str) -> str:
    if commune_geoloc:
        return commune_geoloc.strip()
    words = [w for w in str(commune_raw or "").strip().split() if w]
    particles = {"en", "sur", "les", "la", "le", "l'", "d'", "du", "des", "de", "aux", "au"}
    out = []
    for idx, w in enumerate(words):
        lw = w.lower()
        if idx > 0 and lw in particles:
            out.append(lw)
        else:
            out.append(lw.capitalize())
    return " ".join(out)


def format_nom_affiche(nom_brut: str, point_type: str, insee: str, commune_clean: str) -> str:
    norm_nom = normalize_str(nom_brut)
    if point_type == "agence_postale_communale":
        if insee == "80415":
            return "La Poste Agence Communale"
        if re.search(r"\b(apc|ap)$", norm_nom):
            return f"La Poste Agence Communale - {commune_clean}".strip(" -")
        if "agence postale" in norm_nom or "agence communale" in norm_nom:
            return nom_brut
        return f"La Poste Agence Communale - {commune_clean or nom_brut}".strip(" -")

    if nom_brut:
        return nom_brut
    return f"La Poste - {commune_clean or insee}".strip(" -")


def format_adresse(voie: str, cp: str, commune_clean: str) -> str:
    voie_clean = " ".join(str(voie or "").split()).strip(" ,")
    cp_clean = " ".join(str(cp or "").split()).strip()
    commune_str = " ".join(str(commune_clean or "").split()).strip()

    cp_commune = " ".join(part for part in (cp_clean, commune_str) if part).strip()
    if not voie_clean:
        return cp_commune
    if not cp_commune:
        return voie_clean

    norm_voie = normalize_str(voie_clean)
    has_cp = cp_clean and cp_clean in voie_clean
    has_commune = commune_str and normalize_str(commune_str) in norm_voie

    if has_cp and has_commune:
        return voie_clean
    if has_commune and not has_cp and cp_clean:
        return voie_clean.replace(commune_str, cp_commune, 1)
    return f"{voie_clean}, {cp_commune}"


def parse_service_public_horaires(raw_plages) -> list:
    if not raw_plages:
        return []
    if isinstance(raw_plages, str):
        try:
            raw_plages = json.loads(raw_plages)
        except Exception:
            txt = raw_plages.strip()
            return [txt] if txt else []
    if not isinstance(raw_plages, list):
        return []

    parsed = []
    for plage in raw_plages:
        if not isinstance(plage, dict):
            continue
        jour_debut = str(plage.get("nom_jour_debut") or plage.get("jour_debut") or "").strip()
        jour_fin = str(plage.get("nom_jour_fin") or plage.get("jour_fin") or "").strip()
        if jour_debut and jour_fin and jour_debut != jour_fin:
            jours = f"{jour_debut} - {jour_fin}"
        else:
            jours = jour_debut or jour_fin

        creneaux = []
        for idx in ("1", "2"):
            h_deb = str(plage.get(f"valeur_heure_debut_{idx}") or "").strip()
            h_fin = str(plage.get(f"valeur_heure_fin_{idx}") or "").strip()
            if h_deb and h_fin:
                creneaux.append(f"{h_deb[:5]} - {h_fin[:5]}")

        if jours and creneaux:
            parsed.append({"jours": jours, "plages": creneaux})
        elif creneaux:
            parsed.append({"jours": "Ouverture", "plages": creneaux})
    return parsed


def fetch_horaires_by_insee_service_public() -> dict[str, list]:
    by_insee: dict[str, list] = {}
    where = urllib.parse.quote(
        'startswith(code_insee_commune, "80") and '
        '(search(*, "postale") or search(*, "agence") or search(*, "APC"))'
    )
    offset = 0
    limit = 100

    while True:
        url = f"{SERVICE_PUBLIC_URL}?where={where}&limit={limit}&offset={offset}"
        try:
            data = fetch_json(url, timeout=25)
        except Exception as exc:
            log(f"[La Poste DataFair] Service-Public horaires warning : {exc}")
            break

        results = data.get("results") if isinstance(data, dict) else None
        if not isinstance(results, list) or not results:
            break

        for rec in results:
            insee = str(rec.get("code_insee_commune") or "").strip()
            if not insee.startswith("80"):
                continue
            blob = normalize_str(
                f"{rec.get('nom') or ''} {rec.get('mission') or ''} {rec.get('information_complementaire') or ''}"
            )
            if "agence postale" not in blob and "postale" not in blob and "apc" not in blob.split():
                continue

            horaires = parse_service_public_horaires(rec.get("plage_ouverture"))
            if horaires and insee not in by_insee:
                by_insee[insee] = horaires

        if len(results) < limit:
            break
        offset += limit
        time.sleep(0.25)

    return by_insee


def normalize_row(row: dict, horaires_by_insee: dict[str, list]) -> dict | None:
    nom_brut = pick_first(row, ["libelle_du_site"])
    raw_type = pick_first(row, ["caracteristique_du_site"])
    insee = pick_first(row, ["code_insee", "_reverse_geoloc-commune.insee_com"])
    cp = pick_first(row, ["code_postal"])
    commune_raw = pick_first(row, ["localite"])
    commune_geoloc = pick_first(row, ["_reverse_geoloc-commune.nom_com"])
    commune_clean = format_commune_display(commune_raw, commune_geoloc)
    voie = pick_first(row, ["adresse"])

    identifiant = pick_first(row, ["identifiant_a", "_id"])
    if not nom_brut and not identifiant:
        return None

    point_type = map_point_type(raw_type, nom_brut)
    nom_affiche = format_nom_affiche(nom_brut, point_type, insee, commune_clean)
    adresse = format_adresse(voie, cp, commune_clean)

    lat = parse_float(row.get("latitude"))
    lon = parse_float(row.get("longitude"))
    if (lat is None or lon is None) and isinstance(row.get("_geopoint"), dict):
        lat = lat if lat is not None else parse_float(row["_geopoint"].get("lat"))
        lon = lon if lon is not None else parse_float(row["_geopoint"].get("lon"))

    tel = pick_first(row, ["numero_de_telephone"]) or None
    horaires = horaires_by_insee.get(insee, [])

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
        "horaires": horaires,
    }


def collect_laposte_somme() -> list[dict]:
    horaires_by_insee = fetch_horaires_by_insee_service_public()

    page = 1
    size = 100
    items: list[dict] = []
    seen_keys: set[str] = set()
    qs_query = "code_insee:80* OR code_postal:80*"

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
            norm = normalize_row(row, horaires_by_insee)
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
