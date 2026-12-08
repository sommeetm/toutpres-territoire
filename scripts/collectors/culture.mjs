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

function classifyCultureType(rawType, rawName) {
  const combined = normalizeKeyPart(`${rawType || ""} ${rawName || ""}`);
  if (/\bmediatheque\b/.test(combined)) return "mediatheque";
  if (/\b(bibliotheque|point\s+lecture|ludotheque)\b/.test(combined)) {
    return "bibliotheque";
  }
  if (/\bmusee\b/.test(combined)) return "musee";
  if (/\bcinema\b/.test(combined)) return "cinema";
  if (
    /\b(theatre|scene|spectacle|auditorium|conservatoire|ecole\s+de\s+musique|zenith|cirque)\b/.test(
      combined
    )
  ) {
    return "spectacle_musique";
  }
  return "lieu_culturel";
}

function isAllowedCulturalEquipment(rawType, rawName) {
  const combined = normalizeKeyPart(`${rawType || ""} ${rawName || ""}`);
  if (!combined) return false;
  if (
    /\b(mairie|office\s+de\s+tourisme|syndicat\s+d\s*initiative|monument\s+historique|eglise|chapelle|cimetiere)\b/.test(
      combined
    )
  ) {
    return false;
  }
  return /\b(bibliotheque|mediatheque|point\s+lecture|ludotheque|musee|cinema|theatre|centre\s+culturel|espace\s+culturel|salle\s+de\s+spectacle|conservatoire|zenith|cirque|archives)\b/.test(
    combined
  );
}

async function fetchCultureGouvDataset(datasetId, deptCode, label, cacheNamespace) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  // Sur data.culture.gouv.fr, le champ INSEE standard est `code_insee` (et `code_postal` en secours)
  const whereClause = `startswith(code_insee, "${deptCode}") OR startswith(code_postal, "${deptCode}")`;

  while (offset < total && pages < 100) {
    pages += 1;
    const where = encodeURIComponent(whereClause);
    const url = `https://data.culture.gouv.fr/api/explore/v2.1/catalog/datasets/${datasetId}/records?where=${where}&limit=${limit}&offset=${offset}`;

    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `${label} (offset=${offset})`,
        cacheNamespace,
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });

      const json = await res.json();
      total = json.total_count ?? 0;
      const pageRecords = Array.isArray(json.results) ? json.results : [];
      if (pageRecords.length === 0) break;

      records.push(...pageRecords);
      offset += limit;
    } catch (err) {
      console.warn(`[${CATEGORY_LABEL}] Échec sur ${label} : ${err.message}`);
      break;
    }
  }

  return records;
}

function extractRecordInsee(r, deptCode, communesByNameNorm) {
  const candidates = [
    r.code_insee,
    r.code_insee_commune,
    r.insee,
    r.com_code,
  ];
  for (const raw of candidates) {
    const code = cleanText(Array.isArray(raw) ? raw[0] : raw);
    if (/^\d{5}$/.test(code) && code.startsWith(deptCode)) {
      return code;
    }
  }
  const cityNorm = normalizeKeyPart(
    r.commune || r.ville || r.libelle_commune || r.nom_commune || ""
  );
  if (cityNorm && communesByNameNorm.has(cityNorm)) {
    return communesByNameNorm.get(cityNorm).code;
  }
  return null;
}

function extractRecordCoords(r) {
  const geo =
    r.coordonnees_ban ||
    r.coordonnees_gps ||
    r.geo_point_2d ||
    r.coordonnees ||
    null;
  if (geo && typeof geo === "object") {
    const lat = Number(geo.lat ?? geo.latitude);
    const lon = Number(geo.lon ?? geo.lng ?? geo.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return { lat, lon };
    }
  }
  const lat = Number(r.latitude ?? r.lat);
  const lon = Number(r.longitude ?? r.lon ?? r.lng);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return { lat, lon };
  }
  return { lat: null, lon: null };
}

