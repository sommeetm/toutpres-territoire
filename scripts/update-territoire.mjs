import fs from "node:fs/promises";
import path from "node:path";

const OUTPUT_PATH = path.join(process.cwd(), "public", "data", "territoire-somme.json");

function slugify(str) {
  return String(str || "")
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

function formatPhoneFr(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  let national = digits;
  if (digits.startsWith("33") && digits.length === 11) {
    national = "0" + digits.slice(2);
  }
  if (national.length === 10) {
    return national.match(/.{1,2}/g).join(" ");
  }
  return String(raw).replace(/\s+/g, " ").trim();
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
  const p = String(pivot || "").toLowerCase();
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

function cleanServicesList(services) {
  const seen = new Set();
  const out = [];

  for (const s of services || []) {
    if (!s || typeof s !== "object") continue;
    const categorie = String(s.categorie || "Service public").replace(/\s+/g, " ").trim();
    const nom = String(s.nom || "Service public").replace(/\s+/g, " ").trim();
    const adresse = String(s.adresse || "").replace(/\s+/g, " ").trim();
    const telephone = formatPhoneFr(s.telephone);
    const siteWeb = String(s.siteWeb || "").trim();

    const key = `${normalizeKeyPart(categorie)}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({ categorie, nom, adresse, telephone, siteWeb });
  }

  return out;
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

async function main() {
  console.log("Mise à jour des services publics dans les communes de la Somme (80)...");
  const [rawCommunes, servicesByInsee] = await Promise.all([
    fetchCommunes80(),
    fetchServicesPublics80(),
  ]);

  const communes = rawCommunes
    .map((c) => {
      const lon = c.centre?.coordinates?.[0] ?? 2.3;
      const lat = c.centre?.coordinates?.[1] ?? 49.9;
      const cp = c.codesPostaux?.[0] || "80000";

      const rawServices = servicesByInsee.get(c.code) || [];
      const cleanedServices = cleanServicesList(rawServices).slice(0, 12);

      const services =
        cleanedServices.length > 0
          ? cleanedServices
          : cleanServicesList([
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${cp} ${c.nom}`,
                telephone: "",
                siteWeb: `https://lannuaire.service-public.fr/hauts-de-france/somme/mairie-${c.code}-01`,
              },
            ]);

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: cp,
        population: c.population || 0,
        secteur: getSecteurFromCoords(lat, lon),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        marches: [],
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
