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
const CATEGORY_LABEL = "Service public & France Services";
const MAX_FRANCE_SERVICES_KM = 35;
const MAX_SERVICE_PUBLIC_KM = 20;
const MAX_PROXIMITY_RESULTS = 5;

const FRANCE_SERVICES_RE = /\bfrance\s+services?\b/i;
const ITINERANT_RE =
  /\b(itinerant|itineraire|bus|mobile|permanence|antenne)\b/;

// Exclure strictement tout ce qui relève de Police & Gendarmerie (ainsi que Mairies, La Poste, Santé, Déchèteries)
const EXCLUDED_OTHER_COLLECTORS_RE =
  /\b(gendarmerie|brigade\s+de\s+proximite|brigade\s+territoriale|brigade\s+motorisee|peloton\s+de\s+surveillance|commissariat|hotel\s+de\s+police|police\s+nationale|police\s+municipale|la\s+poste|bureau\s+de\s+poste|agence\s+postale|relais\s+poste|centre\s+hospitalier|hopital|ehpad|decheterie)\b/;

const MAIRIE_ONLY_RE = /\b(mairie|hotel\s+de\s+ville)\b/;

const SERVICE_TYPES = [
  {
    type: "prefecture",
    re: /\b(prefecture|sous\s+prefecture|point\s+d\s*accueil\s+numerique)\b/,
  },
  {
    type: "finances_publiques",
    re: /\b(finances\s+publiques|service\s+des\s+impots|service\s+de\s+gestion\s+comptable|tresorerie|centre\s+des\s+impots|\bsip\b|\bsie\b|\bsgc\b)\b/,
  },
  {
    type: "protection_sociale",
    re: /\b(caisse\s+d\s*allocations\s+familiales|\bcaf\b|assurance\s+maladie|\bcpam\b|\bcarsat\b|\bmsa\b|mutualite\s+sociale\s+agricole|\burssaf\b)\b/,
  },
  {
    type: "emploi",
    re: /\b(france\s+travail|pole\s+emploi|mission\s+locale|cap\s+emploi)\b/,
  },
  {
    type: "justice",
    re: /\b(tribunal|cour\s+d\s*appel|prud\s*hommes|maison\s+de\s+justice|point\s+justice|conseil\s+departemental\s+de\s+l\s*acces\s+au\s+droit)\b/,
  },
  {
    type: "administration_publique",
    re: /\b(direction\s+departementale|ddets|ddpp|ddtm|dsden|inspection\s+academique|onacvg|maison\s+departementale\s+des\s+personnes\s+handicapees|\bmdph\b|chambre\s+de\s+commerce|chambre\s+de\s+metiers|chambre\s+d\s*agriculture)\b/,
  },
];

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

function classifyRecord(record) {
  const nom = cleanText(record?.nom || "");
  const nomNorm = normalizeKeyPart(nom);
  if (!nomNorm) return null;

  // 1. Exclure Police & Gendarmerie ainsi que les autres catégories dédiées
  if (EXCLUDED_OTHER_COLLECTORS_RE.test(nomNorm)) {
    return null;
  }

  // 2. Espaces France Services (fixes ou itinérants)
  if (FRANCE_SERVICES_RE.test(nomNorm)) {
    return detectItinerant(record)
      ? "france_services_itinerant"
      : "france_services";
  }

  // 3. Écarter les mairies classiques (déjà dans le collecteur mairies)
  if (MAIRIE_ONLY_RE.test(nomNorm)) {
    return null;
  }

  // 4. Autres services publics & administrations
  for (const entry of SERVICE_TYPES) {
    if (entry.re.test(nomNorm)) {
      return entry.type;
    }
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
      candidates.filter(
        (code) => /^\d{5}$/.test(code) && code.startsWith(deptCode)
      )
    )
  );
}

