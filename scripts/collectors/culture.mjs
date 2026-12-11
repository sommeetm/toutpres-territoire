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
const CATEGORY_LABEL = "Bibliothèque & culture";
const MAX_PROXIMITE_KM = 35;
const MAX_PROXIMITY_RESULTS = 6;

const CULTURE_RE =
  /\b(bibliotheque|mediatheque|ludotheque|cinema|theatre|opera|musee|centre\s+de\s+documentation|ateliers?\s+culturels?|ecole\s+de\s+musique|conservatoire|studio\s+de\s+repetition|maison\s+de\s+la\s+culture|bibliobus|mediabus|lecture\s+publique|point\s+lecture|relais\s+lecture|centre\s+culturel|espace\s+culturel|salle\s+de\s+spectacle|archives\s+departementales|archives\s+municipales|bibliotheque\s+departementale)\b/;

const EXCLUDED_RE =
  /\b(mairie|hotel\s+de\s+ville|office\s+de\s+tourisme|syndicat\s+d\s*initiative|gendarmerie|commissariat|police|la\s+poste|decheterie|hopital|clinique|dreal|udap|caue|drac|ddt|ddets|direction\s+regionale|direction\s+departementale|unite\s+departementale|conseil\s+d\s*architecture|conseil\s+departemental|conseil\s+regional|prefecture|sous\s*prefecture|service\s+de\s+l\s*etat|inspection)\b/;

function isGrandPublicCulture(textNorm) {
  if (!textNorm) return false;
  if (EXCLUDED_RE.test(textNorm)) return false;
  return CULTURE_RE.test(textNorm);
}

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

function classifyCultureType(name) {
  const norm = normalizeKeyPart(name || "");
  if (
    /\b(bibliobus|mediabus|itinerant|itineraire|mobile|relais\s+lecture|departementale\s+de\s+pret|lecture\s+publique)\b/.test(
      norm
    )
  ) {
    return "bibliotheque_itinerante";
  }
  if (/\bmediatheque\b/.test(norm)) return "mediatheque";
  if (/\b(bibliotheque|point\s+lecture|ludotheque|centre\s+de\s+documentation)\b/.test(norm)) {
    return "bibliotheque";
  }
  if (/\bmusee\b/.test(norm)) return "musee";
  if (/\bcinema\b/.test(norm)) return "cinema";
  if (
    /\b(theatre|opera|conservatoire|ecole\s+de\s+musique|studio\s+de\s+repetition|spectacle)\b/.test(
      norm
    )
  ) {
    return "spectacle_musique";
  }
  return "lieu_culturel";
}

