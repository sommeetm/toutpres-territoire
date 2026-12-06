import fs from "node:fs/promises";
import path from "node:path";

const OUTPUT_PATH = path.join(process.cwd(), "public", "data", "territoire-somme.json");

// Datasets publics / data.gouv.fr / OpenDataSoft (interrogés dynamiquement avec repli non-bloquant)
const EXTERNAL_SERVICE_FEEDS = [
  // Déchèteries / points de collecte (OpenDataSoft / data.economie.gouv.fr)
  {
    url: "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/lieux-de-collecte-dechets-menagers/records?where=startswith(code_postal%2C%2280%22)&limit=100",
    defaultCategorie: "Déchèterie",
  },
  // Équipements de santé & proximité (API ODS / santé / équipements publics)
  {
    url: "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/finess-etablissements/records?where=startswith(departement%2C%2280%22)&limit=100",
    defaultCategorie: "Santé & urgences",
  },
];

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

function normalizeServiceCategory(pivot, nom = "", fallbackCat = "Service public") {
  const p = `${pivot || ""} ${nom || ""}`.toLowerCase();
  if (p.includes("decheter") || p.includes("déchèter") || p.includes("recycl")) {
    return "Déchèterie";
  }
  if (p.includes("mairie")) return "Mairie & démarches";
  if (p.includes("france_services") || p.includes("france services") || p.includes("msap")) {
    return "France Services";
  }
  if (p.includes("gendarmerie") || p.includes("commissariat") || p.includes("police")) {
    return "Gendarmerie & police";
  }
  if (p.includes("poste") || p.includes("courrier")) return "La Poste";
  if (
    p.includes("hopital") ||
    p.includes("hôpital") ||
    p.includes("clinique") ||
    p.includes("sante") ||
    p.includes("santé") ||
    p.includes("urgence") ||
    p.includes("medical") ||
    p.includes("médical") ||
    p.includes("pharmacie")
  ) {
    return "Santé & urgences";
  }
  if (p.includes("office_tourisme") || p.includes("syndicat_initiative") || p.includes("tourisme")) {
    return "Tourisme & accueil";
  }
  if (p.includes("bibliotheque") || p.includes("mediatheque") || p.includes("culture")) {
    return "Bibliothèque & culture";
  }
  return fallbackCat || "Service public";
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = String(val).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(val).trim();
  const hh = m[1].padStart(2, "0");
  const mm = m[2];
  return mm === "00" ? `${hh}h00` : `${hh}h${mm}`;
}

function extractHoraires(raw, debugOnce = false) {
  if (!raw) return [];

  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return trimmed
        .split(/\n|;|\|/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
    }
  }

  if (debugOnce) {
    console.log("Exemple brut plage_ouverture :", JSON.stringify(parsed).slice(0, 500));
  }

  const lines = [];

  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const clean = entry.replace(/\s+/g, " ").trim();
      if (clean) lines.push(clean);
      return;
    }
    if (Array.isArray(entry)) {
      for (const sub of entry) pushEntry(sub);
      return;
    }
    if (typeof entry === "object") {
      const keys = Object.keys(entry);
      const dayKey = keys.find((k) =>
        [
          "jour_debut",
          "nom_jour",
          "jour",
          "jours",
          "jour_semaine",
          "libelle_jour",
          "day",
          "libelle",
        ].includes(k.toLowerCase())
      );
      const dayEndKey = keys.find((k) => k.toLowerCase() === "jour_fin");

      const jourDebutRaw = dayKey ? entry[dayKey] : "";
      const jourDebut = Array.isArray(jourDebutRaw)
        ? jourDebutRaw.join(", ")
        : String(jourDebutRaw || "").trim();

      const jourFinRaw = dayEndKey ? String(entry[dayEndKey] || "").trim() : "";
      const jourFin = jourFinRaw && jourFinRaw !== jourDebut ? `au ${jourFinRaw}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1Debut = formatHeureCourte(
        entry.valeur_heure_debut_1 ?? entry.heure_debut_1 ?? entry.debut_1
      );
      const h1Fin = formatHeureCourte(
        entry.valeur_heure_fin_1 ?? entry.heure_fin_1 ?? entry.fin_1
      );
      const h2Debut = formatHeureCourte(
        entry.valeur_heure_debut_2 ?? entry.heure_debut_2 ?? entry.debut_2
      );
      const h2Fin = formatHeureCourte(
        entry.valeur_heure_fin_2 ?? entry.heure_fin_2 ?? entry.fin_2
      );

      const plage1 = h1Debut && h1Fin ? `${h1Debut} - ${h1Fin}` : "";
      const plage2 = h2Debut && h2Fin ? `${h2Debut} - ${h2Fin}` : "";
      const heuresCalc = [plage1, plage2].filter(Boolean).join(" / ");

      const heures =
        heuresCalc ||
        (typeof entry.heures === "string" ? entry.heures.trim() : "") ||
        (typeof entry.horaires === "string" ? entry.horaires.trim() : "");

      const txt = [jour, heures].filter(Boolean).join(" : ").replace(/\s+/g, " ").trim();
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      pushEntry(item);
    }
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 10);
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

function cleanServicesList(services, maxItems = 25) {
  const seen = new Set();
  const out = [];

  for (const s of services || []) {
    if (!s || typeof s !== "object") continue;
    const categorie = String(s.categorie || "Service public").replace(/\s+/g, " ").trim();
    const nom = String(s.nom || "Service public").replace(/\s+/g, " ").trim();
    const adresse = String(s.adresse || "").replace(/\s+/g, " ").trim();
    const telephone = formatPhoneFr(s.telephone);
    const siteWeb = String(s.siteWeb || "").trim();
    const horaires = Array.isArray(s.horaires)
      ? s.horaires.map((h) => String(h || "").replace(/\s+/g, " ").trim()).filter(Boolean)
      : [];

    const key = `${normalizeKeyPart(categorie)}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const item = { categorie, nom, adresse, telephone, siteWeb };
    if (horaires.length > 0) {
      item.horaires = horaires;
    }
    out.push(item);
  }

  return out.slice(0, maxItems);
}

