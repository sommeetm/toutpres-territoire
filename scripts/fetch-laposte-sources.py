#!/usr/bin/env python3
"""Pré-extraction des bureaux de poste, agences postales communales et relais poste (Dept 80)."""

import json
import os
import unicodedata
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "laposte-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/0.3 (+https://github.com/sommeetm)"
BASE_URL = "https://recherche-entreprises.api.gouv.fr/search"

EXCLUDED_KEYWORDS = [
    "poste de raccordement",
    "poste source",
    "transformateur",
    "electrique",
    "hotel de la poste",
    "cafe de la poste",
    "auberge de la poste",
    "relais de la poste",  # hors "relais poste" commercial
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
        # Exception : "relais poste" explicite
        if "relais poste" not in norm_nom and "relais-poste" not in norm_nom:
            return None

    # Exclure explicitement les activités non postales connues dans les faux positifs
    if norm_naf.startswith(("35.", "41.", "42.", "43.", "68.", "01.", "55.", "56.", "90.")):
        return None

    if "agence postale" in norm_nom or "agence-postale" in norm_nom:
        return "agence_postale_communale"
    if "relais poste" in norm_nom or "relais-poste" in norm_nom:
        return "relais_poste"
    if "bureau de poste" in norm_nom or norm_naf in ("53.10Z", "53.20Z"):
        return "bureau_de_poste"
    if norm_nom == "la poste" or norm_nom.startswith("la poste "):
        return "bureau_de_poste"

    return None


def collect_laposte_somme() -> list[dict]:
    queries = [
        ("53.10Z", None),
        (None, "agence postale"),
        (None, "relais poste"),
        (None, "bureau de poste"),
    ]

    by_siret: dict[str, dict] = {}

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

            url = f"{BASE_URL}?{'&'.join(params)}"
            data = fetch_json(url, timeout=30)
            results = data.get("results") or []
            if not results:
                break

            for ent in results:
                nom_ent = str(ent.get("nom_complet") or ent.get("nom_raison_sociale") or "").strip()
                naf_ent = str(ent.get("activite_principale") or "").strip()

                for etab in (ent.get("matching_etablissements") or []):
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
                            else f"Relais Poste - {libelle}"
                        )
                    else:
                        nom_affiche = (
                            libelle
                            if "poste" in normalize_str(libelle)
                            else f"La Poste - {libelle}"
                        )

                    by_siret[siret] = {
                        "siret": siret,
                        "type_point": point_type,
                        "nom": nom_affiche,
                        "code_insee": insee,
                        "code_postal": cp,
                        "adresse": adresse,
                        "naf": naf_ent,
                        "latitude": lat,
                        "longitude": lon,
                    }

            total_pages = int(data.get("total_pages") or 1)
            if page >= total_pages or page >= 20:
                break
            page += 1

    items = sorted(by_siret.values(), key=lambda x: (x["code_insee"], x["nom"]))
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
