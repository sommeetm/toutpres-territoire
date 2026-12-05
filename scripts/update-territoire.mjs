import fs from "node:fs/promises";
import path from "node:path";

const OUTPUT_PATH = path.join(process.cwd(), "public", "data", "territoire-somme.json");
const REFERENCE_MARCHES_PATH = path.join(process.cwd(), "data", "marches-reference-80.json");

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

const DAYS_FR = {
  mo: "Lundi",
  tu: "Mardi",
  we: "Mercredi",
  th: "Jeudi",
  fr: "Vendredi",
  sa: "Samedi",
  su: "Dimanche",
};

function formatOpeningHoursFr(raw) {
  if (!raw) return "Horaires à consulter sur place";

  const trimmed = String(raw).trim();
  if (trimmed === "24/7") return "Ouvert 24h/24 et 7j/7";
  if (
    /lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche/i.test(trimmed) &&
    !/\b(mo|tu|we|th|fr|sa|su)\b/i.test(trimmed)
  ) {
    return trimmed;
  }

  const parts = trimmed
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);

  const formattedParts = parts.map((part) => {
    let out = part;

    out = out.replace(
      /\b(mo|tu|we|th|fr|sa|su)\s*-\s*(mo|tu|we|th|fr|sa|su)\b/gi,
      (_, start, end) => {
        const d1 = DAYS_FR[start.toLowerCase()] || start;
        const d2 = DAYS_FR[end.toLowerCase()] || end;
        return `${d1} au ${d2}`;
      }
    );

    out = out.replace(/\b(mo|tu|we|th|fr|sa|su)\b/gi, (match) => {
      return DAYS_FR[match.toLowerCase()] || match;
    });

    out = out
      .replace(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g, "$1 – $2")
      .replace(/\boff\b/gi, "fermé")
      .replace(/\bclosed\b/gi, "fermé")
      .replace(/\bsunrise\b/gi, "lever du soleil")
      .replace(/\bsunset\b/gi, "coucher du soleil");

    return out.trim();
  });

  return formattedParts.join(" • ");
}