async function fetchAllRecords(deptCode) {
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
      label: `Service-Public & France Services (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-unified-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const subType = classifyRecord(r);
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

  const fixedFranceServices = [];
  const fixedOtherServices = [];

  const rawEntries = await fetchAllRecords(cleanDept);

  for (const { record: r, subType } of rawEntries) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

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
        if (typeof banCheck.longitude === "number") {
          longitude = banCheck.longitude;
        }
      } catch {
        // Conserver les données initiales sans inventer de valeur
      }
    }

    const isItinerant = subType === "france_services_itinerant";
    const targetCommunes = isItinerant
      ? codesInsee.map((code) => communesByCode.get(code)).filter(Boolean)
      : [primaryCommune];

    const gestionnaire =
      cleanText(r.affectataire || "") ||
      (subType.startsWith("france_services")
        ? `Commune de ${primaryCommune.nom}`
        : "Administration publique");

    for (const targetCommune of targetCommunes) {
      const dedupeKey = `${targetCommune.code}|${normalizeKeyPart(nom)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const communeStrict =
        !isItinerant && targetCommune.code === primaryCommune.code;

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
            haversineKm(
              targetCommune.lat,
              targetCommune.lon,
              latitude,
              longitude
            )
          );

      const id = `sp-fs-${targetCommune.code}-${slugify(
        `${nom}-${primaryCommune.code}`
      )}`;

      const item = {
        id,
        idService: id,
        categorie: CATEGORY_LABEL,
        categorieAffichage: CATEGORY_LABEL,
        type: subType,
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
          ? subType === "france_services"
            ? "Espace France Services implanté dans la commune (Annuaire Service-Public)"
            : "Administration ou service public implanté dans la commune (Annuaire Service-Public)"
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
        if (subType === "france_services") {
          fixedFranceServices.push(item);
        } else {
          fixedOtherServices.push(item);
        }
      }
    }
  }

  // Rattachement de proximité unifié :
  // 1) Si la commune n'a pas d'espace France Services direct, rattacher celui de la commune voisine la plus proche.
  // 2) Compléter avec les services publics les plus proches dans un rayon de 20 km (max 5 fiches de proximité au total).
  let proximityAttachedCommunes = 0;

  for (const commune of communesBase) {
    const existingList = byInsee.get(commune.code) || [];
    const existingImplantationKeys = new Set(
      existingList.map(
        (x) => `${x.implantationCommuneInsee}|${normalizeKeyPart(x.nom)}`
      )
    );
    const hasDirectFranceServices = existingList.some(
      (x) =>
        x.type === "france_services" || x.type === "france_services_itinerant"
    );

    const proximityCandidates = [];

    // 1. Espace France Services fixe le plus proche
    if (!hasDirectFranceServices && fixedFranceServices.length > 0) {
      let bestFsDist = Infinity;
      let nearestFs = null;

      for (const fs of fixedFranceServices) {
        const dist = haversineKm(
          commune.lat,
          commune.lon,
          fs.latitude,
          fs.longitude
        );
        if (dist < bestFsDist) {
          bestFsDist = dist;
          nearestFs = fs;
        }
      }

      if (nearestFs && bestFsDist <= MAX_FRANCE_SERVICES_KM) {
        const nearestInsee = nearestFs.implantationCommuneInsee;
        const fsInNearestCommune = fixedFranceServices.filter(
          (fs) => fs.implantationCommuneInsee === nearestInsee
        );

        for (const fs of fsInNearestCommune) {
          const key = `${fs.implantationCommuneInsee}|${normalizeKeyPart(fs.nom)}`;
          if (existingImplantationKeys.has(key)) continue;
          existingImplantationKeys.add(key);

          const dist = haversineKm(
            commune.lat,
            commune.lon,
            fs.latitude,
            fs.longitude
          );
          const distanceKm = roundDistanceKm(dist);
          const proxId = `sp-fs-prox-${commune.code}-${slugify(
            `${fs.nom}-${fs.implantationCommuneInsee}`
          )}`;

          proximityCandidates.push({
            ...fs,
            id: proxId,
            idService: proxId,
            commune: commune.nom,
            codeInsee: commune.code,
            communeStrict: false,
            distanceKm,
            rattachement: "proximite",
            motifRattachement: `Espace France Services le plus proche situé à ${fs.implantationCommuneNom}${
              typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
            }`,
            preuves: [
              ...(fs.preuves || []),
              `Rattachement de proximité : ${fs.implantationCommuneNom}${
                typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
              }`,
            ],
          });
        }
      }
    }

    // 2. Autres services publics dans un rayon de 20 km, triés par distance réelle
    if (
      existingList.length === 0 &&
      proximityCandidates.length < MAX_PROXIMITY_RESULTS &&
      fixedOtherServices.length > 0
    ) {
      const nearbyOthers = [];
      for (const srv of fixedOtherServices) {
        const key = `${srv.implantationCommuneInsee}|${normalizeKeyPart(srv.nom)}`;
        if (existingImplantationKeys.has(key)) continue;

        const dist = haversineKm(
          commune.lat,
          commune.lon,
          srv.latitude,
          srv.longitude
        );
        if (dist <= MAX_SERVICE_PUBLIC_KM) {
          nearbyOthers.push({ srv, dist });
        }
      }

      nearbyOthers.sort((a, b) => a.dist - b.dist);

      for (const { srv, dist } of nearbyOthers) {
        if (proximityCandidates.length >= MAX_PROXIMITY_RESULTS) break;
        const key = `${srv.implantationCommuneInsee}|${normalizeKeyPart(srv.nom)}`;
        if (existingImplantationKeys.has(key)) continue;
        existingImplantationKeys.add(key);

        const distanceKm = roundDistanceKm(dist);
        const proxId = `sp-fs-prox-${commune.code}-${slugify(
          `${srv.nom}-${srv.implantationCommuneInsee}`
        )}`;

        proximityCandidates.push({
          ...srv,
          id: proxId,
          idService: proxId,
          commune: commune.nom,
          codeInsee: commune.code,
          communeStrict: false,
          distanceKm,
          rattachement: "proximite",
          motifRattachement: `Service public de proximité situé à ${srv.implantationCommuneNom}${
            typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
          }`,
          preuves: [
            ...(srv.preuves || []),
            `Rattachement de proximité : ${srv.implantationCommuneNom}${
              typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
            }`,
          ],
        });
      }
    }

    if (proximityCandidates.length > 0) {
      byInsee.set(commune.code, [...existingList, ...proximityCandidates]);
      proximityAttachedCommunes += 1;
    }
  }

  // Tri final strict du plus proche au plus loin de la commune sélectionnée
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
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${fixedFranceServices.length} France Services fixes, ${fixedOtherServices.length} administrations fixes, ${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
