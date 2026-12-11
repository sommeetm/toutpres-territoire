import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  formatServicePublicAddress,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const MAX_PROXIMITE_KM = 35;

const FRANCE_SERVICES_NAME_RE = /\bfrance\s+services?\b/i;
const ITINERANT_RE =
  /\b(itinerant|itineraire|bus|mobile|permanence|antenne)\b/;
const EXCLUDED_MAIRIE_ONLY_RE =
  /\b(mairie\s+de\s+secteur|mairie\s+annexe|mairie\s+deleguee|mairie\s+de\s+quartier|hotel\s+de\s+ville)\b/;

function haversineKm(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Infinity;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function isFranceServicesRecord(record) {
  const nom = cleanText(record?.nom || "");
  const nomNorm = normalizeKeyPart(nom);
  if (!nomNorm || !FRANCE_SERVICES_NAME_RE.test(nomNorm)) {
    return false;
  }
  if (
    EXCLUDED_MAIRIE_ONLY_RE.test(nomNorm) &&
    !/france\s+services?/.test(nomNorm)
  ) {
    return false;
  }
  return true;
}

function detectItinerant(record) {
  const combinedNorm = normalizeKeyPart(
    [
      record?.nom || "",
      record?.mission || "",
      record?.information_complementaire || "",
      record?.type_organisme || "",
    ].join(" ")
  );
  return ITINERANT_RE.test(combinedNorm);
}

function extractPrimaryPhone(rawPhone) {
  if (!rawPhone) return null;
  try {
    const parsed =
      typeof rawPhone === "string" ? JSON.parse(rawPhone) : rawPhone;
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const val =
          typeof entry === "string"
            ? entry
            : entry?.valeur ?? entry?.telephone ?? entry?.numero ?? "";
        const formatted = formatPhoneFr(val);
        if (formatted) return formatted;
      }
      return null;
    }
    if (typeof parsed === "object" && parsed !== null) {
      const val = parsed.valeur ?? parsed.telephone ?? parsed.numero ?? "";
      return formatPhoneFr(val) || null;
    }
    return formatPhoneFr(parsed) || null;
  } catch {
    return formatPhoneFr(rawPhone) || null;
  }
}

function parseCommuneCodes(rawInsee, deptCode) {
  const candidates = [];
  if (Array.isArray(rawInsee)) {
    for (const v of rawInsee) candidates.push(cleanText(v));
  } else if (typeof rawInsee === "string") {
    for (const part of rawInsee.split(/[,;|]+/)) {
      const c = cleanText(part);
      if (c) candidates.push(c);
    }
  }
  return Array.from(
    new Set(
      candidates.filter((code) => /^\d{5}$/.test(code) && code.startsWith(deptCode))
    )
  );
}

