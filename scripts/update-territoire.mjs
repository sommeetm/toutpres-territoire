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
  if (p.includes("decheter") || p.includes("déchèter") || p.includes("recycling")) {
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
    if (typeof entry === "object") {
      const jourDebut = entry.jour_debut || entry.nom_jour || entry.jour || entry.day || "";
      const jourFin = entry.jour_fin && entry.jour_fin !== jourDebut ? `au ${entry.jour_fin}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1 =
        entry.heures ||
        entry.horaires ||
        [
          entry.valeur_heure_debut_1 && entry.valeur_heure_fin_1
            ? `${entry.valeur_heure_debut_1} - ${entry.valeur_heure_fin_1}`
            : entry.debut_1 && entry.fin_1
              ? `${entry.debut_1} - ${entry.fin_1}`
              : "",
          entry.valeur_heure_debut_2 && entry.valeur_heure_fin_2
            ? `${entry.valeur_heure_debut_2} - ${entry.valeur_heure_fin_2}`
            : entry.debut_2 && entry.fin_2
              ? `${entry.debut_2} - ${entry.fin_2}`
              : "",
        ]
          .filter(Boolean)
          .join(" / ");

      const txt = [jour, h1].filter(Boolean).join(" : ").replace(/\s+/g, " ").trim();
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

  while (offset < total && offset < 4000) {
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

      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);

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

  console.log(`Services publics récupérés pour ${servicesByInsee.size} communes.`);
  return servicesByInsee;
}

async function fetchDecheteries80(communesList) {
  const decheteriesByInsee = new Map();

  const datasetUrls = [
    "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/lieux-de-collecte-dechets-menagers/records?where=startswith(code_postal%2C%2280%22)&limit=100",
    "https://tabular-api.data.gouv.fr/api/resources/dechetteries-france/data/?page_size=200",
  ];

  for (const url of datasetUrls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);

      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "ToutPres-Territoire-Somme/1.0",
        },
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!res.ok) {
        console.warn(`Source déchèteries (${url}) HTTP ${res.status}`);
        continue;
      }

      const json = await res.json();
      const rows = Array.isArray(json.results)
        ? json.results
        : Array.isArray(json.data)
          ? json.data
          : [];

      if (rows.length === 0) continue;

      let countAdded = 0;

      for (const r of rows) {
        const cp = String(r.code_postal || r.cp || "").trim();
        if (cp && !cp.startsWith("80")) continue;

        const nomRaw = String(
          r.nom || r.nom_decheterie || r.libelle || r.enseigne || ""
        ).trim();
        const typeRaw = String(r.type || r.categorie || r.nature || "").toLowerCase();

        const isDecheterie =
          nomRaw.toLowerCase().includes("déchet") ||
          nomRaw.toLowerCase().includes("dechet") ||
          typeRaw.includes("déchet") ||
          typeRaw.includes("dechet");

        if (!isDecheterie && !nomRaw) continue;

        const lat = Number(r.lat ?? r.latitude ?? r.geom?.lat ?? r.coordonnees?.lat);
        const lon = Number(r.lon ?? r.longitude ?? r.geom?.lon ?? r.coordonnees?.lon);

        let targetCommune = null;
        const inseeRaw = String(r.code_insee || r.insee || "").trim();
        if (inseeRaw) {
          targetCommune = communesList.find((c) => c.code === inseeRaw) || null;
        }

        if (!targetCommune && Number.isFinite(lat) && Number.isFinite(lon)) {
          let minDist = Infinity;
          for (const c of communesList) {
            const d = distanceKm(lat, lon, c.lat, c.lon);
            if (d < minDist) {
              minDist = d;
              targetCommune = c;
            }
          }
          if (minDist > 25) targetCommune = null;
        }

        if (!targetCommune && cp) {
          targetCommune = communesList.find((c) => c.codePostal === cp) || null;
        }

        if (!targetCommune) continue;

        const nom = nomRaw || `Déchèterie — ${targetCommune.nom}`;
        const adresse = String(
          r.adresse ||
            [r.voie, cp || targetCommune.codePostal, r.commune || targetCommune.nom]
              .filter(Boolean)
              .join(" ")
        ).trim();

        const horaires = extractHoraires(r.horaires || r.opening_hours || r.plage_ouverture);

        const item = {
          categorie: "Déchèterie",
          nom,
          adresse,
          telephone: formatPhoneFr(r.telephone || r.tel || ""),
          siteWeb: extractSiteWeb(r.site_web || r.url || r.website || ""),
          horaires,
        };

        if (!decheteriesByInsee.has(targetCommune.code)) {
          decheteriesByInsee.set(targetCommune.code, []);
        }
        decheteriesByInsee.get(targetCommune.code).push(item);
        countAdded++;
      }

      if (countAdded > 0) {
        console.log(
          `Déchèteries ajoutées : ${countAdded} sur ${decheteriesByInsee.size} communes.`
        );
        return decheteriesByInsee;
      }
    } catch (err) {
      console.warn(`Erreur source déchèteries (${url}) : ${err.message}`);
    }
  }

  console.warn("Aucune source externe de déchèteries disponible sur ce run.");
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
                siteWeb: `https://lannuaire.service-public.fr/hauts-de-france/somme/mairie-${c.code}-01`,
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
