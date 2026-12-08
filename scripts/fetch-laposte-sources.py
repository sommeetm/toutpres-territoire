#!/usr/bin/env python3
"""Pré-extraction des bureaux de poste, agences postales communales (APC) et relais poste (Dept 80)."""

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

USER_AGENT = "ToutPresTerritoire/0.8 (+https://github.com/sommeetm)"
RECHERCHE_ENTREPRISES_URL = "https://recherche-entreprises.api.gouv.fr/search"
SERVICE_PUBLIC_URL = (
    "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
    "api-lannuaire-administration/records"
)

EXCLUDED_KEYWORDS = [
    "poste de raccordement",
    "poste source",
    "poste de secours",
    "transformateur",
    "electrique",
    "hotel de la poste",
    "cafe de la poste",
    "auberge de la poste",
    "earl ",
    "gfa ",
    "gaec ",
    "sci ",
    "galene",
    "assurance",
    "informatique",
    "immobilier",
]


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch_json(url: str, timeout: int = 25, max_retries: int = 4):
    last_exc = None
    for attempt in range(max_retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 429 or exc.code >= 500:
                wait = 2 * (2 ** attempt)
                time.sleep(wait)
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


def classify_postal_point(nom: str, naf: str = "", extra_text: str = "") -> str | None:
    combined = normalize_str(f"{nom} {extra_text}")
    norm_nom = normalize_str(nom)
    norm_naf = (naf or "").strip().upper()

    if any(ex in combined for ex in EXCLUDED_KEYWORDS):
        if "relais poste" not in combined and "agence postale" not in combined:
            return None

    has_apc_token = bool(re.search(r"\ba\.?p\.?c\.?\b", combined))
    # Pour un sigle court comme "APC", vérifier que l'activité est cohérente (commune/mairie ou poste)
    if has_apc_token and norm_naf and not norm_naf.startswith(("84.11", "53.10", "53.20")):
        if "agence postale" not in combined and "mairie" not in combined and "commune" not in combined:
            has_apc_token = False

    has_apc = (
        "agence postale" in combined
        or "agence-postale" in combined
        or has_apc_token
    )
    if has_apc:
        return "agence_postale_communale"

    if (
        "relais poste" in combined
        or "relais-poste" in combined
        or "relais de la poste" in combined
        or "point poste" in combined
    ):
        return "relais_poste"

    if (
        norm_naf in ("53.10Z", "53.20Z")
        or "bureau de poste" in norm_nom
        or norm_nom == "la poste"
        or norm_nom.startswith("la poste ")
    ):
        return "bureau_de_poste"

    return None


def collect_via_recherche_entreprises() -> dict[str, dict]:
    by_key: dict[str, dict] = {}
    queries = [
        ("53.10Z", None),
        ("84.11Z", "APC"),
        (None, "APC"),
        (None, "agence postale"),
        (None, "relais poste"),
        (None, "la poste"),
    ]

    for naf_filter, text_q in queries:
        page = 1
        while True:
            params = [
                "departement=80",
                "etat_administratif=A",
                "per_page=25",
                f"page={page}",
            ]
            if naf_filter:
                params.append(f"activite_principale={urllib.parse.quote(naf_filter)}")
            if text_q:
                params.append(f"q={urllib.parse.quote(text_q)}")

            url = f"{RECHERCHE_ENTREPRISES_URL}?{'&'.join(params)}"
            try:
                data = fetch_json(url, timeout=25)
            except Exception as exc:
                log(f"[La Poste Python] RE warning ({text_q or naf_filter}, p.{page}): {exc}")
                break

            results = data.get("results") or []
            if not results:
                break

            for ent in results:
                nom_ent = str(ent.get("nom_complet") or ent.get("nom_raison_sociale") or "").strip()
                naf_ent = str(ent.get("activite_principale") or "").strip()

                for etab in ent.get("matching_etablissements") or []:
                    if str(etab.get("etat_administratif") or "A").upper() != "A":
                        continue
                    siret = str(etab.get("siret") or "").strip()
                    insee = str(etab.get("commune") or "").strip()
                    if not siret or not insee.startswith("80"):
                        continue

                    nom_etab = str(etab.get("nom_commercial") or "").strip()
                    libelle = nom_etab if nom_etab else nom_ent
                    point_type = classify_postal_point(f"{nom_ent} {nom_etab}", naf_ent)
                    if not point_type:
                        continue

                    cp = str(etab.get("code_postal") or "").strip()
                    adresse = str(etab.get("adresse") or "").strip()
                    lat = None
                    lon = None
                    try:
                        if etab.get("latitude") not in (None, ""):
                            lat = float(etab["latitude"])
                        if etab.get("longitude") not in (None, ""):
                            lon = float(etab["longitude"])
                    except (ValueError, TypeError):
                        lat, lon = None, None

                    if point_type == "agence_postale_communale":
                        nom_affiche = (
                            libelle
                            if "agence postale" in normalize_str(libelle)
                            else f"Agence postale communale - {libelle}"
                        )
                    elif point_type == "relais_poste":
                        nom_affiche = (
                            libelle
                            if "relais poste" in normalize_str(libelle)
                            or "relais de la poste" in normalize_str(libelle)
                            else f"Relais Poste - {libelle}"
                        )
                    else:
                        nom_affiche = (
                            libelle
                            if "poste" in normalize_str(libelle)
                            else f"La Poste - {libelle}"
                        )

                    by_key[f"siret:{siret}"] = {
                        "siret": siret,
                        "type_point": point_type,
                        "nom": nom_affiche,
                        "code_insee": insee,
                        "code_postal": cp,
                        "adresse": adresse,
                        "naf": naf_ent,
                        "latitude": lat,
                        "longitude": lon,
                        "telephone": None,
                        "horaires": [],
                    }

            total_pages = int(data.get("total_pages") or 1)
            if page >= total_pages or page >= 20:
                break
            page += 1
            time.sleep(0.55)

        time.sleep(0.6)

    return by_key


def collect_apc_via_service_public() -> dict[str, dict]:
    by_key: dict[str, dict] = {}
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
            log(f"[La Poste Python] Service-Public warning : {exc}")
            break

        results = data.get("results") or []
        if not results:
            break

        for rec in results:
            insee = str(rec.get("code_insee_commune") or "").strip()
            if not insee.startswith("80"):
                continue

            commune_nom = str(rec.get("nom_commune") or "").strip()
            nom_raw = str(rec.get("nom") or "").strip()
            if not commune_nom and nom_raw.lower().startswith("mairie - "):
                commune_nom = nom_raw[9:].strip()

            extra_blob = " ".join(
                str(rec.get(k) or "")
                for k in (
                    "mission",
                    "texte_reference",
                    "commentaire_horaire",
                    "information_complementaire",
                    "service_disponible",
                )
            )
            point_type = classify_postal_point(nom_raw, "84.11Z", extra_blob)
            if not point_type:
                continue

            if point_type == "agence_postale_communale":
                nom_affiche = (
                    nom_raw
                    if "agence postale" in normalize_str(nom_raw)
                    else f"Agence postale communale - {commune_nom or nom_raw}"
                )
            else:
                nom_affiche = nom_raw

            adresses = rec.get("adresse")
            if isinstance(adresses, str):
                try:
                    adresses = json.loads(adresses)
                except Exception:
                    adresses = []
            adr_obj = adresses[0] if isinstance(adresses, list) and adresses else {}
            cp = str(adr_obj.get("code_postal") or "").strip()
            commune_adr = str(adr_obj.get("nom_commune") or commune_nom).strip()
            lignes = [
                str(adr_obj.get(k) or "").strip()
                for k in ("numero_voie", "complement1", "complement2")
                if str(adr_obj.get(k) or "").strip()
            ]
            voie = " ".join(lignes).strip()
            adresse = f"{voie}, {cp} {commune_adr}".strip(", ").strip()

            lat = None
            lon = None
            try:
                if adr_obj.get("latitude") not in (None, ""):
                    lat = float(adr_obj["latitude"])
                if adr_obj.get("longitude") not in (None, ""):
                    lon = float(adr_obj["longitude"])
            except (ValueError, TypeError):
                lat, lon = None, None

            tel = None
            tels = rec.get("telephone")
            if isinstance(tels, str):
                try:
                    tels = json.loads(tels)
                except Exception:
                    tels = []
            if isinstance(tels, list) and tels:
                tel = str(tels[0].get("valeur") or "").strip() or None

            sp_id = str(rec.get("id") or insee).strip()
            by_key[f"sp-poste:{insee}:{sp_id}"] = {
                "siret": "",
                "service_public_id": sp_id,
                "type_point": point_type,
                "nom": nom_affiche,
                "code_insee": insee,
                "code_postal": cp,
                "adresse": adresse,
                "naf": "84.11Z",
                "latitude": lat,
                "longitude": lon,
                "telephone": tel,
                "horaires": [],
            }

        if len(results) < limit:
            break
        offset += limit
        time.sleep(0.35)

    return by_key


def collect_laposte_somme() -> list[dict]:
    re_points = collect_via_recherche_entreprises()
    sp_points = collect_apc_via_service_public()

    merged: dict[str, dict] = dict(re_points)
    insee_with_apc = {
        item["code_insee"]
        for item in merged.values()
        if item["type_point"] == "agence_postale_communale"
    }

    for key, pt in sp_points.items():
        if pt["type_point"] == "agence_postale_communale" and pt["code_insee"] in insee_with_apc:
            continue
        merged[key] = pt

    items = sorted(merged.values(), key=lambda x: (x["code_insee"], x["nom"]))
    counts = {
        "bureau_de_poste": sum(1 for x in items if x["type_point"] == "bureau_de_poste"),
        "agence_postale_communale": sum(
            1 for x in items if x["type_point"] == "agence_postale_communale"
        ),
        "relais_poste": sum(1 for x in items if x["type_point"] == "relais_poste"),
    }
    log(
        f"[La Poste Python] Somme (80) : {len(items)} points actifs retenus "
        f"(Bureaux: {counts['bureau_de_poste']}, "
        f"Agences postales communales: {counts['agence_postale_communale']}, "
        f"Relais Poste: {counts['relais_poste']})."
    )
    return items


def main() -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    items = []
    try:
        items = collect_laposte_somme()
    except Exception as exc:
        log(f"[La Poste Python] Erreur extraction : {exc}")

    if not items and os.path.exists(OUTPUT_PATH):
        log("[La Poste Python] Source indisponible : conservation du cache existant.")
        return

    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump({"dept": "80", "points_poste": items}, f, ensure_ascii=False, indent=2)

    log(f"[La Poste Python] Écrit {OUTPUT_PATH} ({len(items)} points).")


if __name__ == "__main__":
    main()
