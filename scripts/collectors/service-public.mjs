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

// Exclure ce qui est déjà couvert par les collecteurs dédiés
const EXCLUDED_EXISTING_CATEGORIES_RE =
  /\b(mairie|hotel\s+de\s+ville|france\s+services?|gendarmerie|brigade\s+de\s+proximite|commissariat|police\s+nationale|police\s+municipale|la\s+poste|bureau\s+de\s+poste|agence\s+postale|relais\s+poste|centre\s+hospitalier|hopital|ehpad|decheterie)\b/;

const SERVICE_TYPES = [
  {
    type: "prefecture",
    label: "Préfecture / Sous-préfecture",
    re: /\b(prefecture|sous\s+prefecture)\b/,
    proximityEligible: true,
  },
  {
    type: "finances_publiques",
    label: "Finances publiques / Impôts",
    re: /\b(finances\s+publiques|service\s+des\s+impots|tresorerie|centre\s+des\s+impots|\bsip\b|\bsie\b)\b/,
    proximityEligible: true,
  },
  {
    type: "protection_sociale",
    label: "CAF / Assurance Maladie / Protection sociale",
    re: /\b(caisse\s+d\s*allocations\s+familiales|\bcaf\b|assurance\s+maladie|\bcpam\b|\bcarsat\b|\bmsa\b|mutualite\s+sociale\s+agricole|\burssaf\b)\b/,
    proximityEligible: true,
  },
  {
    type: "emploi",
    label: "France Travail / Mission locale",
    re: /\b(france\s+travail|pole\s+emploi|mission\s+locale|cap\s+emploi)\b/,
    proximityEligible: true,
  },
  {
    type: "justice",
    label: "Tribunal / Point-justice",
    re: /\b(tribunal|cour\s+d\s*appel|prud\s*hommes|maison\s+de\s+justice|point\s+justice|conseil\s+departemental\s+de\s+l\s*acces\s+au\s+droit)\b/,
    proximityEligible: true,
  },
];

const PROXIMITY_ELIGIBLE_TYPES = new Set(
  SERVICE_TYPES.filter((s) => s.proximityEligible).map((s) => s.type)
);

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

function classifyServicePublic(record) {
  const nom = cleanText(record?.nom || "");
  const nomNorm = normalizeKeyPart(nom);
  if (!nomNorm) return null;

  if (EXCLUDED_EXISTING_CATEGORIES_RE.test(nomNorm)) {
    return null;
  }

  for (const entry of SERVICE_TYPES) {
    if (entry.re.test(nomNorm)) {
      return entry.type;
    }
  }

  if (
    /\b(direction\s+departementale|ddets|ddpp|ddtm|dsden|inspection\s+academique|onacvg|maison\s+departementale\s+des\s+personnes\s+handicapees|\bmdph\b|chambre\s+de\s+commerce|chambre\s+de\s+metiers|chambre\s+d\s*agriculture)\b/.test(
      nomNorm
    )
  ) {
    return "administration_publique";
  }

  return null;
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

function parsePrimaryInsee(rawInsee, deptCode) {
  const candidates = [];
  if (Array.isArray(rawInsee)) {
    for (const v of rawInsee) candidates.push(cleanText(v));
  } else if (typeof rawInsee === "string") {
    for (const part of rawInsee.split(/[,;|]+/)) {
      const c = cleanText(part);
      if (c) candidates.push(c);
    }
  }
  return (
    candidates.find(
      (code) => /^\d{5}$/.test(code) && code.startsWith(deptCode)
    ) || null
  );
}

async function fetchServicePublicRecords(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 120) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public Administrations (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-admin-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const subType = classifyServicePublic(r);
      if (subType) {
        records.push({ record: r, subType });
      }
    }

    offset += limit;
  }

  return records;
}

export async function collectServicePublic(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const seenKeys = new Set();
  const centersByType = new Map();

  const rawEntries = await fetchServicePublicRecords(cleanDept);

  for (const { record: r, subType } of rawEntries) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

    const insee = parsePrimaryInsee(r.code_insee_commune, cleanDept);
    if (!insee) continue;

    const commune = communesByCode.get(insee);
    if (!commune) continue;

    const dedupeKey = `${insee}|${normalizeKeyPart(nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const telephone = extractPrimaryPhone(r.telephone);
    const email =
      extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
      null;
    const siteWeb = extractSiteWeb(r.site_internet) || null;
    const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
    const adresseServicePublic = formatServicePublicAddress(r.adresse);

    let adresse =
      adresseServicePublic ||
      `${commune.codePostal || ""} ${commune.nom}`.trim() ||
      null;
    let codePostal = commune.codePostal || null;
    let latitude = typeof commune.lat === "number" ? commune.lat : null;
    let longitude = typeof commune.lon === "number" ? commune.lon : null;

    if (adresse) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse,
          codeInsee: commune.code,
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

    const id = `service-public-${commune.code}-${slugify(nom)}`;

    const item = {
      id,
      idService: id,
      categorie: "Service public",
      categorieAffichage: "Service public",
      type: subType,
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      gestionnaire: cleanText(r.affectataire || "") || "Administration publique",
      telephone,
      email,
      siteWeb,
      horaires,
      latitude,
      longitude,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Administration ou organisme public référencé dans l'Annuaire Service-Public",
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
        `Code INSEE : ${commune.code}`,
        ...(horaires.length > 0
          ? [`Horaires : ${horaires.length} plage(s)`]
          : []),
      ],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);

    if (PROXIMITY_ELIGIBLE_TYPES.has(subType)) {
      const typedList = centersByType.get(subType) || [];
      typedList.push(item);
      centersByType.set(subType, typedList);
    }
  }

  // Rattachement de proximité par sous-type (préfecture/sous-préfecture, impôts, CAF/CPAM, France Travail, justice)
  let proximityAttachedCommunes = 0;

  for (const commune of communesBase) {
    const existingList = byInsee.get(commune.code) || [];
    const existingTypes = new Set(existingList.map((item) => item.type));
    let addedForCommune = false;

    for (const [subType, centers] of centersByType.entries()) {
      if (existingTypes.has(subType) || centers.length === 0) continue;

      let bestDist = Infinity;
      let nearestCenter = null;

      for (const center of centers) {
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

      const distanceKm = Math.round(bestDist * 10) / 10;
      const proxId = `service-public-prox-${commune.code}-${slugify(
        `${nearestCenter.nom}-${nearestCenter.implantationCommuneInsee}`
      )}`;

      existingList.push({
        ...nearestCenter,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: "proximite",
        motifRattachement: `Service public de proximité (${subType.replace(
          /_/g,
          " "
        )}) situé à ${nearestCenter.implantationCommuneNom} (${distanceKm} km)`,
        preuves: [
          ...(nearestCenter.preuves || []),
          `Rattachement de proximité : ${nearestCenter.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
      addedForCommune = true;
    }

    if (addedForCommune) {
      byInsee.set(commune.code, existingList);
      proximityAttachedCommunes += 1;
    }
  }

  let totalPublished = 0;
  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      if (a.communeStrict !== b.communeStrict) {
        return a.communeStrict ? -1 : 1;
      }
      if (
        typeof a.distanceKm === "number" &&
        typeof b.distanceKm === "number" &&
        a.distanceKm !== b.distanceKm
      ) {
        return a.distanceKm - b.distanceKm;
      }
      return a.nom.localeCompare(b.nom, "fr");
    });
    totalPublished += list.length;
  }

  console.log(
    `[Service public] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${proximityAttachedCommunes} communes enrichies par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
