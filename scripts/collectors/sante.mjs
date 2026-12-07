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
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "pharmacie",
  "maison_sante",
]);

function classifyAllowedHealthType(nomNorm, tags = {}) {
  const amenity = cleanText(tags.amenity).toLowerCase();
  const healthcare = cleanText(tags.healthcare).toLowerCase();

  // Exclusions explicites (ARS, CPAM, médecine du travail, labos, etc.)
  if (
    /\b(ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|clinique|dentiste|chirurgien\s+dentiste|infirmier|kinesitherapeute|orthophoniste|veterinaire|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b)\b/.test(
      nomNorm
    )
  ) {
    return null;
  }

  // 1. Pharmacies
  if (
    amenity === "pharmacy" ||
    healthcare === "pharmacy" ||
    /\bpharmacie\b/.test(nomNorm)
  ) {
    return "pharmacie";
  }

  // 2. Hôpitaux
  if (
    amenity === "hospital" ||
    healthcare === "hospital" ||
    /\b(chu\b|ch\b|centre\s+hospitalier|hopital)\b/.test(nomNorm)
  ) {
    return "hopital";
  }

  // 3. Maisons de santé & maisons médicales
  if (
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante)\b/.test(
      nomNorm
    )
  ) {
    return "maison_sante";
  }

  // 4. Médecins & cabinets médicaux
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

  const [servicePublicItems, overpassItems] = await Promise.all([
    fetchServicePublicSante(deptCode, communesByCode),
    fetchOverpassSanteDept(deptCode, communesBase, communesByCode),
  ]);

  await sleep(100);

  const allRaw = [...servicePublicItems, ...overpassItems];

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
    `[Santé] ${totalPublished} fiches publiées (hôpitaux, médecins/cabinets médicaux, maisons de santé/médicales, pharmacies) sur ${byInsee.size} communes (Service-Public: ${servicePublicItems.length}, OSM: ${overpassItems.length}).`
  );

  return byInsee;
}
