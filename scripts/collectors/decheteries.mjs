import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const RAW_DECHETERIES_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "decheteries-somme-raw.json"
);

const AMIENS_INSEE = "80021";
const AMIENS_SECTORS = ["nord", "sud", "est", "ouest"];
const MAX_NEARBY_RADIUS_KM = 30;
const MAX_NEARBY_SITES_PER_COMMUNE = 6;

function distanceKm(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Infinity;
  }
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function detectAmiensSector(name) {
  const norm = ` ${normalizeKeyPart(name || "")} `;
  for (const sector of AMIENS_SECTORS) {
    if (norm.includes(` ${sector} `)) {
      return sector;
    }
  }
  return null;
}

function selectAmiensFourDecheteries(candidates, amiensCommune) {
  const bySector = new Map();
  const others = [];

  for (const site of candidates) {
    const sector = detectAmiensSector(site.nom);
    if (sector && !bySector.has(sector)) {
      bySector.set(sector, site);
    } else {
      others.push(site);
    }
  }

  const picked = [];
  for (const sector of AMIENS_SECTORS) {
    if (bySector.has(sector)) {
      picked.push(bySector.get(sector));
    }
  }

  others.sort(
    (a, b) =>
      distanceKm(amiensCommune.lat, amiensCommune.lon, a.latitude, a.longitude) -
      distanceKm(amiensCommune.lat, amiensCommune.lon, b.latitude, b.longitude)
  );
  for (const site of others) {
    if (picked.length >= 4) break;
    if (!picked.includes(site)) {
      picked.push(site);
    }
  }

  return picked.slice(0, 4);
}

async function readPreExtractedDecheteries() {
  try {
    const raw = await fs.readFile(RAW_DECHETERIES_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.decheteries) ? parsed.decheteries : [];
  } catch {
    return [];
  }
}

