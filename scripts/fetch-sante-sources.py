#!/usr/bin/env python3
"""Pré-extraction des données officielles Santé (Ameli + FINESS) pour le département 80."""

import csv
import gzip
import io
import json
import os
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
OUTPUT_PATH = os.path.join(CACHE_DIR, "sante-somme-raw.json")

USER_AGENT = "ToutPresTerritoire/0.3 (+https://github.com/sommeetm)"


def fetch_json(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def open_url(url: str, timeout: int = 180):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def collect_ameli_somme() -> list[dict]:
    ds = fetch_json("https://www.data.gouv.fr/api/1/datasets/annuaire-sante-ameli/")
    resources = ds.get("resources") or []
    ps_res = next(
        (
            r
            for r in resources
            if (r.get("format") or "").lower() == "csv"
            and "professionnel" in (r.get("title") or "").lower()
        ),
        None,
    )
    if not ps_res or not ps_res.get("url"):
        print("[Santé Python] Ressource CSV PS Ameli introuvable.")
        return []

    records: list[dict] = []
    with open_url(ps_res["url"], timeout=180) as resp:
        wrapper = io.TextIOWrapper(resp, encoding="utf-8-sig", errors="replace")
        reader = csv.DictReader(wrapper, delimiter=";")
        for row in reader:
            cp = (row.get("coordonnees_code_postal") or "").strip()
            if not cp.startswith("80"):
                continue
            spec_code = (row.get("specialite_code") or "").strip()
            # 01 = Médecin généraliste, 50 = Pharmacien
            if spec_code not in ("01", "50"):
                continue

            records.append(
                {
                    "source_type": "ameli",
                    "specialite_code": spec_code,
                    "specialite_libelle": (row.get("specialite_libelle") or "").strip(),
                    "nom": (row.get("ps_activite_nom") or "").strip(),
                    "prenom": (row.get("ps_activite_prenom") or "").strip(),
                    "civilite": (row.get("ps_activite_civilite") or "").strip(),
                    "raison_sociale": (row.get("ps_activite_raison_sociale") or "").strip(),
                    "telephone": (row.get("coordonnees_num_tel") or "").strip(),
                    "voie": (row.get("coordonnees_voie") or "").strip(),
                    "complement": (row.get("coordonnees_complement") or "").strip(),
                    "lieu_dit": (row.get("coordonnees_lieu_dit") or "").strip(),
                    "code_postal": cp,
                    "ville": (row.get("coordonnees_ville") or "").strip(),
                }
            )

    print(f"[Santé Python] Ameli (80) : {len(records)} lignes retenues (médecins généralistes & pharmaciens).")
    return records


def collect_finess_somme() -> list[dict]:
    ds = fetch_json("https://www.data.gouv.fr/api/1/datasets/finess-structures-1/")
    resources = ds.get("resources") or []
    gz_res = next(
        (
            r
            for r in resources
            if ".json.gz" in (r.get("url") or "").lower()
            or "json.gz" in (r.get("format") or "").lower()
        ),
        None,
    )
    if not gz_res or not gz_res.get("url"):
        print("[Santé Python] Ressource FINESS json.gz introuvable.")
        return []

    records: list[dict] = []
    try:
        with open_url(gz_res["url"], timeout=180) as resp:
            with gzip.GzipFile(fileobj=resp) as gz:
                data = json.load(gz)

        for rec in data.get("pmej") or []:
            info = rec.get("informationsGeneralesPMEJ") or {}
            num_finess = str(info.get("numFinessPm") or "").strip()
            if not num_finess.startswith("80"):
                continue
            if info.get("dateFermeture"):
                continue

            adresses = rec.get("adresse") or []
            adr = adresses[0] if isinstance(adresses, list) and adresses else {}
            voie = " ".join(
                part.strip()
                for part in (
                    str(adr.get("numeroVoie") or ""),
                    str(adr.get("typeVoie") or ""),
                    str(adr.get("libelleVoie") or ""),
                )
                if part and str(part).strip()
            )
            cp = str(adr.get("codePostal") or adr.get("cp") or "").strip()
            ville = str(adr.get("commune") or adr.get("libelleCommune") or "").strip()

            records.append(
                {
                    "source_type": "finess",
                    "num_finess": num_finess,
                    "denomination": (
                        info.get("denominationLonguePmSmsse")
                        or info.get("denominationPm")
                        or ""
                    ).strip(),
                    "code_ape": str(info.get("codeApe") or "").strip(),
                    "categorie_geo": str(info.get("categorieentiteGeographiqueExercice") or "").strip(),
                    "voie": voie,
                    "code_postal": cp,
                    "ville": ville,
                }
            )
    except Exception as exc:
        print(f"[Santé Python] Erreur lecture FINESS : {exc}")

    print(f"[Santé Python] FINESS (80) : {len(records)} structures actives retenues.")
    return records


def main() -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    ameli_items = []
    finess_items = []

    try:
        ameli_items = collect_ameli_somme()
    except Exception as exc:
        print(f"[Santé Python] Erreur Ameli : {exc}")

    try:
        finess_items = collect_finess_somme()
    except Exception as exc:
        print(f"[Santé Python] Erreur FINESS : {exc}")

    # Si les deux sources ont échoué et qu'un cache précédent existe, on le conserve
    if not ameli_items and not finess_items and os.path.exists(OUTPUT_PATH):
        print("[Santé Python] Sources indisponibles : conservation du cache existant.")
        return

    payload = {
        "dept": "80",
        "ameli": ameli_items,
        "finess": finess_items,
    }
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(f"[Santé Python] Écrit {OUTPUT_PATH} ({len(ameli_items)} Ameli, {len(finess_items)} FINESS).")


if __name__ == "__main__":
    main()