function slugify(str) {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeKeyPart(val) {
  return String(val || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function mergeMarches(...lists) {
  const seen = new Set();
  const merged = [];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (!m || typeof m !== "object") continue;
      const nom = String(m.nom || "Marché local").replace(/\s+/g, " ").trim();
      const horaires = String(m.horaires || "Horaires à consulter sur place")
        .replace(/\s+/g, " ")
        .trim();
      const lieu = String(m.lieu || "Centre-bourg").replace(/\s+/g, " ").trim();

      const key = `${normalizeKeyPart(nom)}|${normalizeKeyPart(horaires)}|${normalizeKeyPart(lieu)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      merged.push({ nom, horaires, lieu });
    }
  }

  return merged;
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

function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    try {
      const parsed = JSON.parse(trimmed);
      return extractSiteWeb(parsed);
    } catch {
      return "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const candidate = extractSiteWeb(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof raw === "object" && typeof raw.valeur === "string") {
    const val = raw.valeur.trim();
    return val.startsWith("http://") || val.startsWith("https://") ? val : "";
  }
  return "";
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

async function loadPreviousMarchesByInsee() {
  const map = new Map();
  try {
    const existingRaw = await fs.readFile(OUTPUT_PATH, "utf-8");
    const existing = JSON.parse(existingRaw);
    for (const c of existing.communes || []) {
      if (c.insee && Array.isArray(c.marches) && c.marches.length > 0) {
        map.set(c.insee, c.marches);
      }
    }
  } catch {
    // Aucun fichier précédent
  }
  return map;
}

async function loadReferenceMarchesByInsee() {
  const map = new Map();
  try {
    const raw = await fs.readFile(REFERENCE_MARCHES_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    for (const [insee, entry] of Object.entries(parsed || {})) {
      const list = Array.isArray(entry) ? entry : entry?.marches;
      if (Array.isArray(list) && list.length > 0) {
        map.set(String(insee), list);
      }
    }
    console.log(`Socle de référence chargé pour ${map.size} communes.`);
  } catch {
    // Fichier de référence optionnel non présent
  }
  return map;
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

  while (offset < total && offset < 3000) {
    const where = encodeURIComponent('startswith(code_insee_commune, "80")');
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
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

      let pivotType = "";
      try {
        const pivots = typeof r.pivot === "string" ? JSON.parse(r.pivot) : r.pivot;
        if (Array.isArray(pivots) && pivots[0]?.type_service_local) {
          pivotType = pivots[0].type_service_local;
        } else if (pivots && typeof pivots === "object" && pivots.type_service_local) {
          pivotType = pivots.type_service_local;
        }
      } catch {
        pivotType = "";
      }

      const item = {
        categorie: normalizeServiceCategory(pivotType),
        nom: r.nom || "Service public",
        adresse: adresseTexte,
        telephone,
        siteWeb: extractSiteWeb(r.site_internet),
      };

      if (!servicesByInsee.has(insee)) servicesByInsee.set(insee, []);
      servicesByInsee.get(insee).push(item);
    }

    offset += limit;
  }

  console.log(`Services publics récupérés pour ${servicesByInsee.size} communes.`);
  return servicesByInsee;
}

async function fetchMarchesDynamiques80() {
  const query = `
    [out:json][timeout:30];
    (
      node["amenity"="marketplace"](49.55,1.35,50.40,3.25);
      way["amenity"="marketplace"](49.55,1.35,50.40,3.25);
      relation["amenity"="marketplace"](49.55,1.35,50.40,3.25);
    );
    out center tags;
  `;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        console.warn(`Overpass ${endpoint} -> HTTP ${res.status}`);
        continue;
      }

      const json = await res.json();
      const elements = (json.elements || [])
        .map((el) => {
          const lat = el.lat ?? el.center?.lat;
          const lon = el.lon ?? el.center?.lon;
          if (!lat || !lon) return null;
          return {
            nom: el.tags?.name || "Marché local",
            horaires: formatOpeningHoursFr(el.tags?.opening_hours),
            lieu:
              el.tags?.["addr:street"] ||
              el.tags?.["addr:place"] ||
              el.tags?.["addr:city"] ||
              "Centre-bourg",
            lat,
            lon,
          };
        })
        .filter(Boolean);

      if (elements.length > 0) {
        console.log(`Marchés récupérés dynamiquement via ${endpoint} : ${elements.length}`);
        return elements;
      }
    } catch (err) {
      console.warn(`Échec Overpass ${endpoint}:`, err instanceof Error ? err.message : err);
    }
  }

  console.warn("Aucun marché retourné par Overpass sur ce cycle : conservation du cache précédent.");
  return null;
}

async function main() {
  console.log("Mise à jour dynamique des données territoriales de la Somme (80)...");
  const [rawCommunes, servicesByInsee, marchesOSM, previousMarches, referenceMarches] =
    await Promise.all([
      fetchCommunes80(),
      fetchServicesPublics80(),
      fetchMarchesDynamiques80(),
      loadPreviousMarchesByInsee(),
      loadReferenceMarchesByInsee(),
    ]);

  const communes = rawCommunes
    .map((c) => {
      const lon = c.centre?.coordinates?.[0] ?? 2.3;
      const lat = c.centre?.coordinates?.[1] ?? 49.9;
      const cp = c.codesPostaux?.[0] || "80000";
      const fetchedServices = (servicesByInsee.get(c.code) || []).slice(0, 12);

      const services =
        fetchedServices.length > 0
          ? fetchedServices
          : [
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${cp} ${c.nom}`,
                telephone: "",
                siteWeb: `https://lannuaire.service-public.fr/hauts-de-france/somme/mairie-${c.code}-01`,
              },
            ];

      const osmForCommune =
        marchesOSM !== null
          ? marchesOSM
              .filter((m) => distanceKm(lat, lon, m.lat, m.lon) <= 4.5)
              .map(({ nom, horaires, lieu }) => ({ nom, horaires, lieu }))
          : [];

      const marches = mergeMarches(
        referenceMarches.get(c.code),
        osmForCommune,
        previousMarches.get(c.code)
      );

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: cp,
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
