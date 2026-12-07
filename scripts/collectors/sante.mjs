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
import { fetchTextWithRetry, fetchWithRetry, sleep } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "pharmacie",
  "maison_sante",
]);

const FINESS_TYPE_MAP = {
  "620": "pharmacie",
  "355": "hopital",
  "101": "hopital",
  "292": "hopital",
  "603": "maison_sante",
};

// Jeu FINESS géolocalisé sur data.gouv.fr (resource ID)
const FINESS_RESOURCE_ID = "28419378-6809-4628-9218-4821f310d8b1";
const FINESS_CSV_URL =
  "https://www.data.gouv.fr/fr/datasets/r/28419378-6809-4628-9218-4821f310d8b1";

function classifyAllowedHealthType(nomNorm, tags = {}) {
  const amenity = cleanText(tags.amenity).toLowerCase();
  const healthcare = cleanText(tags.healthcare).toLowerCase();

  if (
    /\b(ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|clinique|dentiste|chirurgien\s+dentiste|infirmier|kinesitherapeute|orthophoniste|veterinaire|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b)\b/.test(
      nomNorm
    )
  ) {
    return null;
  }

  if (
    amenity === "pharmacy" ||
    healthcare === "pharmacy" ||
    /\bpharmacie\b/.test(nomNorm)
  ) {
    return "pharmacie";
  }

  if (
    amenity === "hospital" ||
    healthcare === "hospital" ||
    /\b(chu\b|ch\b|centre\s+hospitalier|hopital)\b/.test(nomNorm)
  ) {
    return "hopital";
  }

  if (
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante)\b/.test(
      nomNorm
    )
  ) {
    return "maison_sante";
  }

  if (
    amenity === "doctors" ||
    healthcare === "doctor" ||
    /\b(medecin|docteur|cabinet\s+medical|cabinets\s+medicaux|omnipraticien|generaliste)\b/.test(
      nomNorm
    )
  ) {
    return "medecin";
  }

  return null;
}

function findNearestCommune(lat, lon, communesBase, maxKm = 8) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dLat = ((c.lat - lat) * Math.PI) / 180;
    const dLon = ((c.lon - lon) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((c.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const dist = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
}

function resolveCommuneFromTags(tags, lat, lon, communesBase, communesByCode) {
  const insee = cleanText(tags["ref:INSEE"] || "");
  if (insee && communesByCode.has(insee)) {
    return communesByCode.get(insee);
  }

  const postcode = cleanText(tags["addr:postcode"] || "");
  if (postcode) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === postcode || (c.codesPostaux || []).includes(postcode)
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      const nearestByCp = findNearestCommune(lat, lon, cpMatches, 15);
      if (nearestByCp) return nearestByCp;
    }
  }

  const city = normalizeKeyPart(tags["addr:city"] || "");
  if (city) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === city);
    if (match) return match;
  }

  return findNearestCommune(lat, lon, communesBase, 8);
}

function parseDelimitedLine(line, delimiter) {
  const fields = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields.map((f) => cleanText(f));
}