function isReadingOrItinerant(subType) {
  return (
    subType === "mediatheque" ||
    subType === "bibliotheque" ||
    subType === "bibliotheque_itinerante"
  );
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

async function fetchServicePublicCulture(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 150) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public Culture (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-culture-v5",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const nom = cleanText(r?.nom || "");
      const combinedNorm = normalizeKeyPart(
        [
          nom,
          r?.mission || "",
          r?.information_complementaire || "",
          r?.type_organisme || "",
        ].join(" ")
      );
      if (isGrandPublicCulture(combinedNorm)) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

async function fetchCultureGouvDatasetExport(
  datasetId,
  deptCode,
  label,
  cacheNamespace
) {
  const url = `https://data.culture.gouv.fr/api/explore/v2.1/catalog/datasets/${datasetId}/exports/json?lang=fr&timezone=Europe%2FParis`;

  try {
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 30000,
      label: `${label} (${deptCode})`,
      cacheNamespace,
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const allRows = await res.json();
    if (!Array.isArray(allRows)) return [];

    return allRows.filter((row) => {
      const insee = cleanText(
        row.code_insee || row.code_insee_commune || row.insee || ""
      );
      const cp = cleanText(row.code_postal || row.cp || "");
      const dept = cleanText(row.code_departement || row.departement || "");
      return (
        (insee && insee.startsWith(deptCode)) ||
        (cp && cp.startsWith(deptCode)) ||
        dept === deptCode ||
        normalizeKeyPart(dept) === "somme"
      );
    });
  } catch (err) {
    console.warn(`[${CATEGORY_LABEL}] ${label} indisponible : ${err.message}`);
    return [];
  }
}

export async function collectCulture(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const communesByNameNorm = new Map(
    communesBase.map((c) => [normalizeKeyPart(c.nom), c])
  );
  const byInsee = new Map();
  const seenKeys = new Set();
  const allDirectItems = [];

  // 1. Bibliothèques publiques (Ministère de la Culture — export JSON filtré)
  const bibRows = await fetchCultureGouvDatasetExport(
    "adresses-des-bibliotheques-publiques",
    cleanDept,
    "Culture.gouv Bibliothèques",
    "culture-gouv-bib-export-v3"
  );

  // 2. Base Basilic des lieux et équipements culturels (Ministère de la Culture — export JSON filtré)
  const basilicRows = await fetchCultureGouvDatasetExport(
    "base-des-lieux-et-des-equipements-culturels",
    cleanDept,
    "Culture.gouv Basilic",
    "culture-gouv-basilic-export-v3"
  );

  const cultureGouvCombined = [
    ...bibRows.map((row) => ({
      row,
      dataset: "adresses-des-bibliotheques-publiques",
      forceBib: true,
    })),
    ...basilicRows.map((row) => ({
      row,
      dataset: "base-des-lieux-et-des-equipements-culturels",
      forceBib: false,
    })),
  ];

  for (const { row, dataset, forceBib } of cultureGouvCombined) {
    const rawInsee = cleanText(
      row.code_insee || row.code_insee_commune || row.insee || ""
    );
    const cityNorm = normalizeKeyPart(
      row.commune || row.ville || row.libelle_commune || row.nom_commune || ""
    );
    const commune =
      (rawInsee && communesByCode.get(rawInsee)) ||
      (cityNorm && communesByNameNorm.get(cityNorm)) ||
      null;
    if (!commune) continue;

    const rawType = cleanText(
      row.type_equipement_ou_lieu ||
        row.type_bibliotheque ||
        row.domaine ||
        row.type ||
        ""
    );
    const nom = cleanText(
      row.nom ||
        row.nom_de_l_etablissement ||
        row.libelle_bibliotheque ||
        row.nom_bibliotheque ||
        row.nom_du_lieu ||
        (forceBib ? `Bibliothèque de ${commune.nom}` : "")
    );
    if (!nom) continue;

    const combinedNorm = normalizeKeyPart(`${rawType} ${nom}`);
    if (EXCLUDED_RE.test(combinedNorm)) continue;
    if (!forceBib && !isGrandPublicCulture(combinedNorm)) continue;

    const dedupeKey = `${commune.code}|${normalizeKeyPart(nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const subType = classifyCultureType(`${rawType} ${nom}`);

    const rawAddr = cleanText(
      [
        row.adresse || row.voie || "",
        row.code_postal || commune.codePostal || "",
        row.commune || row.ville || commune.nom,
      ]
        .filter(Boolean)
        .join(" ")
    );

    let adresse =
      rawAddr || `${commune.codePostal || ""} ${commune.nom}`.trim() || null;
    let codePostal =
      cleanText(row.code_postal || "") || commune.codePostal || null;

    const geo =
      row.coordonnees_ban ||
      row.coordonnees_gps ||
      row.geo_point_2d ||
      row.coordonnees ||
      null;
    let latitude =
      geo && typeof geo === "object" && Number.isFinite(Number(geo.lat))
        ? Number(geo.lat)
        : typeof commune.lat === "number"
          ? commune.lat
          : null;
    let longitude =
      geo &&
      typeof geo === "object" &&
      Number.isFinite(Number(geo.lon ?? geo.lng))
        ? Number(geo.lon ?? geo.lng)
        : typeof commune.lon === "number"
          ? commune.lon
          : null;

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
        if (typeof banCheck.longitude === "number") {
          longitude = banCheck.longitude;
        }
      } catch {
        // Conserver les données initiales sans inventer de valeur
      }
    }

    const id = `culture-gouv-${commune.code}-${slugify(nom)}`;

    const item = {
      id,
      idService: id,
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: subType,
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire:
        cleanText(row.tutelle || row.gestionnaire || "") ||
        `Commune / EPCI de ${commune.nom}`,
      telephone: formatPhoneFr(row.telephone || row.tel || "") || null,
      email: extractEmail(row.email || row.courriel || row.mail || "") || null,
      siteWeb:
        extractSiteWeb(row.site_internet || row.site_web || row.url || "") ||
        null,
      horaires: [],
      latitude,
      longitude,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Équipement culturel ou bibliothèque référencé par le Ministère de la Culture",
      source: {
        type: "ministere_culture",
        url: `https://data.culture.gouv.fr/explore/dataset/${dataset}/`,
      },
      sources: [
        {
          type: "ministere_culture",
          url: `https://data.culture.gouv.fr/explore/dataset/${dataset}/`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : Ministère de la Culture (${dataset})`,
        `Code INSEE : ${commune.code}`,
      ],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
    allDirectItems.push(item);
  }

  // 3. Annuaire Service-Public (médiathèques, bibliothèques, ludothèques, cinémas, théâtres, opéras, musées, écoles de musique, bibliobus/médiabus...)
  const spRecords = await fetchServicePublicCulture(cleanDept);

  for (const r of spRecords) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

    const codesInsee = parseCommuneCodes(r.code_insee_commune, cleanDept);
    const primaryCommune =
      codesInsee.map((code) => communesByCode.get(code)).find(Boolean) || null;
    if (!primaryCommune) continue;

    const subType = classifyCultureType(
      `${nom} ${r.information_complementaire || ""} ${r.type_organisme || ""}`
    );
    const isItinerant = subType === "bibliotheque_itinerante";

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

    const targetCommunes = isItinerant
      ? codesInsee.map((code) => communesByCode.get(code)).filter(Boolean)
      : [primaryCommune];

    for (const targetCommune of targetCommunes) {
      const dedupeKey = `${targetCommune.code}|${normalizeKeyPart(nom)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const communeStrict =
        !isItinerant && targetCommune.code === primaryCommune.code;
      const distKm = communeStrict
        ? 0
        : roundDistanceKm(
            haversineKm(
              targetCommune.lat,
              targetCommune.lon,
              latitude,
              longitude
            )
          );

      const id = `culture-${targetCommune.code}-${slugify(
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
        epciCode: primaryCommune.epciCode || null,
        communeStrict,
        distanceKm: distKm,
        gestionnaire:
          cleanText(r.affectataire || "") ||
          `Commune / EPCI de ${primaryCommune.nom}`,
        telephone,
        email,
        siteWeb,
        horaires,
        latitude:
          targetCommune.code === primaryCommune.code
            ? latitude
            : typeof targetCommune.lat === "number"
              ? targetCommune.lat
              : null,
        longitude:
          targetCommune.code === primaryCommune.code
            ? longitude
            : typeof targetCommune.lon === "number"
              ? targetCommune.lon
              : null,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: communeStrict ? "confirme" : "itinerant_rattache",
        motifRattachement: communeStrict
          ? "Équipement culturel ou bibliothèque implanté dans la commune (Annuaire Service-Public)"
          : `Bibliothèque / médiathèque itinérante ou rattachée (implantation : ${primaryCommune.nom})`,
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
        allDirectItems.push(item);
      }
    }
  }

  // 4. Rattachement élargi : équipements du même EPCI + médiathèques/bibliothèques/bibliobus au plus près (35 km, max 6)
  let proximityAttachedCommunes = 0;

  for (const commune of communesBase) {
    const existingList = byInsee.get(commune.code) || [];
    if (existingList.length > 0 || allDirectItems.length === 0) continue;

    const candidates = [];
    for (const srv of allDirectItems) {
      const dist = haversineKm(
        commune.lat,
        commune.lon,
        srv.latitude,
        srv.longitude
      );
      const sameEpci =
        Boolean(commune.epciCode) &&
        Boolean(srv.epciCode) &&
        commune.epciCode === srv.epciCode;

      if (dist <= MAX_PROXIMITE_KM || (sameEpci && dist <= 45)) {
        candidates.push({ srv, dist, sameEpci });
      }
    }

    if (candidates.length === 0) continue;

    candidates.sort((a, b) => {
      if (Math.abs(a.dist - b.dist) > 0.2) {
        return a.dist - b.dist;
      }
      if (a.sameEpci !== b.sameEpci) {
        return a.sameEpci ? -1 : 1;
      }
      const aRead = isReadingOrItinerant(a.srv.type) ? 0 : 1;
      const bRead = isReadingOrItinerant(b.srv.type) ? 0 : 1;
      return aRead - bRead;
    });

    const selected = [];
    const seenKeysProx = new Set();

    const nearestReading = candidates.find(({ srv }) =>
      isReadingOrItinerant(srv.type)
    );
    if (nearestReading) {
      const key = `${nearestReading.srv.implantationCommuneInsee}|${normalizeKeyPart(
        nearestReading.srv.nom
      )}`;
      seenKeysProx.add(key);
      selected.push(nearestReading);
    }

    for (const entry of candidates) {
      if (selected.length >= MAX_PROXIMITY_RESULTS) break;
      const key = `${entry.srv.implantationCommuneInsee}|${normalizeKeyPart(
        entry.srv.nom
      )}`;
      if (seenKeysProx.has(key)) continue;
      seenKeysProx.add(key);
      selected.push(entry);
    }

    selected.sort((a, b) => a.dist - b.dist);

    const attached = selected.map(({ srv, dist, sameEpci }) => {
      const distanceKm = roundDistanceKm(dist);
      const proxId = `culture-prox-${commune.code}-${slugify(
        `${srv.nom}-${srv.implantationCommuneInsee}`
      )}`;

      return {
        ...srv,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: sameEpci
          ? `Équipement culturel / médiathèque intercommunale (${
              commune.epciNom || "même EPCI"
            }) situé à ${srv.implantationCommuneNom}${
              typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
            }`
          : `Médiathèque / bibliothèque / équipement culturel de proximité situé à ${
              srv.implantationCommuneNom
            }${typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""}`,
        preuves: [
          ...(srv.preuves || []),
          `Rattachement ${sameEpci ? "intercommunal (EPCI)" : "de proximité"} : ${
            srv.implantationCommuneNom
          }${typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""}`,
        ],
      };
    });

    if (attached.length > 0) {
      byInsee.set(commune.code, attached);
      proximityAttachedCommunes += 1;
    }
  }

  // 5. Tri final strict du plus proche au plus loin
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
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${allDirectItems.length} équipements directs, ${proximityAttachedCommunes} communes complétées par EPCI/proximité — département ${cleanDept}).`
  );

  return byInsee;
}
