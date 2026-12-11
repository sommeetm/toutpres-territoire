import fs from "node:fs/promises";
import path from "node:path";
import { cleanText, slugify } from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";
import { km } from "./culture.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const RAW_LAPOSTE_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "laposte-somme-raw.json"
);

const ALLOWED_TYPES = new Set([
  "bureau_de_poste",
  "agence_postale_communale",
]);

const MAX_NEARBY_RADIUS_KM = 30;
const MAX_NEARBY_PER_COMMUNE = 8;

function isExcludedRelais(pointType, nom) {
  if (!ALLOWED_TYPES.has(pointType)) return true;
  const normalized = String(nom || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  return /\brelais\b/.test(normalized) || /\brp\b/.test(normalized);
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

function buildFichePoste(pt, commune, { isLocal, distKm }) {
  const baseSlug = pt.siret || pt.spId || slugify(pt.nom);
  const roundedDist = isLocal ? 0 : Math.round(distKm * 10) / 10;
  const id = isLocal
    ? `poste-${baseSlug}-${commune.code}`
    : `poste-prox-${commune.code}-${baseSlug}`;

  const sourceObj = pt.fromServicePublic
    ? {
        type: "laposte_datafair",
        url: "https://data.laposte.fr/",
      }
    : {
        type: "recherche_entreprises",
        url: "https://recherche-entreprises.api.gouv.fr/",
      };

  const sameEpci =
    !isLocal &&
    Boolean(commune.epciCode) &&
    Boolean(pt.communeSite.epciCode) &&
    commune.epciCode === pt.communeSite.epciCode;

  const motifRattachement = isLocal
    ? `Point postal implanté sur ${commune.nom}`
    : `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${pt.communeSite.nom} (${roundedDist} km)`;

  return {
    id,
    idService: isLocal
      ? pt.siret
        ? `siret:${pt.siret}`
        : pt.spId
          ? `poste:${pt.spId}`
          : id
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
    distanceKm: roundedDist,
    gestionnaire: pt.gestionnaire,
    telephone: pt.telephone,
    email: null,
    siteWeb: "https://www.laposte.fr/",
    horaires: pt.horaires,
    ...(pt.horairesMeta ? { horairesMeta: pt.horairesMeta } : {}),
    latitude: pt.latitude,
    longitude: pt.longitude,
    siret: pt.siret || null,
    osmId: null,
    statutVerification: "confirme",
    rattachement: isLocal ? "confirme" : sameEpci ? "epci" : "proximite",
    motifRattachement,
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
      "Source : Base officielle La Poste (laposte-poincont2 & laposte-ouvertur)",
      `Commune d'implantation : ${pt.communeSite.nom} (${pt.communeSite.code})`,
      ...(isLocal ? [] : [motifRattachement]),
    ],
  };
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
        ? `La Poste Agence Communale - ${communeSite.nom}`
        : `La Poste - ${communeSite.nom}`);

    if (isExcludedRelais(pointType, nom)) continue;

    const cp = cleanText(raw.code_postal || "") || communeSite.codePostal;
    let adresse = cleanText(raw.adresse || "") || `${cp} ${communeSite.nom}`;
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

    const siret = cleanText(raw.siret || "");
    const spId = cleanText(raw.service_public_id || raw.laposte_id || "");
    const fromServicePublic = !siret && Boolean(spId);
    const horaires = Array.isArray(raw.horaires) ? raw.horaires : [];
    const horairesMeta =
      raw.horairesMeta && typeof raw.horairesMeta === "object"
        ? raw.horairesMeta
        : null;

    normalizedPoints.push({
      siret,
      spId,
      fromServicePublic,
      pointType,
      isApc,
      nom,
      communeSite,
      codePostal: cp,
      adresse,
      telephone: cleanText(raw.telephone || "") || null,
      gestionnaire: isApc ? `Commune de ${communeSite.nom}` : "La Poste",
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
      horaires,
      horairesMeta,
    });
  }

  const byInsee = new Map();
  let totalFiches = 0;
  let totalProximite = 0;

  for (const commune of communesBase) {
    const localPoints = normalizedPoints.filter(
      (p) => p.communeSite.code === commune.code
    );

    const nearbyPoints = normalizedPoints
      .filter((p) => p.communeSite.code !== commune.code)
      .map((pt) => ({
        pt,
        dist: km(commune.lat, commune.lon, pt.latitude, pt.longitude),
      }))
      .filter(({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_NEARBY_PER_COMMUNE);

    if (localPoints.length === 0 && nearbyPoints.length === 0) continue;

    const fichesCommune = [
      ...localPoints.map((pt) =>
        buildFichePoste(pt, commune, { isLocal: true, distKm: 0 })
      ),
      ...nearbyPoints.map(({ pt, dist }) =>
        buildFichePoste(pt, commune, { isLocal: false, distKm: dist })
      ),
    ];

    byInsee.set(commune.code, fichesCommune);
    totalFiches += fichesCommune.length;
    totalProximite += nearbyPoints.length;
  }

  console.log(
    `[La Poste] ${normalizedPoints.length} points retenus dans le ${deptCode}, ${totalFiches} rattachements publiés (${totalProximite} de proximité) sur ${byInsee.size} communes.`
  );

  return byInsee;
}