function buildFinessServiceItem(row, commune) {
  const cateCode = cleanText(
    row.categetab || row.code_categorie || row.categ || ""
  );
  const nomBrut = cleanText(
    row.rs || row.raison_sociale || row.rslongue || row.nom || ""
  );
  const nomNorm = normalizeKeyPart(nomBrut);

  let type = FINESS_TYPE_MAP[cateCode] || classifyAllowedHealthType(nomNorm);
  if (!type || !ALLOWED_HEALTH_TYPES.has(type)) return null;

  if (
    type === "hopital" &&
    !/\b(chu\b|ch\b|centre\s+hospitalier|hopital)\b/.test(nomNorm) &&
    !/^(355|101|292)$/.test(cateCode)
  ) {
    return null;
  }

  const finessId = cleanText(
    row.nofinesset || row.finess || row.id_finess || ""
  );
  const nom =
    nomBrut ||
    (type === "pharmacie"
      ? "Pharmacie"
      : type === "maison_sante"
        ? "Maison de santé"
        : "Hôpital");

  const voie = cleanText(
    [
      row.numvoie || row.numero_voie,
      row.typvoie || row.type_voie,
      row.voie || row.libelle_voie,
    ]
      .filter(Boolean)
      .join(" ")
  );
  const cp =
    cleanText(row.ligneacheminement?.slice(0, 5) || row.code_postal || "") ||
    commune.codePostal;
  const adresse =
    cleanText([voie, cp, commune.nom].filter(Boolean).join(" ")) ||
    `${commune.codePostal || ""} ${commune.nom}`.trim();

  const telRaw = cleanText(row.telephone || row.tel || "");
  const telephone = formatPhoneFr(telRaw) || null;

  const latNum = Number(String(row.coordx || row.latitude || "").replace(",", "."));
  const lonNum = Number(String(row.coordy || row.longitude || "").replace(",", "."));
  const lat = Number.isFinite(latNum) && latNum !== 0 ? Number(latNum.toFixed(6)) : commune.lat;
  const lon = Number.isFinite(lonNum) && lonNum !== 0 ? Number(lonNum.toFixed(6)) : commune.lon;

  const id = finessId
    ? `finess-${finessId}`
    : `finess-${commune.code}-${slugify(`${nom}-${adresse}`)}`;

  return {
    id,
    idService: finessId ? `finess:${finessId}` : id,
    categorie: "Santé",
    categorieAffichage: "Santé",
    type,
    nom,
    commune: commune.nom,
    codeInsee: commune.code,
    codePostal: cp || null,
    adresse,
    implantationCommuneInsee: commune.code,
    implantationCommuneNom: commune.nom,
    communeStrict: true,
    gestionnaire: `Commune de ${commune.nom}`,
    telephone,
    email: null,
    siteWeb: null,
    latitude: lat,
    longitude: lon,
    siret: null,
    osmId: null,
    statutVerification: "confirme",
    rattachement: "confirme",
    motifRattachement:
      "Établissement de santé officiel recensé dans le fichier FINESS",
    source: {
      type: "finess",
      url: "https://www.data.gouv.fr/",
    },
    sources: [
      {
        type: "finess",
        url: "https://www.data.gouv.fr/",
        ...(finessId ? { id: finessId } : {}),
        dateCollecte: COLLECT_DATE,
      },
    ],
    dateCollecte: COLLECT_DATE,
    preuves: [
      "Source : Fichier FINESS (data.gouv.fr)",
      ...(finessId ? [`FINESS : ${finessId}`] : []),
      `Code INSEE : ${commune.code}`,
    ],
  };
}

async function fetchFinessFromTabularApi(deptCode, communesByCode) {
  const items = [];
  const pageSize = 200;
  let page = 1;

  while (page <= 15) {
    const url = `https://tabular-api.data.gouv.fr/api/resources/${FINESS_RESOURCE_ID}/data/?page=${page}&page_size=${pageSize}&departement__exact=${encodeURIComponent(
      deptCode
    )}`;
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 15000,
      label: `FINESS Tabular API (${deptCode}, page=${page})`,
      cacheNamespace: "finess-sante",
      cacheKey: `finess-tab:${deptCode}:p${page}`,
      cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
    });
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    if (rows.length === 0) break;

    for (const row of rows) {
      const insee = cleanText(
        row.departement && row.commune
          ? `${row.departement}${String(row.commune).padStart(3, "0")}`
          : row.code_commune || row.insee || ""
      );
      const commune = communesByCode.get(insee);
      if (!commune) continue;

      const item = buildFinessServiceItem(row, commune);
      if (item) items.push(item);
    }

    if (rows.length < pageSize) break;
    page += 1;
  }

  return items;
}

