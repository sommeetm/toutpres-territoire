import fs from "node:fs/promises";
import path from "node:path";

const OUTPUT_PATH = path.join(process.cwd(), "public", "data", "territoire-somme.json");

function slugify(str) {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getSecteurFromCoords(lat, lon) {
  if (lon < 1.75 && lat > 50.08) return "Baie de Somme & Marquenterre";
  if (lon < 1.78 && lat <= 50.08) return "Vimeu & Côte Picarde";
  if (lon < 2.08 && lat >= 49.98) return "Ponthieu – Abbevillois";
  if (lat >= 50.08 && lon >= 2.08 && lon < 2.55) return "Doullennais & Val de Nièvre";
  if (lat >= 49.93 && lon >= 2.52 && lon < 2.82) return "Pays du Coquelicot (Albert)";
  if (lon >= 2.82 && lat >= 49.82) return "Haute Somme (Péronne – Ham)";
  if (lon >= 2.42 && lat < 49.82) return "Santerre (Roye – Montdidier)";
  return "Amiénois & Vallée de la Somme";
}

function normalizeServiceCategory(pivot) {
  const p = (pivot || "").toLowerCase();
  if (p.includes("mairie")) return "Mairie & démarches";
  if (p.includes("france_services") || p.includes("msap")) return "France Services";
  if (p.includes("office_tourisme") || p.includes("syndicat_initiative")) return "Tourisme & accueil";
  if (p.includes("bibliotheque") || p.includes("mediatheque")) return "Bibliothèque & culture";
  if (p.includes("decheterie")) return "Déchèterie & environnement";
  if (p.includes("poste")) return "Services postaux";
  if (p.includes("gendarmerie") || p.includes("commissariat")) return "Sécurité & proximité";
  return "Service public";
}

async function fetchCommunes80() {
  const url =
    "https://geo.api.gouv.fr/departements/80/communes?fields=nom,code,codesPostaux,population,centre&format=json";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Erreur geo.api.gouv.fr: ${res.status}`);
  return res.json();
}

async function fetchServicesPublics80() {
  const servicesByInsee = new Map();
  const limit = 100;
  let offset = 0;
  let total = Infinity;

  while (offset < total && offset < 2500) {
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=code_insee_commune%20like%20%2280%25%22&limit=${limit}&offset=${offset}`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`Annuaire service-public HTTP ${res.status} à offset=${offset}`);
      break;
    }
    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const insee = r.code_insee_commune;
      if (!insee) continue;

      let adresseTexte = "";
      try {
        const adresses = typeof r.adresse === "string" ? JSON.parse(r.adresse) : r.adresse;
        const a = Array.isArray(adresses) ? adresses[0] : null;
        if (a) {
          adresseTexte = [a.numero_voie, a.complement1, a.code_postal, a.nom_commune]
            .filter(Boolean)
            .join(" ");
        }
      } catch {
        adresseTexte = "";
      }

      let telephone = "";
      try {
        const tels = typeof r.telephone === "string" ? JSON.parse(r.telephone) : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = tels[0].valeur;
        }
      } catch {
        telephone = "";
      }

      const pivot = Array.isArray(r.pivot) ? r.pivot[0]?.type_service_local : "";
      const item = {
        categorie: normalizeServiceCategory(pivot),
        nom: r.nom || "Service public",
        adresse: adresseTexte,
        telephone,
        siteWeb: r.site_internet || "",
      };

      if (!servicesByInsee.has(insee)) servicesByInsee.set(insee, []);
      servicesByInsee.get(insee).push(item);
    }

    offset += limit;
  }

  return servicesByInsee;
}

async function fetchMarchesOSM80() {
  const query = `
    [out:json][timeout:25];
    area["ISO3166-2"="FR-80"]->.a;
    (
      node["amenity"="marketplace"](area.a);
      way["amenity"="marketplace"](area.a);
    );
    out center tags;
  `;

  try {
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (!res.ok) return [];
    const json = await res.json();
    return (json.elements || [])
      .map((el) => {
        const lat = el.lat ?? el.center?.lat;
        const lon = el.lon ?? el.center?.lon;
        if (!lat || !lon) return null;
        return {
          nom: el.tags?.name || "Marché hebdomadaire",
          horaires: el.tags?.opening_hours || "Horaires locaux",
          lieu: el.tags?.["addr:street"] || el.tags?.["addr:place"] || "Centre-bourg",
          lat,
          lon,
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function main() {
  console.log("Récupération des communes de la Somme (80)...");
  const [rawCommunes, servicesByInsee, marchesOSM] = await Promise.all([
    fetchCommunes80(),
    fetchServicesPublics80(),
    fetchMarchesOSM80(),
  ]);

  const communes = rawCommunes
    .map((c) => {
      const lon = c.centre?.coordinates?.[0] ?? 2.3;
      const lat = c.centre?.coordinates?.[1] ?? 49.9;
      const services = (servicesByInsee.get(c.code) || []).slice(0, 12);

      const marches = marchesOSM
        .filter((m) => distanceKm(lat, lon, m.lat, m.lon) <= 2.5)
        .map(({ nom, horaires, lieu }) => ({ nom, horaires, lieu }));

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: c.codesPostaux?.[0] || "80000",
        population: c.population || 0,
        secteur: getSecteurFromCoords(lat, lon),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        marches,
        services,
      };
    })
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));

  const payload = {
    updatedAt: new Date().toISOString(),
    departement: {
      code: "80",
      nom: "Somme",
      totalCommunes: communes.length,
    },
    communes,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf-8");
  console.log(`Fichier généré : ${communes.length} communes enregistrées.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
