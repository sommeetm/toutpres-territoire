import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Bibliothèque & culture";
const MAX_PROXIMITE_KM = 15;
const MAX_PROXIMITY_RESULTS = 4;

const CULTURE_RE =
  /\b(bibliotheque|mediatheque|point\s+lecture|ludotheque|musee|cinema|theatre|conservatoire|ecole\s+de\s+musique|centre\s+culturel|espace\s+culturel|salle\s+de\s+spectacle|archives\s+departementales|archives\s+municipales)\b/;

const EXCLUDED_RE =
  /\b(mairie|hotel\s+de\s+ville|office\s+de\s+tourisme|syndicat\s+d\s*initiative|gendarmerie|commissariat|police|la\s+poste|decheterie|hopital|clinique)\b/;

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
  if (/\bmediatheque\b/.test(norm)) return "mediatheque";
  if (/\b(bibliotheque|point\s+lecture|ludotheque)\b/.test(norm)) {
    return "bibliotheque";
  }
  if (/\bmusee\b/.test(norm)) return "musee";
  if (/\bcinema\b/.test(norm)) return "cinema";
  if (
    /\b(theatre|conservatoire|ecole\s+de\s+musique|spectacle)\b/.test(norm)
  ) {
    return "spectacle_musique";
  }
  return "lieu_culturel";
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