async function fetchFinessFromCsvFallback(deptCode, communesByCode) {
  const res = await fetchTextWithRetry(FINESS_CSV_URL, {
    retries: 2,
    timeoutMs: 45000,
    label: `FINESS CSV (${deptCode})`,
    cacheNamespace: "finess-sante-csv",
    cacheKey: `finess-csv:${deptCode}`,
    cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
  });

  const text = await res.text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];

  const delimiter = lines[0].includes(";") ? ";" : ",";
  const headers = parseDelimitedLine(lines[0], delimiter).map((h) =>
    normalizeKeyPart(h).replace(/\s+/g, "_")
  );

  const items = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseDelimitedLine(lines[i], delimiter);
    const row = {};
    for (let c = 0; c < headers.length; c++) {
      row[headers[c]] = vals[c] ?? "";
    }

    const deptVal = cleanText(row.departement || "");
    const insee = cleanText(
      row.code_commune ||
        row.insee ||
        (deptVal && row.commune
          ? `${deptVal}${String(row.commune).padStart(3, "0")}`
          : "")
    );

    if (deptVal && deptVal !== deptCode && !insee.startsWith(deptCode)) {
      continue;
    }

    const commune = communesByCode.get(insee);
    if (!commune) continue;

    const item = buildFinessServiceItem(row, commune);
    if (item) items.push(item);
  }

  return items;
}

async function fetchFinessSante(deptCode, communesByCode) {
  try {
    const apiItems = await fetchFinessFromTabularApi(deptCode, communesByCode);
    if (apiItems.length > 0) return apiItems;
  } catch (err) {
    console.warn(`[Santé FINESS API] Repli CSV : ${err.message}`);
  }

  try {
    return await fetchFinessFromCsvFallback(deptCode, communesByCode);
  } catch (err) {
    console.warn(`[Santé FINESS CSV] Indisponible : ${err.message}`);
    return [];
  }
}

async function fetchServicePublicSante(deptCode, communesByCode) {
  const items = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public Santé (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-sante",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const insee = cleanText(r.code_insee_commune);
      const commune = communesByCode.get(insee);
      if (!commune) continue;

      const nom = cleanText(r.nom || "");
      const nomNorm = normalizeKeyPart(nom);
      if (!nomNorm) continue;

      const type = classifyAllowedHealthType(nomNorm);
      if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

      let telephone = null;
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = formatPhoneFr(tels[0].valeur) || null;
        }
      } catch {
        telephone = null;
      }

      const email =
        extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
        null;
      const siteWeb = extractSiteWeb(r.site_internet) || null;
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const adresseBrute =
        formatServicePublicAddress(r.adresse) ||
        `${commune.codePostal || ""} ${commune.nom}`.trim();

      const id = `sp-sante-${insee}-${slugify(nom)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type,
        nom,
        commune: commune.nom,
        codeInsee: insee,
        codePostal: commune.codePostal || null,
        adresse: adresseBrute,
        implantationCommuneInsee: insee,
        implantationCommuneNom: commune.nom,
        communeStrict: true,
        gestionnaire:
          cleanText(r.affectataire || "") || `Commune de ${commune.nom}`,
        telephone,
        email,
        siteWeb,
        latitude: commune.lat,
        longitude: commune.lon,
        ...(horaires.length > 0 ? { horaires } : {}),
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Établissement / professionnel de santé recensé par l'Annuaire Service-Public",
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
          `Code INSEE : ${insee}`,
          ...(email ? [`Courriel : ${email}`] : []),
        ],
      });
    }

    offset += limit;
  }

  return items;
}

async function fetchOverpassSanteDept(deptCode, communesBase, communesByCode) {
  const query = `
