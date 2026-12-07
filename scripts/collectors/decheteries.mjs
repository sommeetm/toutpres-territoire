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
    // Exclure les sites réservés strictement aux professionnels si ORIGINE_DECHET_ACC == "PRO"
    const origine = cleanText(raw.origine_dechet || "").toUpperCase();
    if (origine === "PRO") continue;

    const inseeSite = cleanText(raw.code_insee || "");
    const communeSite =
      communesByCode.get(inseeSite) ||
      communesBase.find(
        (c) => normalizeKeyPart(c.nom) === normalizeKeyPart(raw.ville || "")
      );
    if (!communeSite) continue;

    const nom = cleanText(raw.nom || "") || `Déchèterie de ${communeSite.nom}`;
    const cp = cleanText(raw.code_postal || "") || communeSite.codePostal;
    const voie = cleanText(
      [raw.adresse_1, raw.adresse_2].filter(Boolean).join(", ")
    );
    const adresseBrute = cleanText(
      [voie, cp, communeSite.nom].filter(Boolean).join(", ")
    );

    let lat = typeof raw.latitude === "number" ? raw.latitude : null;
    let lon = typeof raw.longitude === "number" ? raw.longitude : null;
    let adresseFinale = adresseBrute || `${cp} ${communeSite.nom}`;

    if (voie) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: adresseFinale,
          codeInsee: communeSite.code,
          codePostalFallback: cp,
        });
        if (banCheck.adresseNormalisee) {
          adresseFinale = banCheck.adresseNormalisee;
        }
        if (lat === null && typeof banCheck.latitude === "number") {
          lat = banCheck.latitude;
        }
        if (lon === null && typeof banCheck.longitude === "number") {
          lon = banCheck.longitude;
        }
      } catch {
        // Conserver les coordonnées SINOE officielles
      }
    }

    const cService = cleanText(raw.c_service || "");
    const gestionnaire =
      cleanText(raw.acteur_nom || "") ||
      communeSite.epci?.nom ||
      `Commune de ${communeSite.nom}`;

    normalizedSites.push({
      cService,
      nom,
      communeSite,
      epciCode: communeSite.epci?.code || null,
      epciNom: communeSite.epci?.nom || null,
      codePostal: cp,
      adresse: adresseFinale,
      telephone: formatPhoneFr(raw.telephone || "") || null,
      gestionnaire,
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
      annee: raw.annee || null,
    });
  }

  // Indexer les déchèteries par EPCI d'implantation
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
    const epciCode = commune.epci?.code || null;
    let candidates = epciCode ? [...(sitesByEpci.get(epciCode) || [])] : [];
    let modeRattachement = "epci";

    // Repli de proximité (rayon 15 km) si l'EPCI n'a pas de site recensé dans SINOE
    if (candidates.length === 0 && normalizedSites.length > 0) {
      modeRattachement = "proximite";
      candidates = normalizedSites
        .map((s) => ({
          site: s,
          dist: distanceKm(commune.lat, commune.lon, s.latitude, s.longitude),
        }))
        .filter((x) => x.dist <= 15)
        .sort((a, b) => a.dist - b.dist)
        .slice(0, 3)
        .map((x) => x.site);
    }

    if (candidates.length === 0) continue;

    // Trier les déchèteries de la plus proche à la plus éloignée de la commune
    candidates.sort(
      (a, b) =>
        distanceKm(commune.lat, commune.lon, a.latitude, a.longitude) -
        distanceKm(commune.lat, commune.lon, b.latitude, b.longitude)
    );

    const fichesCommune = candidates.map((site) => {
      const id = site.cService
        ? `sinoe-${site.cService}-${commune.code}`
        : `sinoe-${slugify(site.nom)}-${commune.code}`;

      const isLocal = site.communeSite.code === commune.code;
      const motif = isLocal
        ? `Déchèterie implantée sur ${commune.nom} (ADEME SINOE®)`
        : modeRattachement === "epci"
          ? `Déchèterie intercommunale (${site.epciNom || site.gestionnaire}) implantée à ${site.communeSite.nom}`
          : `Déchèterie de proximité implantée à ${site.communeSite.nom}`;

      return {
        id,
        idService: site.cService ? `sinoe:${site.cService}` : id,
        categorie: "Déchèterie",
        categorieAffichage: "Déchèterie",
        type: "decheterie",
        nom: site.nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: site.codePostal,
        adresse: site.adresse,
        implantationCommuneInsee: site.communeSite.code,
        implantationCommuneNom: site.communeSite.nom,
        communeStrict: false,
        gestionnaire: site.gestionnaire,
        telephone: site.telephone,
        email: null,
        siteWeb: null,
        latitude: site.latitude,
        longitude: site.longitude,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: isLocal ? "confirme" : "epci",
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
          `Commune d'implantation : ${site.communeSite.nom} (${site.communeSite.code})`,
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
