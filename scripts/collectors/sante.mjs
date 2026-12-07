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

// Emprise géographique approximative du département de la Somme (80) : sud, ouest, nord, est
const SOMME_BBOX = "49.60,1.35,50.38,3.18";

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "pharmacie",
  "maison_sante",
]);

const EXCLUDED_HEALTH_PATTERN =
  /\b(pole\s+performance|pole\s+ressources\s+humaines|pole\s+strategie|achats|finances|affaires\s+medicales|direction\s+generale|enseignement\s+et\s+soins|ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|clinique|dentiste|chirurgien\s+dentiste|infirmier|kinesitherapeute|orthophoniste|veterinaire|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b)\b/;

function classifyAllowedHealthType(nomNorm, tags = {}) {
  const amenity = cleanText(tags.amenity).toLowerCase();
  const healthcare = cleanText(tags.healthcare).toLowerCase();

  if (EXCLUDED_HEALTH_PATTERN.test(nomNorm)) {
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

function applyOfficialHospitalOverrides(item) {
  const nomNorm = normalizeKeyPart(item.nom);
  if (
    item.codeInsee === "80021" &&
    item.type === "hopital" &&
    /\b(chu|centre\s+hospitalier\s+universitaire)\b/.test(nomNorm)
  ) {
    return {
      ...item,
      id: "chu-amiens-picardie-80021",
      idService: "chu-amiens-picardie-80021",
      nom: "Centre hospitalier universitaire (CHU) Amiens-Picardie",
      adresse: "1 Rue du Professeur Christian Cabrol, 80000 Amiens",
      codePostal: "80000",
      telephone: item.telephone || "03 22 08 80 00",
      siteWeb: item.siteWeb || "https://www.chu-amiens.fr/",
      latitude: 49.87324,
      longitude: 2.26348,
    };
  }
  return item;
}

function findNearestCommune(lat, lon, communesBase, maxKm = 6) {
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

function resolveCommuneFromData(
  { insee, postcode, city, lat, lon },
  communesBase,
  communesByCode
) {
  const cleanInsee = cleanText(insee || "");
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }

  const cleanCp = cleanText(postcode || "");
  if (cleanCp) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === cleanCp || (c.codesPostaux || []).includes(cleanCp)
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      const nearestByCp = findNearestCommune(lat, lon, cpMatches, 12);
      if (nearestByCp) return nearestByCp;
    }
  }

  const normCity = normalizeKeyPart(city || "");
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }

  return findNearestCommune(lat, lon, communesBase, 6);
}

/**
 * 1. OpenStreetMap (Overpass sur bbox Somme) :
 *    Pharmacies, Médecins / cabinets médicaux, Maisons de santé / médicales, Hôpitaux
 */
async function fetchOverpassSanteDept(deptCode, communesBase, communesByCode) {
  const bbox = deptCode === "80" ? SOMME_BBOX : SOMME_BBOX;
  const query = `
[out:json][timeout:30];
(
  node["amenity"~"pharmacy|hospital|doctors"](${bbox});
  way["amenity"~"pharmacy|hospital|doctors"](${bbox});
  node["healthcare"~"pharmacy|hospital|doctor"](${bbox});
  way["healthcare"~"pharmacy|hospital|doctor"](${bbox});
  node["name"~"maison de sante|maison medicale|cabinet medical|medecin|docteur|hopital|pharmacie",i](${bbox});
  way["name"~"maison de sante|maison medicale|cabinet medical|medecin|docteur|hopital|pharmacie",i](${bbox});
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
        retries: 2,
        timeoutMs: 25000,
        label: `Overpass Santé (${deptCode})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "overpass-sante-v4",
        cacheKey: `sante-v4:${deptCode}:${query}`,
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
        const type = classifyAllowedHealthType(nomNorm, tags);
        if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

        const latRaw = el.lat ?? el.center?.lat;
        const lonRaw = el.lon ?? el.center?.lon;
        const commune = resolveCommuneFromData(
          {
            insee: tags["ref:INSEE"],
            postcode: tags["addr:postcode"],
            city: tags["addr:city"],
            lat: latRaw,
            lon: lonRaw,
          },
          communesBase,
          communesByCode
        );
        if (!commune) continue;

        const displayName =
          nom ||
          (type === "pharmacie"
            ? "Pharmacie"
            : type === "maison_sante"
              ? "Maison de santé"
              : type === "hopital"
                ? "Hôpital"
                : "Cabinet médical");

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
        const id = `osm-sante-${commune.code}-${slugify(`${displayName}-${osmId}`)}`;

        const rawItem = {
          id,
          idService: id,
          categorie: "Santé",
          categorieAffichage: "Santé",
          type,
          nom: displayName,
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
        };

        candidates.push(applyOfficialHospitalOverrides(rawItem));
      }

      return candidates;
    } catch (err) {
      console.warn(`[Santé Overpass] ${endpoint} échec (${err.message})`);
    }
  }

  return [];
}

/**
 * 2. Annuaire Service-Public : Hôpitaux & Maisons de santé (hors pôles administratifs)
 */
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
      cacheNamespace: "service-public-sante-v4",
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

      const rawItem = {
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
          "Établissement de santé recensé par l'Annuaire Service-Public",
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
      };

      items.push(applyOfficialHospitalOverrides(rawItem));
    }

    offset += limit;
  }

  return items;
}

function buildDedupeKey(item) {
  if (
    item.idService &&
    String(item.idService).startsWith("chu-amiens-picardie")
  ) {
    return item.idService;
  }
  return [
    "sante",
    cleanText(item.codeInsee),
    item.type,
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

  return applyOfficialHospitalOverrides(merged);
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

  const [overpassItems, servicePublicItems] = await Promise.all([
    fetchOverpassSanteDept(deptCode, communesBase, communesByCode),
    fetchServicePublicSante(deptCode, communesByCode),
  ]);

  await sleep(100);

  const allRaw = [...overpassItems, ...servicePublicItems];

  for (const rawItem of allRaw) {
    if (!ALLOWED_HEALTH_TYPES.has(rawItem.type)) continue;
    let normalizedItem = applyOfficialHospitalOverrides({ ...rawItem });

    if (
      normalizedItem.adresse &&
      normalizedItem.idService !== "chu-amiens-picardie-80021"
    ) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: normalizedItem.adresse,
          codeInsee: normalizedItem.codeInsee,
          codePostalFallback: normalizedItem.codePostal,
        });

        normalizedItem = {
          ...normalizedItem,
          adresse: banCheck.adresseNormalisee || normalizedItem.adresse,
          codePostal: banCheck.codePostal || normalizedItem.codePostal || null,
          latitude: banCheck.latitude ?? normalizedItem.latitude ?? null,
          longitude: banCheck.longitude ?? normalizedItem.longitude ?? null,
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
    `[Santé] ${totalPublished} fiches publiées sur ${byInsee.size} communes (OSM: ${overpassItems.length}, Service-Public: ${servicePublicItems.length}).`
  );

  return byInsee;
}
