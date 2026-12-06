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

function normalizeServiceCategory(pivot, nom = "") {
  const p = `${pivot || ""} ${nom || ""}`.toLowerCase();
  if (p.includes("decheter") || p.includes("déchèter")) return "Déchèterie";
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
    p.includes("urgence")
  ) {
    return "Santé & urgences";
  }
  if (p.includes("office_tourisme") || p.includes("syndicat_initiative")) {
    return "Tourisme & accueil";
  }
  if (p.includes("bibliotheque") || p.includes("mediatheque")) {
    return "Bibliothèque & culture";
  }
  return "Service public";
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = String(val).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(val).trim();
  const hh = m[1].padStart(2, "0");
  const mm = m[2];
  return mm === "00" ? `${hh}h00` : `${hh}h${mm}`;
}

function extractHoraires(raw) {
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
      const jourRaw =
        entry.jour_debut ||
        entry.nom_jour ||
        entry.jour ||
        entry.jours ||
        entry.jour_semaine ||
        entry.libelle_jour ||
        entry.libelle ||
        entry.day ||
        "";

      const jourDebut = Array.isArray(jourRaw) ? jourRaw.join(", ") : String(jourRaw || "").trim();
      const jourFinRaw = entry.jour_fin ? String(entry.jour_fin).trim() : "";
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

  return out;
}

async function readExistingDecheteriesByInsee() {
  const fallback = new Map();
  try {
    const raw = await fs.readFile(OUTPUT_PATH, "utf-8");
    const json = JSON.parse(raw);
    for (const c of json.communes || []) {
      if (!c?.insee || !Array.isArray(c.services)) continue;
      const dechs = c.services.filter((s) => s?.categorie === "Déchèterie");
      if (dechs.length > 0) {
        fallback.set(c.insee, dechs);
      }
    }
  } catch {
    // Pas de fichier existant ou JSON non encore généré
  }
  return fallback;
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
  const limit = 100;
  let offset = 0;
  let total = Infinity;

  while (offset < total && offset < 4000) {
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

      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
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
    `Services publics récupérés pour ${servicesByInsee.size} communes (dont ${servicesWithHoraires} avec horaires).`
  );
  return servicesByInsee;
}

async function fetchDecheteries80(communesList) {
  const decheteriesByInsee = new Map();
  const query = `[out:json][timeout:20];(node["amenity"="recycling"]["recycling_type"="centre"](49.60,1.35,50.40,3.20);way["amenity"="recycling"]["recycling_type"="centre"](49.60,1.35,50.40,3.20););out center tags;`;

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "*/*",
          "User-Agent": "toutpres-territoire/1.0",
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        console.warn(`Overpass (${endpoint}) HTTP ${res.status}`);
        continue;
      }

      const json = await res.json();
      const elements = Array.isArray(json.elements) ? json.elements : [];
      let count = 0;

      for (const el of elements) {
        const tags = el.tags || {};
        const lat = el.lat ?? el.center?.lat;
        const lon = el.lon ?? el.center?.lon;
        if (typeof lat !== "number" || typeof lon !== "number") continue;

        let nearest = null;
        let minDist = Infinity;
        for (const c of communesList) {
          const d = distanceKm(lat, lon, c.lat, c.lon);
          if (d < minDist) {
            minDist = d;
            nearest = c;
          }
        }
        if (!nearest || minDist > 20) continue;

        const nom = tags.name || `Déchèterie — ${nearest.nom}`;
        const rue = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
        const cpVille = [tags["addr:postcode"] || nearest.codePostal, tags["addr:city"] || nearest.nom]
          .filter(Boolean)
          .join(" ");
        const adresse = [rue, cpVille].filter(Boolean).join(", ");

        if (!decheteriesByInsee.has(nearest.code)) decheteriesByInsee.set(nearest.code, []);
        decheteriesByInsee.get(nearest.code).push({
          categorie: "Déchèterie",
          nom,
          adresse,
          telephone: tags.phone || tags["contact:phone"] || "",
          siteWeb: extractSiteWeb(tags.website || tags["contact:website"]),
          horaires: extractHoraires(tags.opening_hours),
        });
        count++;
      }

      if (count > 0) {
        console.log(`Déchèteries récupérées en direct : ${count} sur ${decheteriesByInsee.size} communes.`);
        return decheteriesByInsee;
      }
    } catch (err) {
      console.warn(`Overpass (${endpoint}) indisponible : ${err.message}`);
    }
  }

  const cached = await readExistingDecheteriesByInsee();
  if (cached.size > 0) {
    console.log(`Repli sur les déchèteries déjà enregistrées (${cached.size} communes).`);
    return cached;
  }

  return decheteriesByInsee;
}

async function main() {
  console.log("Mise à jour des données territoriales de la Somme (80)...");
  const rawCommunes = await fetchCommunes80();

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

  const [servicesByInsee, decheteriesByInsee] = await Promise.all([
    fetchServicesPublics80(),
    fetchDecheteries80(communesBase),
  ]);

  const communes = communesBase
    .map((c) => {
      const mergedRaw = [
        ...(decheteriesByInsee.get(c.code) || []),
        ...(servicesByInsee.get(c.code) || []),
      ];

      const cleanedServices = cleanServicesList(mergedRaw).slice(0, 15);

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