async function fetchServicePublicCulture(deptCode) {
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
      label: `Service-Public Culture (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-culture-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const nom = cleanText(r?.nom || "");
      const nomNorm = normalizeKeyPart(nom);
      if (!nomNorm) continue;
      if (EXCLUDED_RE.test(nomNorm)) continue;
      if (CULTURE_RE.test(nomNorm)) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

async function fetchDataGouvLibraries(deptCode) {
  const resourceId = "5c3538da9ce2e7459c6d765a";
  const rows = [];
  let page = 1;
  const pageSize = 200;

  while (page <= 20) {
    const url = `https://tabular-api.data.gouv.fr/api/resources/${resourceId}/data/?page=${page}&page_size=${pageSize}`;
    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `DataGouv Bibliothèques (${deptCode}, page=${page})`,
        cacheNamespace: "datagouv-bib-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });

      const json = await res.json();
      const dataRows = Array.isArray(json.data) ? json.data : [];
      if (dataRows.length === 0) break;

      for (const row of dataRows) {
        const insee = cleanText(
          row.code_insee || row.insee || row.code_insee_commune || ""
        );
        const cp = cleanText(row.code_postal || row.cp || "");
        if (
          (insee && insee.startsWith(deptCode)) ||
          (cp && cp.startsWith(deptCode))
        ) {
          rows.push(row);
        }
      }

      if (!json.links?.next) break;
      page += 1;
    } catch (err) {
      console.warn(
        `[${CATEGORY_LABEL}] Source complémentaire data.gouv.fr ignorée : ${err.message}`
      );
      break;
    }
  }

  return rows;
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

  // 1. Annuaire Service-Public (bibliothèques, médiathèques, musées, conservatoires, théâtres, archives...)
  const spRecords = await fetchServicePublicCulture(cleanDept);

  for (const r of spRecords) {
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

    const rawAddr = cleanText(
      typeof r.adresse === "string"
        ? r.adresse
        : Array.isArray(r.adresse)
          ? r.adresse
              .map((a) =>
                [a?.numero_voie, a?.type_voie, a?.nom_voie, a?.code_postal, a?.nom_commune]
                  .filter(Boolean)
                  .join(" ")
              )
              .join(" ")
          : ""
    );

    let adresse =
      rawAddr || `${commune.codePostal || ""} ${commune.nom}`.trim() || null;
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

    const id = `culture-${commune.code}-${slugify(nom)}`;

    const item = {
      id,
      idService: id,
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: classifyCultureType(nom),
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire:
        cleanText(r.affectataire || "") || `Commune / EPCI de ${commune.nom}`,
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
        "Équipement culturel ou bibliothèque référencé dans l'Annuaire Service-Public",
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
        ...(horaires.length > 0 ? [`Horaires : ${horaires.length} plage(s)`] : []),
      ],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
    allDirectItems.push(item);
  }

  // 2. Complément bibliothèques publiques territoriales (data.gouv.fr)
  const libRows = await fetchDataGouvLibraries(cleanDept);
  for (const row of libRows) {
    const rawInsee = cleanText(
      row.code_insee || row.insee || row.code_insee_commune || ""
    );
    const cityNorm = normalizeKeyPart(
      row.commune || row.ville || row.nom_commune || ""
    );
    const commune =
      (rawInsee && communesByCode.get(rawInsee)) ||
      (cityNorm && communesByNameNorm.get(cityNorm)) ||
      null;
    if (!commune) continue;

    const nom = cleanText(
      row.nom ||
        row.nom_bibliotheque ||
        row.libelle ||
        `Bibliothèque de ${commune.nom}`
    );
    if (!nom) continue;

    const dedupeKey = `${commune.code}|${normalizeKeyPart(nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const rawAddr = cleanText(
      [row.adresse, row.code_postal || commune.codePostal, commune.nom]
        .filter(Boolean)
        .join(" ")
    );
    let adresse =
      rawAddr || `${commune.codePostal || ""} ${commune.nom}`.trim() || null;
    let codePostal = cleanText(row.code_postal || "") || commune.codePostal || null;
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

    const id = `culture-bib-${commune.code}-${slugify(nom)}`;

    const item = {
      id,
      idService: id,
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: classifyCultureType(nom),
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire:
        cleanText(row.tutelle || row.gestionnaire || "") ||
        `Commune / EPCI de ${commune.nom}`,
      telephone: formatPhoneFr(row.telephone || row.tel || "") || null,
      email: extractEmail(row.email || row.courriel || "") || null,
      siteWeb: extractSiteWeb(row.site_web || row.url || "") || null,
      horaires: [],
      latitude,
      longitude,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Bibliothèque territoriale référencée sur data.gouv.fr",
      source: {
        type: "data_gouv_fr",
        url: "https://www.data.gouv.fr/",
      },
      sources: [
        {
          type: "data_gouv_fr",
          url: "https://www.data.gouv.fr/",
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: ["Source : data.gouv.fr (Bibliothèques)", `Code INSEE : ${commune.code}`],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
    allDirectItems.push(item);
  }

  // 3. Rattachement de proximité (rayon 15 km, max 4 résultats, priorité aux bibliothèques/médiathèques)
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
      if (dist <= MAX_PROXIMITE_KM) {
        candidates.push({ srv, dist });
      }
    }

    if (candidates.length === 0) continue;
    candidates.sort((a, b) => a.dist - b.dist);

    const selected = [];
    const seenKeysProx = new Set();

    const nearestBib = candidates.find(
      ({ srv }) => srv.type === "bibliotheque" || srv.type === "mediatheque"
    );
    if (nearestBib) {
      const key = `${nearestBib.srv.implantationCommuneInsee}|${normalizeKeyPart(
        nearestBib.srv.nom
      )}`;
      seenKeysProx.add(key);
      selected.push(nearestBib);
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

    const attached = selected.map(({ srv, dist }) => {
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
        rattachement: "proximite",
        motifRattachement: `Équipement culturel / bibliothèque de proximité situé à ${srv.implantationCommuneNom}${
          typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
        }`,
        preuves: [
          ...(srv.preuves || []),
          `Rattachement de proximité : ${srv.implantationCommuneNom}${
            typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
          }`,
        ],
      };
    });

    if (attached.length > 0) {
      byInsee.set(commune.code, attached);
      proximityAttachedCommunes += 1;
    }
  }

  // 4. Tri final strict du plus proche au plus loin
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
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${allDirectItems.length} équipements directs, ${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