async function fetchOverpassCultureFallback(deptCode) {
  const query = `
[out:json][timeout:25];
area["ISO3166-2"="FR-${deptCode}"][admin_level=6]->.dept;
(
  nwr["amenity"="library"](area.dept);
  nwr["tourism"="museum"](area.dept);
  nwr["amenity"="theatre"](area.dept);
  nwr["amenity"="cinema"](area.dept);
  nwr["amenity"="arts_centre"](area.dept);
);
out center tags;
`.trim();

  try {
    const res = await fetchWithRetry("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: `data=${encodeURIComponent(query)}`,
      retries: 2,
      timeoutMs: 25000,
      label: `Overpass Culture (${deptCode})`,
      cacheNamespace: "overpass-culture-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });
    const json = await res.json();
    return Array.isArray(json.elements) ? json.elements : [];
  } catch (err) {
    console.warn(`[${CATEGORY_LABEL}] Overpass indisponible : ${err.message}`);
    return [];
  }
}

function findNearestCommune(lat, lon, communesBase) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    const d = haversineKm(lat, lon, c.lat, c.lon);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return bestDist <= 12 ? best : null;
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

  // 1. Bibliothèques publiques (Ministère de la Culture)
  const bibRecords = await fetchCultureGouvDataset(
    "adresses-des-bibliotheques-publiques",
    cleanDept,
    `Culture Bibliothèques (${cleanDept})`,
    "culture-bib-v2"
  );

  // 2. Basilic — Lieux et équipements culturels
  const basilicRecords = await fetchCultureGouvDataset(
    "base-des-lieux-et-des-equipements-culturels",
    cleanDept,
    `Culture Basilic (${cleanDept})`,
    "culture-basilic-v2"
  );

  const combinedRaw = [
    ...bibRecords.map((r) => ({
      r,
      sourceDataset: "adresses-des-bibliotheques-publiques",
      forceBib: true,
    })),
    ...basilicRecords.map((r) => ({
      r,
      sourceDataset: "base-des-lieux-et-des-equipements-culturels",
      forceBib: false,
    })),
  ];

  for (const { r, sourceDataset, forceBib } of combinedRaw) {
    const insee = extractRecordInsee(r, cleanDept, communesByNameNorm);
    if (!insee) continue;

    const commune = communesByCode.get(insee);
    if (!commune) continue;

    const rawType = cleanText(
      r.type_equipement_ou_lieu ||
        r.type_bibliotheque ||
        r.type ||
        r.domaine ||
        ""
    );
    const nom = cleanText(
      r.nom ||
        r.nom_de_l_etablissement ||
        r.libelle_bibliotheque ||
        r.nom_du_lieu ||
        (forceBib ? `Bibliothèque de ${commune.nom}` : "")
    );
    if (!nom) continue;

    if (!forceBib && !isAllowedCulturalEquipment(rawType, nom)) {
      continue;
    }

    const dedupeKey = `${insee}|${normalizeKeyPart(nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const subType = classifyCultureType(rawType, nom);
    const telephone = formatPhoneFr(r.telephone || r.tel || "") || null;
    const email = extractEmail(r.email || r.courriel || r.mail) || null;
    const siteWeb =
      extractSiteWeb(r.site_internet || r.url || r.site_web) || null;
    const horaires = extractHoraires(
      r.horaires || r.plage_ouverture || r.ouverture
    );

    const rawAddress = cleanText(
      [
        r.adresse || r.numero_voie || r.voie || "",
        r.code_postal || commune.codePostal || "",
        r.commune || r.ville || commune.nom || "",
      ]
        .filter(Boolean)
        .join(" ")
    );

    let adresse =
      rawAddress || `${commune.codePostal || ""} ${commune.nom}`.trim() || null;
    let codePostal =
      cleanText(r.code_postal || "") || commune.codePostal || null;
    const coords = extractRecordCoords(r);
    let latitude =
      coords.lat ?? (typeof commune.lat === "number" ? commune.lat : null);
    let longitude =
      coords.lon ?? (typeof commune.lon === "number" ? commune.lon : null);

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
      type: subType,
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
        cleanText(r.tutelle || r.gestionnaire || "") ||
        `Commune / EPCI de ${commune.nom}`,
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
        "Équipement culturel ou bibliothèque référencé par le Ministère de la Culture",
      source: {
        type: "ministere_culture",
        url: `https://data.culture.gouv.fr/explore/dataset/${sourceDataset}/`,
      },
      sources: [
        {
          type: "ministere_culture",
          url: `https://data.culture.gouv.fr/explore/dataset/${sourceDataset}/`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : Ministère de la Culture (${sourceDataset})`,
        `Code INSEE : ${commune.code}`,
        ...(horaires.length > 0
          ? [`Horaires : ${horaires.length} plage(s)`]
          : []),
      ],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
    allDirectItems.push(item);
  }

  // 3. Complément OpenStreetMap (Overpass) pour les équipements locaux absents des bases nationales
  const osmElements = await fetchOverpassCultureFallback(cleanDept);
  for (const el of osmElements) {
    const tags = el.tags || {};
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const cityNorm = normalizeKeyPart(tags["addr:city"] || "");
    const commune =
      (cityNorm && communesByNameNorm.get(cityNorm)) ||
      findNearestCommune(lat, lon, communesBase);
    if (!commune) continue;

    const rawType =
      tags.amenity || tags.tourism || "";
    const defaultLabel =
      rawType === "library"
        ? `Bibliothèque de ${commune.nom}`
        : rawType === "museum"
          ? `Musée de ${commune.nom}`
          : rawType === "cinema"
            ? `Cinéma de ${commune.nom}`
            : rawType === "theatre"
              ? `Théâtre de ${commune.nom}`
              : `Espace culturel de ${commune.nom}`;

    const nom = cleanText(tags.name || defaultLabel);
    const dedupeKey = `${commune.code}|${normalizeKeyPart(nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const subType = classifyCultureType(rawType, nom);
    const telephone =
      formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null;
    const email =
      extractEmail(tags.email || tags["contact:email"] || "") || null;
    const siteWeb =
      extractSiteWeb(tags.website || tags["contact:website"] || "") || null;

    const street = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse =
      cleanText(
        [
          street,
          tags["addr:postcode"] || commune.codePostal || "",
          tags["addr:city"] || commune.nom,
        ]
          .filter(Boolean)
          .join(" ")
      ) || `${commune.codePostal || ""} ${commune.nom}`.trim();

    const id = `culture-osm-${commune.code}-${slugify(nom)}`;

    const item = {
      id,
      idService: id,
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: subType,
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: cleanText(tags["addr:postcode"] || "") || commune.codePostal || null,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: cleanText(tags.operator || "") || `Commune / EPCI de ${commune.nom}`,
      telephone,
      email,
      siteWeb,
      horaires: [],
      latitude: lat,
      longitude: lon,
      siret: null,
      osmId: `${el.type}/${el.id}`,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Équipement culturel ou bibliothèque référencé dans OpenStreetMap",
      source: {
        type: "openstreetmap",
        url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        "Source : OpenStreetMap",
        `Code INSEE : ${commune.code}`,
      ],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
    allDirectItems.push(item);
  }

  // 4. Rattachement de proximité pour les communes sans équipement sur place (rayon 15 km, max 4 résultats)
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
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${allDirectItems.length} équipements directs, ${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