[out:json][timeout:25];
area["ISO3166-2"="FR-${deptCode}"]["admin_level"="6"]->.dept;
(
  node["amenity"~"pharmacy|hospital|doctors"](area.dept);
  way["amenity"~"pharmacy|hospital|doctors"](area.dept);
  node["healthcare"~"pharmacy|hospital|doctor"](area.dept);
  way["healthcare"~"pharmacy|hospital|doctor"](area.dept);
  node["name"~"maison de sante|maison medicale|cabinet medical|medecin|docteur|hopital|pharmacie",i](area.dept);
  way["name"~"maison de sante|maison medicale|cabinet medical|medecin|docteur|hopital|pharmacie",i](area.dept);
);
out center tags;
  `.trim();

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 1,
        timeoutMs: 18000,
        label: `Overpass Santé (${deptCode})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "overpass-sante",
        cacheKey: `sante-v2:${deptCode}:${query}`,
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      });

      const json = await res.json();
      const elements = Array.isArray(json.elements) ? json.elements : [];
      const candidates = [];

      for (const el of elements) {
        const tags = el.tags || {};
        const amenity = cleanText(tags.amenity).toLowerCase();
        const healthcare = cleanText(tags.healthcare).toLowerCase();

        let nom = cleanText(tags.name || tags["name:fr"] || "");
        if (!nom) {
          if (amenity === "pharmacy" || healthcare === "pharmacy") {
            nom = "Pharmacie";
          } else if (amenity === "hospital" || healthcare === "hospital") {
            nom = "Hôpital";
          } else if (amenity === "doctors" || healthcare === "doctor") {
            nom = "Cabinet médical";
          }
        }

        const nomNorm = normalizeKeyPart(nom);
        if (!nomNorm) continue;

        const type = classifyAllowedHealthType(nomNorm, tags);
        if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

        const latRaw = el.lat ?? el.center?.lat;
        const lonRaw = el.lon ?? el.center?.lon;
        const commune = resolveCommuneFromTags(
          tags,
          latRaw,
          lonRaw,
          communesBase,
          communesByCode
        );
        if (!commune) continue;

        const voie = cleanText(
          [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]]
            .filter(Boolean)
            .join(" ")
        );
        const cp = cleanText(tags["addr:postcode"]) || commune.codePostal;
        const ville = cleanText(tags["addr:city"]) || commune.nom;
        const adresseBrute = cleanText(
          [voie, cp, ville].filter(Boolean).join(" ")
        );
        const osmId = `${el.type}/${el.id}`;
        const id = `osm-sante-${commune.code}-${slugify(`${nom}-${osmId}`)}`;

        candidates.push({
          id,
          idService: id,
          categorie: "Santé",
          categorieAffichage: "Santé",
          type,
          nom,
          commune: commune.nom,
          codeInsee: commune.code,
          codePostal: cp || null,
          adresse:
            adresseBrute || `${commune.codePostal || ""} ${commune.nom}`.trim(),
          implantationCommuneInsee: commune.code,
          implantationCommuneNom: commune.nom,
          communeStrict: true,
          gestionnaire:
            cleanText(tags.operator || "") || `Commune de ${commune.nom}`,
          telephone:
            formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
          email:
            extractEmail(tags.email || tags["contact:email"] || "") || null,
          siteWeb:
            extractSiteWeb(tags.website || tags["contact:website"] || "") ||
            null,
          latitude:
            typeof latRaw === "number" ? Number(latRaw.toFixed(6)) : commune.lat,
          longitude:
            typeof lonRaw === "number" ? Number(lonRaw.toFixed(6)) : commune.lon,
          siret: null,
          osmId,
          statutVerification: "confirme",
          rattachement: "confirme",
          motifRattachement:
            "Établissement / professionnel de santé recensé via OpenStreetMap",
          source: {
            type: "openstreetmap",
            url: `https://www.openstreetmap.org/${osmId}`,
          },
          sources: [
            {
              type: "openstreetmap",
              url: `https://www.openstreetmap.org/${osmId}`,
              osmId,
              dateCollecte: COLLECT_DATE,
            },
          ],
          dateCollecte: COLLECT_DATE,
          preuves: [
            `Source : OpenStreetMap (${osmId})`,
            `Code INSEE : ${commune.code}`,
          ],
        });
      }

      return candidates;
    } catch {
      // Essayer le miroir Overpass suivant
    }
  }

  return [];
}