export async function collectDecheteries(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const rawSites = await readPreExtractedDecheteries();
  const normalizedSites = [];

  for (const raw of rawSites) {
    const origine = cleanText(raw.origine_dechet || "").toUpperCase();
    if (origine === "PRO") continue;

    const inseeSite = cleanText(raw.code_insee || "");
    const communeSite =
      communesByCode.get(inseeSite) ||
      communesBase.find(
        (c) => normalizeKeyPart(c.nom) === normalizeKeyPart(raw.ville || "")
      );
    if (!communeSite) continue;

    let nom = cleanText(raw.nom || "") || `Déchèterie de ${communeSite.nom}`;
    const isAmiensSite = communeSite.code === AMIENS_INSEE;
    const sector = isAmiensSite ? detectAmiensSector(nom) : null;
    if (isAmiensSite && sector) {
      const label = sector.charAt(0).toUpperCase() + sector.slice(1);
      if (!normalizeKeyPart(nom).includes(`amiens ${sector}`)) {
        nom = `Déchèterie Amiens ${label}`;
      }
    }

    const cp = isAmiensSite
      ? cleanText(raw.code_postal || "") || "80000"
      : cleanText(raw.code_postal || "") || communeSite.codePostal;
    const villeAffichee = isAmiensSite ? "Amiens" : communeSite.nom;
    const voie = cleanText(
      [raw.adresse_1, raw.adresse_2].filter(Boolean).join(", ")
    );
    const adresseInitiale = cleanText(
      [voie, cp, villeAffichee].filter(Boolean).join(", ")
    );

    let lat = typeof raw.latitude === "number" ? raw.latitude : null;
    let lon = typeof raw.longitude === "number" ? raw.longitude : null;
    let adresseFinale = adresseInitiale || `${cp} ${villeAffichee}`;

    if (voie) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: adresseFinale,
          codeInsee: communeSite.code,
          codePostalFallback: cp,
        });
        if (
          banCheck.adresseNormalisee &&
          (!banCheck.codeInsee || banCheck.codeInsee === communeSite.code)
        ) {
          adresseFinale = banCheck.adresseNormalisee;
        }
        if (lat === null && typeof banCheck.latitude === "number") {
          lat = banCheck.latitude;
        }
        if (lon === null && typeof banCheck.longitude === "number") {
          lon = banCheck.longitude;
        }
      } catch {
        // Conserver l'adresse et les coordonnées SINOE officielles
      }
    }

    const cService = cleanText(raw.c_service || "");
    const epciCode = communeSite.epciCode || communeSite.epci?.code || null;
    const epciNom = communeSite.epciNom || communeSite.epci?.nom || null;
    const gestionnaire =
      cleanText(raw.acteur_nom || "") ||
      epciNom ||
      `Commune de ${communeSite.nom}`;

    normalizedSites.push({
      cService,
      nom,
      communeSite,
      epciCode,
      epciNom,
      codePostal: cp,
      adresse: adresseFinale,
      telephone: formatPhoneFr(raw.telephone || "") || null,
      gestionnaire,
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
      annee: raw.annee || null,
    });
  }

  const sitesByEpci = new Map();
  for (const site of normalizedSites) {
    if (!site.epciCode) continue;
    const list = sitesByEpci.get(site.epciCode) || [];
    list.push(site);
    sitesByEpci.set(site.epciCode, list);
  }

  const byInsee = new Map();
  let totalFiches = 0;

  for (const commune of communesBase) {
    const epciCode = commune.epciCode || commune.epci?.code || null;
    let candidates = [];
    const seenSiteKeys = new Set();

    const siteKey = (s) =>
      `${s.cService || slugify(s.nom)}|${s.communeSite.code}`;

    if (commune.code === AMIENS_INSEE) {
      const amiensDirectOrEpci = normalizedSites.filter(
        (s) => s.communeSite.code === AMIENS_INSEE || s.epciCode === epciCode
      );
      candidates = selectAmiensFourDecheteries(amiensDirectOrEpci, commune);
      for (const s of candidates) seenSiteKeys.add(siteKey(s));
    } else {
      // 1. Sites de l'EPCI de la commune (dont les sites implantés sur la commune)
      const epciSites = epciCode ? [...(sitesByEpci.get(epciCode) || [])] : [];
      for (const s of epciSites) {
        const k = siteKey(s);
        if (!seenSiteKeys.has(k)) {
          seenSiteKeys.add(k);
          candidates.push(s);
        }
      }

      // 2. Compléter avec les déchèteries voisines dans un rayon de 30 km
      const nearbySites = normalizedSites
        .filter((s) => !seenSiteKeys.has(siteKey(s)))
        .map((s) => ({
          site: s,
          dist: distanceKm(commune.lat, commune.lon, s.latitude, s.longitude),
        }))
        .filter(
          ({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM
        )
        .sort((a, b) => a.dist - b.dist)
        .slice(0, MAX_NEARBY_SITES_PER_COMMUNE);

      for (const { site } of nearbySites) {
        const k = siteKey(site);
        if (!seenSiteKeys.has(k)) {
          seenSiteKeys.add(k);
          candidates.push(site);
        }
      }
    }

    if (candidates.length === 0) continue;

    if (commune.code !== AMIENS_INSEE) {
      candidates.sort(
        (a, b) =>
          distanceKm(commune.lat, commune.lon, a.latitude, a.longitude) -
          distanceKm(commune.lat, commune.lon, b.latitude, b.longitude)
      );
    }

    const fichesCommune = candidates.map((site) => {
      const isLocal =
        commune.code === AMIENS_INSEE || site.communeSite.code === commune.code;
      const sameEpci =
        !isLocal && Boolean(epciCode && site.epciCode === epciCode);
      const rawDist = isLocal
        ? 0
        : distanceKm(commune.lat, commune.lon, site.latitude, site.longitude);
      const roundedDist = Number.isFinite(rawDist)
        ? Math.round(rawDist * 10) / 10
        : null;

      const baseSlug = site.cService || slugify(site.nom);
      const id = isLocal
        ? `sinoe-${baseSlug}-${commune.code}`
        : `sinoe-prox-${commune.code}-${baseSlug}-${site.communeSite.code}`;

      const motif = isLocal
        ? `Déchèterie implantée sur ${commune.nom} (ADEME SINOE®)`
        : sameEpci
          ? `Déchèterie intercommunale (${site.epciNom || site.gestionnaire}) implantée à ${site.communeSite.nom}${typeof roundedDist === "number" ? ` (${roundedDist} km)` : ""}`
          : `Déchèterie de proximité implantée à ${site.communeSite.nom}${typeof roundedDist === "number" ? ` (${roundedDist} km)` : ""}`;

      return {
        id,
        idService: isLocal
          ? site.cService
            ? `sinoe:${site.cService}`
            : id
          : id,
        categorie: "Déchèterie",
        categorieAffichage: "Déchèterie",
        type: "decheterie",
        nom: site.nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: site.codePostal,
        adresse: site.adresse,
        implantationCommuneInsee: isLocal ? commune.code : site.communeSite.code,
        implantationCommuneNom: isLocal ? commune.nom : site.communeSite.nom,
        communeStrict: isLocal,
        distanceKm: roundedDist,
        gestionnaire: site.gestionnaire,
        telephone: site.telephone,
        email: null,
        siteWeb: null,
        latitude: site.latitude,
        longitude: site.longitude,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: isLocal ? "confirme" : sameEpci ? "epci" : "proximite",
        motifRattachement: motif,
        source: {
          type: "ademe_sinoe",
          url: "https://data.ademe.fr/datasets/sinoe-(r)-annuaire-des-decheteries-dma",
        },
        sources: [
          {
            type: "ademe_sinoe",
            url: "https://data.ademe.fr/datasets/sinoe-(r)-annuaire-des-decheteries-dma",
            ...(site.cService ? { id: site.cService } : {}),
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : ADEME — SINOE® Annuaire des déchèteries DMA",
          ...(site.cService ? [`Code service SINOE : ${site.cService}`] : []),
          `Commune d'implantation : ${isLocal ? commune.nom : site.communeSite.nom} (${isLocal ? commune.code : site.communeSite.code})`,
          ...(site.epciNom ? [`EPCI : ${site.epciNom}`] : []),
        ],
      };
    });

    byInsee.set(commune.code, fichesCommune);
    totalFiches += fichesCommune.length;
  }

  console.log(
    `[Déchèteries] ${normalizedSites.length} sites uniques dans le ${deptCode}, ${totalFiches} rattachements publiés sur ${byInsee.size} communes.`
  );

  return byInsee;
}