async function fetchFranceServicesRecords(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 100) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public France Services (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-france-services-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      if (isFranceServicesRecord(r)) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

export async function collectFranceServices(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const fixedCenters = [];

  const rawRecords = await fetchFranceServicesRecords(cleanDept);

  for (const r of rawRecords) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

    const isItinerant = detectItinerant(r);
    const serviceType = isItinerant
      ? "france_services_itinerant"
      : "france_services";

    const codesInsee = parseCommuneCodes(r.code_insee_commune, cleanDept);
    const primaryCommune =
      codesInsee.map((code) => communesByCode.get(code)).find(Boolean) || null;
    if (!primaryCommune) continue;

    const telephone = extractPrimaryPhone(r.telephone);
    const email =
      extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
      null;
    const siteWeb = extractSiteWeb(r.site_internet) || null;
    const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
    const adresseServicePublic = formatServicePublicAddress(r.adresse);

    let adresse =
      adresseServicePublic ||
      `${primaryCommune.codePostal || ""} ${primaryCommune.nom}`.trim() ||
      null;
    let codePostal = primaryCommune.codePostal || null;
    let latitude =
      typeof primaryCommune.lat === "number" ? primaryCommune.lat : null;
    let longitude =
      typeof primaryCommune.lon === "number" ? primaryCommune.lon : null;

    if (adresse) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse,
          codeInsee: primaryCommune.code,
          codePostalFallback: codePostal,
        });
        adresse = banCheck.adresseNormalisee || adresse;
        codePostal = banCheck.codePostal || codePostal || null;
        if (typeof banCheck.latitude === "number") latitude = banCheck.latitude;
        if (typeof banCheck.longitude === "number") longitude = banCheck.longitude;
      } catch {
        // Conserver les données initiales sans inventer de valeur
      }
    }

    const gestionnaire =
      cleanText(r.affectataire || "") || `Commune de ${primaryCommune.nom}`;

    const targetCommunes = isItinerant
      ? codesInsee.map((code) => communesByCode.get(code)).filter(Boolean)
      : [primaryCommune];

    for (const targetCommune of targetCommunes) {
      const communeStrict =
        !isItinerant && targetCommune.code === primaryCommune.code;
      const baseSlug = slugify(`${nom}-${primaryCommune.code}`);
      const id = `france-services-${targetCommune.code}-${baseSlug}`;

      const itemLat =
        targetCommune.code === primaryCommune.code
          ? latitude
          : typeof targetCommune.lat === "number"
            ? targetCommune.lat
            : null;
      const itemLon =
        targetCommune.code === primaryCommune.code
          ? longitude
          : typeof targetCommune.lon === "number"
            ? targetCommune.lon
            : null;

      const distanceKm = communeStrict
        ? 0
        : roundDistanceKm(
            haversineKm(targetCommune.lat, targetCommune.lon, itemLat, itemLon)
          );

      const item = {
        id,
        idService: id,
        categorie: "France Services",
        categorieAffichage: "France Services",
        type: serviceType,
        nom,
        commune: targetCommune.nom,
        codeInsee: targetCommune.code,
        codePostal:
          targetCommune.code === primaryCommune.code
            ? codePostal
            : targetCommune.codePostal || null,
        adresse:
          targetCommune.code === primaryCommune.code
            ? adresse
            : `${targetCommune.codePostal || ""} ${targetCommune.nom}`.trim() ||
              adresse,
        implantationCommuneInsee: primaryCommune.code,
        implantationCommuneNom: primaryCommune.nom,
        communeStrict,
        distanceKm,
        gestionnaire,
        telephone,
        email,
        siteWeb,
        horaires,
        latitude: itemLat,
        longitude: itemLon,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: communeStrict ? "confirme" : "itinerant_rattache",
        motifRattachement: communeStrict
          ? "Espace France Services implanté dans la commune (Annuaire Service-Public)"
          : `Service France Services itinérant / rattaché (implantation : ${primaryCommune.nom})`,
        source: {
          type: "service_public",
          url: "https://api-lannuaire.service-public.fr/",
        },
        sources: [
          {
            type: "service_public",
            url: "https://api-lannuaire.service-public.fr/",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Service-Public",
          `Code INSEE : ${targetCommune.code}`,
          ...(isItinerant
            ? [
                `Commune d'implantation : ${primaryCommune.nom} (${primaryCommune.code})`,
              ]
            : []),
          ...(horaires.length > 0
            ? [`Horaires : ${horaires.length} plage(s)`]
            : []),
        ],
      };

      const list = byInsee.get(targetCommune.code) || [];
      list.push(item);
      byInsee.set(targetCommune.code, list);

      if (communeStrict) {
        fixedCenters.push(item);
      }
    }
  }

  // Rattachement de proximité : pour les communes sans espace France Services direct,
  // proposer le ou les espaces fixes situés dans la commune voisine la plus proche.
  let proximityAttachedCommunes = 0;

  if (fixedCenters.length > 0) {
    for (const commune of communesBase) {
      const existing = byInsee.get(commune.code);
      if (existing && existing.length > 0) continue;

      let bestDist = Infinity;
      let nearestCenter = null;

      for (const center of fixedCenters) {
        const dist = haversineKm(
          commune.lat,
          commune.lon,
          center.latitude,
          center.longitude
        );
        if (dist < bestDist) {
          bestDist = dist;
          nearestCenter = center;
        }
      }

      if (!nearestCenter || bestDist > MAX_PROXIMITE_KM) continue;

      const nearestImplantationInsee = nearestCenter.implantationCommuneInsee;
      const centersInNearestCommune = fixedCenters.filter(
        (c) => c.implantationCommuneInsee === nearestImplantationInsee
      );

      const attachedItems = centersInNearestCommune.map((center) => {
        const dist = haversineKm(
          commune.lat,
          commune.lon,
          center.latitude,
          center.longitude
        );
        const distanceKm = roundDistanceKm(dist);
        const proxId = `france-services-prox-${commune.code}-${slugify(
          `${center.nom}-${center.implantationCommuneInsee}`
        )}`;

        return {
          ...center,
          id: proxId,
          idService: proxId,
          commune: commune.nom,
          codeInsee: commune.code,
          communeStrict: false,
          distanceKm,
          rattachement: "proximite",
          motifRattachement: `Espace France Services le plus proche situé à ${center.implantationCommuneNom}${
            typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
          }`,
          preuves: [
            ...(center.preuves || []),
            `Rattachement de proximité : ${center.implantationCommuneNom}${
              typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
            }`,
          ],
        };
      });

      attachedItems.sort(
        (a, b) =>
          (a.distanceKm ?? Number.POSITIVE_INFINITY) -
          (b.distanceKm ?? Number.POSITIVE_INFINITY)
      );
      byInsee.set(commune.code, attachedItems);
      proximityAttachedCommunes += 1;
    }
  }

  let totalPublished = 0;
  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const distA =
        typeof a.distanceKm === "number"
          ? a.distanceKm
          : Number.POSITIVE_INFINITY;
      const distB =
        typeof b.distanceKm === "number"
          ? b.distanceKm
          : Number.POSITIVE_INFINITY;
      if (distA !== distB) {
        return distA - distB;
      }
      if (a.communeStrict !== b.communeStrict) {
        return a.communeStrict ? -1 : 1;
      }
      return a.nom.localeCompare(b.nom, "fr");
    });
    totalPublished += list.length;
  }

  console.log(
    `[France Services] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${fixedCenters.length} espaces fixes, ${proximityAttachedCommunes} communes rattachées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