function buildDedupeKey(item) {
  if (item.idService && String(item.idService).startsWith("finess:")) {
    return item.idService;
  }
  return [
    "sante",
    cleanText(item.codeInsee),
    normalizeKeyPart(item.nom),
    normalizeKeyPart(item.adresse),
  ].join("|");
}

function mergeItems(existing, incoming) {
  const merged = { ...existing };
  merged.sources = [...(existing.sources || [])];
  for (const src of incoming.sources || []) {
    if (!merged.sources.some((s) => s.type === src.type && s.url === src.url)) {
      merged.sources.push(src);
    }
  }

  merged.preuves = Array.from(
    new Set([...(existing.preuves || []), ...(incoming.preuves || [])])
  );

  if (!merged.osmId && incoming.osmId) merged.osmId = incoming.osmId;
  if (!merged.telephone && incoming.telephone)
    merged.telephone = incoming.telephone;
  if (!merged.email && incoming.email) merged.email = incoming.email;
  if (!merged.siteWeb && incoming.siteWeb) merged.siteWeb = incoming.siteWeb;
  if (
    (!merged.horaires || merged.horaires.length === 0) &&
    incoming.horaires?.length
  ) {
    merged.horaires = incoming.horaires;
  }

  merged.statutVerification = "confirme";
  merged.rattachement = "confirme";

  return merged;
}

function getHealthPriority(type) {
  const order = {
    hopital: 0,
    maison_sante: 1,
    medecin: 2,
    pharmacie: 3,
  };
  return order[type] ?? 99;
}

export async function collectSante(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const dedupeMap = new Map();

  const [finessItems, servicePublicItems, overpassItems] = await Promise.all([
    fetchFinessSante(deptCode, communesByCode),
    fetchServicePublicSante(deptCode, communesByCode),
    fetchOverpassSanteDept(deptCode, communesBase, communesByCode),
  ]);

  await sleep(100);

  // Priorité aux données officielles FINESS, puis Service-Public, puis OSM
  const allRaw = [...finessItems, ...servicePublicItems, ...overpassItems];

  for (const rawItem of allRaw) {
    if (!ALLOWED_HEALTH_TYPES.has(rawItem.type)) continue;
    let normalizedItem = { ...rawItem };

    if (rawItem.adresse) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: rawItem.adresse,
          codeInsee: rawItem.codeInsee,
          codePostalFallback: rawItem.codePostal,
        });

        normalizedItem = {
          ...rawItem,
          adresse: banCheck.adresseNormalisee || rawItem.adresse,
          codePostal: banCheck.codePostal || rawItem.codePostal || null,
          latitude: banCheck.latitude ?? rawItem.latitude ?? null,
          longitude: banCheck.longitude ?? rawItem.longitude ?? null,
        };
      } catch {
        // Conserver les coordonnées initiales si la BAN ne répond pas
      }
    }

    const key = buildDedupeKey(normalizedItem);
    if (dedupeMap.has(key)) {
      dedupeMap.set(key, mergeItems(dedupeMap.get(key), normalizedItem));
    } else {
      dedupeMap.set(key, normalizedItem);
    }
  }

  let totalPublished = 0;
  for (const item of dedupeMap.values()) {
    if (item.statutVerification === "non_confirme") continue;
    const list = byInsee.get(item.codeInsee) || [];
    list.push(item);
    byInsee.set(item.codeInsee, list);
    totalPublished += 1;
  }

  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const diff = getHealthPriority(a.type) - getHealthPriority(b.type);
      if (diff !== 0) return diff;
      return a.nom.localeCompare(b.nom, "fr");
    });
  }

  console.log(
    `[Santé] ${totalPublished} fiches publiées sur ${byInsee.size} communes (FINESS: ${finessItems.length}, Service-Public: ${servicePublicItems.length}, OSM: ${overpassItems.length}).`
  );

  return byInsee;
}
