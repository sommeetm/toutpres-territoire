#!/usr/bin/env python3
"""Pré-extraction exhaustive des bureaux de poste, agences postales communales et relais poste (Dept 80)."""

import json
import os
import time
import unicodedata
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "laposte-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/0.4 (+https://github.com/sommeetm)"
RECHERCHE_ENTREPRISES_URL = "https://recherche-entreprises.api.gouv.fr/search"
SERVICE_PUBLIC_URL = (
    "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
    "api-lannuaire-administration/records"
)
GEO_COMMUNES_80_URL = (
    "https://geo.api.gouv.fr/departements/80/communes?fields=code,nom,codesPostaux,centre"
)

EXCLUDED_KEYWORDS = [
    "poste de raccordement",
    "poste source",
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
]


def fetch_json(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def normalize_str(val: str) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return " ".join(s.lower().split())


def classify_postal_point(nom: str, naf: str) -> str | None:
    norm_nom = normalize_str(nom)
    norm_naf = (naf or "").strip().upper()

    if any(ex in norm_nom for ex in EXCLUDED_KEYWORDS):
        if "relais poste" not in norm_nom and "relais-poste" not in norm_nom:
            return None

    if "agence postale" in norm_nom or "agence-postale" in norm_nom:
        return "agence_postale_communale"
    if (
        "relais poste" in norm_nom
        or "relais-poste" in norm_nom
        or "relais de la poste" in norm_nom
    ):
        return "relais_poste"
    if norm_naf in ("53.10Z", "53.20Z") or "bureau de poste" in norm_nom:
        return "bureau_de_poste"
    if norm_nom == "la poste" or norm_nom.startswith("la poste "):
        return "bureau_de_poste"

    return None


def get_somme_postal_codes() -> list[str]:
    communes = fetch_json(GEO_COMMUNES_80_URL, timeout=30)
    cps = set()
    for c in communes or []:
        for cp in c.get("codesPostaux") or []:
            cp_clean = str(cp).strip()
            if cp_clean.startswith("80") and len(cp_clean) == 5:
                cps.add(cp_clean)
    return sorted(cps)


def collect_via_recherche_entreprises_by_cp(postal_codes: list[str]) -> dict[str, dict]:
    """Contourne la limite de 10 établissements par entreprise en interrogeant par code postal."""
    by_key: dict[str, dict] = {}

    for cp in postal_codes:
        for naf_filter, text_q in [("53.10Z", None), (None, "agence postale"), (None, "relais poste")]:
            params = [
                f"code_postal={urllib.parse.quote(cp)}",
                "etat_administratif=A",
                "per_page=25",
                "page=1",
            ]
            if naf_filter:
                params.append(f"activite_principale={urllib.parse.quote(naf_filter)}")
            if text_q:
                params.append(f"q={urllib.parse.quote(text_q)}")

            url = f"{RECHERCHE_ENTREPRISES_URL}?{'&'.join(params)}"
            try:
                data = fetch_json(url, timeout=20)
            except Exception:
                continue

            for ent in data.get("results") or []:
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

                    etab_cp = str(etab.get("code_postal") or cp).strip()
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
                        "code_postal": etab_cp,
                        "adresse": adresse,
                        "naf": naf_ent,
                        "latitude": lat,
                        "longitude": lon,
                        "telephone": None,
                        "horaires": [],
                    }
        time.sleep(0.05)

    return by_key


def collect_apc_via_service_public() -> dict[str, dict]:
    """Récupère les agences postales communales mentionnées dans l'Annuaire Service-Public (Dept 80)."""
    by_key: dict[str, dict] = {}
    offset = 0
    limit = 100

    where = urllib.parse.quote(
        'startswith(code_insee_commune, "80") and ('
        'search(nom, "agence postale") or '
        'search(mission, "agence postale") or '
        'search(texte_reference, "agence postale") or '
        'search(commentaire_horaire, "agence postale") or '
        'search(information_complementaire, "agence postale"))'
    )

    while True:
        url = f"{SERVICE_PUBLIC_URL}?where={where}&limit={limit}&offset={offset}"
        try:
            data = fetch_json(url, timeout=30)
        except Exception as exc:
            print(f"[La Poste Python] Service-Public APC warning : {exc}")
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

            nom_affiche = (
                nom_raw
                if "agence postale" in normalize_str(nom_raw)
                else f"Agence postale communale - {commune_nom or nom_raw}"
            )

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
            by_key[f"sp-apc:{insee}"] = {
                "siret": "",
                "service_public_id": sp_id,
                "type_point": "agence_postale_communale",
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

    return by_key


def collect_laposte_somme() -> list[dict]:
    postal_codes = get_somme_postal_codes()
    print(f"[La Poste Python] {len(postal_codes)} codes postaux distincts dans la Somme (80).")

    re_points = collect_via_recherche_entreprises_by_cp(postal_codes)
    sp_apc_points = collect_apc_via_service_public()

    # Fusionner sans dupliquer une APC déjà détectée par SIRENE sur la même commune
    merged: dict[str, dict] = dict(re_points)
    insee_with_apc = {
        item["code_insee"]
        for item in merged.values()
        if item["type_point"] == "agence_postale_communale"
    }

    for key, apc in sp_apc_points.items():
        if apc["code_insee"] not in insee_with_apc:
            merged[key] = apc

    items = sorted(merged.values(), key=lambda x: (x["code_insee"], x["nom"]))
    counts = {
        "bureau_de_poste": sum(1 for x in items if x["type_point"] == "bureau_de_poste"),
        "agence_postale_communale": sum(
            1 for x in items if x["type_point"] == "agence_postale_communale"
        ),
        "relais_poste": sum(1 for x in items if x["type_point"] == "relais_poste"),
    }
    print(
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
        print(f"[La Poste Python] Erreur extraction : {exc}")

    if not items and os.path.exists(OUTPUT_PATH):
        print("[La Poste Python] Source indisponible : conservation du cache existant.")
        return

    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump({"dept": "80", "points_poste": items}, f, ensure_ascii=False, indent=2)

    print(f"[La Poste Python] Écrit {OUTPUT_PATH} ({len(items)} points).")


if __name__ == "__main__":
    main()