async function readExistingServicesByInsee() {
  const existing = new Map();
  try {
    const raw = await fs.readFile(OUTPUT_PATH, "utf-8");
    const json = JSON.parse(raw);
    for (const c of json.communes || []) {
      if (!c?.insee || !Array.isArray(c.services)) continue;
      existing.set(c.insee, c.services);
    }
  } catch {
    // Pas de fichier existant
  }
  return existing;
}

async function fetchCommunes80() {
  const url =
    "https://geo.api.gouv.fr/departements/80/communes?fields=nom,code,codesPostaux,population,centre&format=json";
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Erreur geo.api.gouv.fr: ${res.status}`);
  return res.json();
}

async function fetchServicesPublics80() {
  const servicesByInsee = new Map();
  let servicesWithHoraires = 0;
  let loggedSample = false;
  const limit = 100;
  let offset = 0;
  let total = Infinity;

  while (offset < total && offset < 5000) {
    const where = encodeURIComponent('startswith(code_insee_commune, "80")');
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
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

      const rawHoraires = r.plage_ouverture ?? r.ouverture;
      const shouldDebug = !loggedSample && Boolean(rawHoraires);
      const horaires = extractHoraires(rawHoraires, shouldDebug);
      if (shouldDebug && horaires.length > 0) {
        loggedSample = true;
      }
      if (horaires.length > 0) servicesWithHoraires++;

      const item = {
        categorie: normalizeServiceCategory(pivotType, r.nom),
        nom: r.nom || "Service public",
        adresse: adresseTexte,
        telephone,
        siteWeb: extractSiteWeb(r.site_internet),
        horaires,
      };

      if (!servicesByInsee.has(insee)) servicesByInsee.set(insee, []);
      servicesByInsee.get(insee).push(item);
    }

    offset += limit;
  }

  console.log(
    `Annuaire service-public : ${servicesByInsee.size} communes (dont ${servicesWithHoraires} services avec horaires).`
  );
  return servicesByInsee;
}

async function fetchExternalFeeds80(communesList) {
  const extraByInsee = new Map();
  let totalAdded = 0;

  for (const feed of EXTERNAL_SERVICE_FEEDS) {
    try {
      const res = await fetch(feed.url, {
        headers: { Accept: "application/json", "User-Agent": "toutpres-territoire/1.0" },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        console.warn(`Flux externe (${feed.defaultCategorie}) HTTP ${res.status}`);
        continue;
      }

      const json = await res.json();
      const rows = Array.isArray(json.results) ? json.results : [];
      let feedAdded = 0;

      for (const r of rows) {
        const nom = String(
          r.nom || r.rs || r.raison_sociale || r.nom_etablissement || r.libelle || ""
        ).trim();
        if (!nom) continue;

        const cp = String(r.code_postal || r.cp || "").trim();
        const inseeRaw = String(r.code_insee || r.insee || r.code_commune || "").trim();
        const lat = Number(r.lat ?? r.latitude ?? r.geom?.lat ?? r.coordonnees?.lat);
        const lon = Number(r.lon ?? r.longitude ?? r.geom?.lon ?? r.coordonnees?.lon);

        let target = null;
        if (inseeRaw) {
          target = communesList.find((c) => c.code === inseeRaw) || null;
        }
        if (!target && Number.isFinite(lat) && Number.isFinite(lon)) {
          let bestDist = Infinity;
          for (const c of communesList) {
            const d = distanceKm(lat, lon, c.lat, c.lon);
            if (d < bestDist) {
              bestDist = d;
              target = c;
            }
          }
          if (bestDist > 20) target = null;
        }
        if (!target && cp) {
          target = communesList.find((c) => c.codePostal === cp) || null;
        }
        if (!target) continue;

        const adresse = String(
          r.adresse ||
            [r.num_voie, r.voie, r.adresse_1, cp || target.codePostal, r.commune || target.nom]
              .filter(Boolean)
              .join(" ")
        ).trim();

        const item = {
          categorie: normalizeServiceCategory(r.type || r.categorie || "", nom, feed.defaultCategorie),
          nom,
          adresse,
          telephone: formatPhoneFr(r.telephone || r.tel || ""),
          siteWeb: extractSiteWeb(r.site_web || r.url || r.website || ""),
          horaires: extractHoraires(r.horaires || r.plage_ouverture || r.opening_hours),
        };

        if (!extraByInsee.has(target.code)) extraByInsee.set(target.code, []);
        extraByInsee.get(target.code).push(item);
        feedAdded++;
      }

      totalAdded += feedAdded;
      console.log(`Flux (${feed.defaultCategorie}) : ${feedAdded} services ajoutés.`);
    } catch (err) {
      console.warn(`Flux externe (${feed.defaultCategorie}) ignoré : ${err.message}`);
    }
  }

  console.log(`Total services complémentaires : ${totalAdded} sur ${extraByInsee.size} communes.`);
  return extraByInsee;
}

async function main() {
  console.log("Mise à jour des données territoriales de la Somme (80)...");
  const [rawCommunes, existingByInsee] = await Promise.all([
    fetchCommunes80(),
    readExistingServicesByInsee(),
  ]);

  const communesBase = rawCommunes.map((c) => {
    const lon = c.centre?.coordinates?.[0] ?? 2.3;
    const lat = c.centre?.coordinates?.[1] ?? 49.9;
    const cp = c.codesPostaux?.[0] || "80000";
    return {
      code: c.code,
      nom: c.nom,
      codePostal: cp,
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  const [servicesByInsee, extraByInsee] = await Promise.all([
    fetchServicesPublics80(),
    fetchExternalFeeds80(communesBase),
  ]);

  const communes = communesBase
    .map((c) => {
      const prevServices = existingByInsee.get(c.code) || [];
      const mergedRaw = [
        ...(extraByInsee.get(c.code) || []),
        ...(servicesByInsee.get(c.code) || []),
        ...prevServices,
      ];

      // On préserve les horaires déjà connus si un nouveau fetch n'en renvoie pas pour le même service
      const prevHorairesByKey = new Map();
      for (const ps of prevServices) {
        if (Array.isArray(ps?.horaires) && ps.horaires.length > 0) {
          const k = `${normalizeKeyPart(ps.categorie)}|${normalizeKeyPart(ps.nom)}`;
          prevHorairesByKey.set(k, ps.horaires);
        }
      }

      const enrichedRaw = mergedRaw.map((s) => {
        if (Array.isArray(s.horaires) && s.horaires.length > 0) return s;
        const k = `${normalizeKeyPart(s.categorie)}|${normalizeKeyPart(s.nom)}`;
        const fallbackH = prevHorairesByKey.get(k);
        return fallbackH ? { ...s, horaires: fallbackH } : s;
      });

      const cleanedServices = cleanServicesList(enrichedRaw, 25);

      const services =
        cleanedServices.length > 0
          ? cleanedServices
          : cleanServicesList([
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${c.codePostal} ${c.nom}`,
                telephone: "",
                siteWeb: `https://lannuaire.service-public.gouv.fr/hauts-de-france/somme/mairie-${c.code}-01`,
              },
            ]);

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: c.codePostal,
        population: c.population,
        secteur: getSecteurFromCoords(c.lat, c.lon),
        lat: c.lat,
        lon: c.lon,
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
