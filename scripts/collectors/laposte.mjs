import fs from "node:fs/promises";
import path from "node:path";
import { cleanText, slugify } from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const RAW_LAPOSTE_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "laposte-somme-raw.json"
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

async function readPreExtractedLaPoste() {
  try {
    const raw = await fs.readFile(RAW_LAPOSTE_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.points_poste) ? parsed.points_poste : [];
  } catch {
    return [];
  }
}

export async function collectLaPoste(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const rawPoints = await readPreExtractedLaPoste();
  const normalizedPoints = [];

  for (const raw of rawPoints) {
    const inseeSite = cleanText(raw.code_insee || "");
    const communeSite = communesByCode.get(inseeSite);
    if (!communeSite) continue;

    const pointType = cleanText(raw.type_point || "bureau_de_poste");
    const isApc = pointType === "agence_postale_communale";
    const nom =
      cleanText(raw.nom || "") ||
      (isApc
        ? `Agence postale communale - ${communeSite.nom}`
        : `La Poste - ${communeSite.nom}`);

    const cp = cleanText(raw.code_postal || "") || communeSite.codePostal;
    let adresse =
      cleanText(raw.adresse || "") || `${cp} ${communeSite.nom}`;
    let lat = typeof raw.latitude === "number" ? raw.latitude : null;
    let lon = typeof raw.longitude === "number" ? raw.longitude : null;

    if (lat === null || lon === null) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse,
          codeInsee: communeSite.code,
          codePostalFallback: cp,
        });
        if (
          banCheck.adresseNormalisee &&
          (!banCheck.codeInsee || banCheck.codeInsee === communeSite.code)
        ) {
          adresse = banCheck.adresseNormalisee;
        }
        if (lat === null && typeof banCheck.latitude === "number") {
          lat = banCheck.latitude;
        }
        if (lon === null && typeof banCheck.longitude === "number") {
          lon = banCheck.longitude;
        }
      } catch {
        // Conserver les données initiales
      }
    }

    const epciCode = communeSite.epciCode || communeSite.epci?.code || null;
    const epciNom = communeSite.epciNom || communeSite.epci?.nom || null;
    const siret = cleanText(raw.siret || "");
    const spId = cleanText(raw.service_public_id || "");
    const fromServicePublic = !siret && Boolean(spId);

    normalizedPoints.push({
      siret,
      spId,
      fromServicePublic,
      pointType,
      isApc,
      nom,
      communeSite,
      epciCode,
      epciNom,
      codePostal: cp,
      adresse,
      telephone: cleanText(raw.telephone || "") || null,
      gestionnaire: isApc ? `Commune de ${communeSite.nom}` : "La Poste",
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
    });
  }

  const byInsee = new Map();
  let totalFiches = 0;

  for (const commune of communesBase) {
    const epciCode = commune.epciCode || commune.epci?.code || null;

    // 1. Points postaux implantés directement sur la commune (dont agences postales communales)
    const onCommune = normalizedPoints.filter(
      (p) => p.communeSite.code === commune.code
    );

    const selected = [...onCommune];

    // 2. Si aucun point postal sur la commune, rattacher les plus proches (même EPCI ou <= 15 km)
    if (selected.length === 0 && normalizedPoints.length > 0) {
      const ranked = normalizedPoints
        .map((p) => ({
          point: p,
          sameEpci: Boolean(epciCode && p.epciCode === epciCode),
          dist: distanceKm(commune.lat, commune.lon, p.latitude, p.longitude),
        }))
        .filter((x) => x.sameEpci || x.dist <= 15)
        .sort((a, b) => {
          if (Math.abs(a.dist - b.dist) > 1.0) return a.dist - b.dist;
          if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
          return a.dist - b.dist;
        });

      for (const x of ranked.slice(0, 2)) {
        selected.push(x.point);
      }
    }

    if (selected.length === 0) continue;

    selected.sort(
      (a, b) =>
        distanceKm(commune.lat, commune.lon, a.latitude, a.longitude) -
        distanceKm(commune.lat, commune.lon, b.latitude, b.longitude)
    );

    const fichesCommune = selected.map((pt) => {
      const baseSlug = pt.siret || pt.spId || slugify(pt.nom);
      const id = `poste-${baseSlug}-${commune.code}`;
      const isLocal = pt.communeSite.code === commune.code;
      const sourceObj = pt.fromServicePublic
        ? {
            type: "service_public",
            url: "https://lannuaire.service-public.fr/",
          }
        : {
            type: "recherche_entreprises",
            url: "https://recherche-entreprises.api.gouv.fr/",
          };

      return {
        id,
        idService: pt.siret
          ? `siret:${pt.siret}`
          : pt.spId
            ? `sp:${pt.spId}`
            : id,
        categorie: "La Poste",
        categorieAffichage: "La Poste",
        type: pt.pointType,
        nom: pt.nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: pt.codePostal,
        adresse: pt.adresse,
        implantationCommuneInsee: pt.communeSite.code,
        implantationCommuneNom: pt.communeSite.nom,
        communeStrict: isLocal,
        gestionnaire: pt.gestionnaire,
        telephone: pt.telephone,
        email: null,
        siteWeb: "https://www.laposte.fr/",
        horaires: [],
        latitude: pt.latitude,
        longitude: pt.longitude,
        siret: pt.siret || null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: isLocal ? "confirme" : "epci",
        motifRattachement: isLocal
          ? `Point postal implanté sur ${commune.nom}`
          : `Point postal de proximité implanté à ${pt.communeSite.nom}`,
        source: sourceObj,
        sources: [
          {
            ...sourceObj,
            ...(pt.siret ? { siret: pt.siret } : {}),
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          pt.fromServicePublic
            ? "Source : Annuaire officiel du Service Public"
            : "Source : Base SIRENE officielle (API Recherche Entreprises)",
          `Commune d'implantation : ${pt.communeSite.nom} (${pt.communeSite.code})`,
        ],
      };
    });

    byInsee.set(commune.code, fichesCommune);
    totalFiches += fichesCommune.length;
  }

  console.log(
    `[La Poste] ${normalizedPoints.length} points retenus dans le ${deptCode}, ${totalFiches} rattachements publiés sur ${byInsee.size} communes.`
  );

  return byInsee;
}
