import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEPT_CODE = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT") or "80").strip()
CACHE_DIR = Path.cwd() / ".cache" / "territoire"
OUT_PATH = CACHE_DIR / f"france-services-{DEPT_CODE}-raw.json"


def fetch_service_public_france_services(dept_code: str) -> list[dict]:
    records: list[dict] = []
    limit = 100
    offset = 0
    total = None

    while total is None or offset < total:
        where = urllib.parse.quote(f'startswith(code_insee_commune, "{dept_code}")')
        url = (
            "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
            f"api-lannuaire-administration/records?where={where}&limit={limit}&offset={offset}"
        )
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "ToutPresTerritoire-Collector/1.0"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode("utf-8"))

        total = payload.get("total_count", 0)
        page_results = payload.get("results") or []
        if not page_results:
            break

        for row in page_results:
            nom = str(row.get("nom") or "").lower()
            if "france services" in nom or "france service" in nom:
                records.append(row)

        offset += limit

    return records


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    records = fetch_service_public_france_services(DEPT_CODE)
    out = {
        "departement": DEPT_CODE,
        "collectedAt": datetime.now(timezone.utc).isoformat(),
        "count": len(records),
        "records": records,
    }
    OUT_PATH.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[France Services PY] {len(records)} enregistrements sauvegardés dans {OUT_PATH}")


if __name__ == "__main__":
    main()
