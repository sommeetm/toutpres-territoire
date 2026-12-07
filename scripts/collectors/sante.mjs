import fs from "node:fs/promises";
import path from "node:path";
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
const RAW_SANTE_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "sante-somme-raw.json"
);

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "pharmacie",
  "maison_sante",
]);

const EXCLUDED_HEALTH_PATTERN =
  /\b(pole\s+performance|pole\s+ressources\s+humaines|pole\s+strategie|achats|finances|affaires\s+medicales|direction\s+generale|enseignement\s+et\s+soins|ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|clinique|dentiste|chirurgien\s+dentiste|infirmier|kinesitherapeute|orthophoniste|veterinaire|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b)\b/;

function normalizeStreetKey(rawStreet) {
  return normalizeKeyPart(rawStreet || "")
    .replace(/\b(rue|av|avenue|bd|boulevard|pl|place|all|allee|che|chemin|imp|impasse)\b/g, " ")
    .replace(/\b(de|du|des|la|le|les|l)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyAllowedHealthType(nomNorm) {
  if (!nomNorm || EXCLUDED_HEALTH_PATTERN.test(nomNorm)) {
    return null;
  }

  if (/\bpharmacie\b/.test(nomNorm)) {
    return "pharmacie";
  }

  if (/\b(chu\b|ch\b|centre\s+hospitalier|hopital)\b/.test(nomNorm)) {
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
    /\b(medecin|docteur|cabinet\s+medical|cabinets\s+medicaux|omnipraticien|generaliste)\b/.test(
      nomNorm
    )
  ) {
    return "medecin";
  }

  return null;
}

function applyOfficialHealthOverrides(item) {
  const nomNorm = normalizeKeyPart(item.nom);

  // 1. CHU Amiens-Picardie : nom et adresse officiels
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

  // 2. Maison médicale Sana Terra à Hangest-en-Santerre (80413 / CP 80134)
  if (
    item.codeInsee === "80413" &&
    item.type === "maison_sante" &&
    /\bsana\s+terra\b/.test(nomNorm)
  ) {
    return {
      ...item,
      id: "maison-medicale-sana-terra-80413",
      idService: "maison-medicale-sana-terra-80413",
      nom: "Maison médicale Sana Terra",
      adresse: "11 Rue du Quesnel, 80134 Hangest-en-Santerre",
      codePostal: "80134",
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

function resolveCommune({ postcode, city, lat = null, lon = null }, communesBase) {
  const cleanCp = cleanText(postcode || "");
  if (cleanCp) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === cleanCp || (c.codesPostaux || []).includes(cleanCp)
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      const normCity = normalizeKeyPart(city || "");
      if (normCity) {
        const exactCity = cpMatches.find(
          (c) => normalizeKeyPart(c.nom) === normCity
        );
        if (exactCity) return exactCity;
      }
      const nearestByCp = findNearestCommune(lat, lon, cpMatches, 15);
      if (nearestByCp) return nearestByCp;
      return cpMatches[0];
    }
  }

  const normCity = normalizeKeyPart(city || "");
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }

  return null;
}

async function readPreExtractedSanteCache() {
  try {
    const raw = await fs.readFile(RAW_SANTE_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      ameli: Array.isArray(parsed?.ameli) ? parsed.ameli : [],
      finess: Array.isArray(parsed?.finess) ? parsed.finess : [],
    };
  } catch {
    return { ameli: [], finess: [] };
  }
}

function buildItemsFromPreExtracted({ ameli, finess }, communesBase) {
  const items = [];
  const cabinetsByAddr = new Map();

  // 1. Traitement Ameli : Pharmacies (specialite_code == "50") + Médecins généralistes (specialite_code == "01")
  for (const row of ameli) {
    const commune = resolveCommune(
      { postcode: row.code_postal, city: row.ville },
      communesBase
    );
    if (!commune) continue;

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const complementClean = cleanText(row.complement || "");
    const raisonSocialeClean = cleanText(row.raison_sociale || "");
    const tel = formatPhoneFr(row.telephone || "") || null;

    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );

    if (row.specialite_code === "50") {
      const nomPharma =
        raisonSocialeClean ||
        cleanText(
          [row.prenom, row.nom].filter(Boolean).join(" ")
        ) ||
        "Pharmacie";
      const id = `ameli-pharma-${commune.code}-${slugify(`${nomPharma}-${adresseAffichee}`)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "pharmacie",
        nom: nomPharma,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: cp,
        adresse: adresseAffichee || `${cp} ${commune.nom}`,
        implantationCommuneInsee: commune.code,
        implantationCommuneNom: commune.nom,
        communeStrict: true,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone: tel,
        email: null,
        siteWeb: null,
        latitude: commune.lat,
        longitude: commune.lon,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Pharmacie recensée dans l'Annuaire Santé Ameli (data.gouv.fr)",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli (spécialité Pharmacien)",
          `Code INSEE : ${commune.code}`,
        ],
      });
    } else if (row.specialite_code === "01") {
      const praticien = cleanText(
        [
          row.civilite ? (row.civilite === "M" ? "Dr" : row.civilite === "F" ? "Dr" : "") : "Dr",
          row.prenom,
          row.nom,
        ]
          .filter(Boolean)
          .join(" ")
      );

      const streetNorm = normalizeStreetKey(voieClean || commune.nom);
      const cabKey = `${commune.code}|${streetNorm}`;

      if (!cabinetsByAddr.has(cabKey)) {
        cabinetsByAddr.set(cabKey, {
          commune,
          cp,
          adresse: adresseAffichee || `${cp} ${commune.nom}`,
          voieClean,
          telephone: tel,
          praticiens: new Set(),
          structureLabels: new Set(),
        });
      }

      const cab = cabinetsByAddr.get(cabKey);
      if (!cab.telephone && tel) cab.telephone = tel;
      if (praticien) cab.praticiens.add(praticien);

      const combinedContext = `${complementClean} ${raisonSocialeClean}`.trim();
      const normContext = normalizeKeyPart(combinedContext);
      if (
        /\b(maison\s+de\s+sante|maison\s+medicale|msp|pole\s+de\s+sante|sana\s+terra)\b/.test(
          normContext
        )
      ) {
        cab.structureLabels.add(combinedContext);
      }
    }
  }

  // Création des fiches Cabinets médicaux + éventuelles Maisons médicales identifiées à l'adresse
  for (const [cabKey, cab] of cabinetsByAddr.entries()) {
    const praticiensList = Array.from(cab.praticiens);
    const nomCabinet =
      praticiensList.length === 1
        ? `Cabinet médical — ${praticiensList[0]} (Médecin généraliste)`
        : praticiensList.length > 1
          ? `Cabinet médical (${praticiensList.length} médecins généralistes : ${praticiensList.slice(0, 3).join(", ")}${praticiensList.length > 3 ? "…" : ""})`
          : `Cabinet médical — Médecin généraliste (${cab.commune.nom})`;

    const cabId = `ameli-cabinet-${cab.commune.code}-${slugify(cabKey)}`;

    items.push({
      id: cabId,
      idService: cabId,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type: "medecin",
      nom: nomCabinet,
      commune: cab.commune.nom,
      codeInsee: cab.commune.code,
      codePostal: cab.cp,
      adresse: cab.adresse,
      implantationCommuneInsee: cab.commune.code,
      implantationCommuneNom: cab.commune.nom,
      communeStrict: true,
      gestionnaire: `Commune de ${cab.commune.nom}`,
      telephone: cab.telephone,
      email: null,
      siteWeb: null,
      latitude: cab.commune.lat,
      longitude: cab.commune.lon,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Cabinet de médecine générale recensé dans l'Annuaire Santé Ameli",
      source: {
        type: "ameli",
        url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
      },
      sources: [
        {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        "Source : Annuaire Santé Ameli (spécialité Médecin généraliste)",
        `Code INSEE : ${cab.commune.code}`,
        ...(praticiensList.length > 0
          ? [`Praticiens : ${praticiensList.join(", ")}`]
          : []),
      ],
    });

    // Si une maison médicale / maison de santé apparaît explicitement à cette adresse
    if (cab.structureLabels.size > 0) {
      const labels = Array.from(cab.structureLabels);
      const hasSanaTerra = labels.some((l) =>
        /\bsana\s+terra\b/i.test(l)
      );
      const maisonNom = hasSanaTerra
        ? "Maison médicale Sana Terra"
        : cleanText(labels[0]);
      const maisonId = `maison-sante-${cab.commune.code}-${slugify(cabKey)}`;

      items.push({
        id: maisonId,
        idService: maisonId,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "maison_sante",
        nom: maisonNom,
        commune: cab.commune.nom,
        codeInsee: cab.commune.code,
        codePostal: cab.cp,
        adresse: cab.adresse,
        implantationCommuneInsee: cab.commune.code,
        implantationCommuneNom: cab.commune.nom,
        communeStrict: true,
        gestionnaire: `Commune de ${cab.commune.nom}`,
        telephone: cab.telephone,
        email: null,
        siteWeb: null,
        latitude: cab.commune.lat,
        longitude: cab.commune.lon,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Maison médicale / maison de santé identifiée via l'Annuaire Santé Ameli",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli",
          `Code INSEE : ${cab.commune.code}`,
        ],
      });
    }
  }

  // 2. Traitement FINESS : Hôpitaux, Maisons de santé, Pharmacies (hors pôles administratifs)
  for (const row of finess) {
    const nomBrut = cleanText(row.denomination || "");
    const nomNorm = normalizeKeyPart(nomBrut);
    const type = classifyAllowedHealthType(nomNorm);
    if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

    const commune = resolveCommune(
      { postcode: row.code_postal, city: row.ville },
      communesBase
    );
    if (!commune) continue;

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );
    const finessNum = cleanText(row.num_finess || "");
    const id = finessNum
      ? `finess-${finessNum}`
      : `finess-${commune.code}-${slugify(`${nomBrut}-${adresseAffichee}`)}`;

    items.push({
      id,
      idService: finessNum ? `finess:${finessNum}` : id,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type,
      nom: nomBrut,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: cp,
      adresse: adresseAffichee || `${cp} ${commune.nom}`,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: null,
      email: null,
      siteWeb: null,
      latitude: commune.lat,
      longitude: commune.lon,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Structure de santé active recensée dans FINESS (data.gouv.fr)",
      source: {
        type: "finess",
        url: "https://www.data.gouv.fr/datasets/finess-structures-1",
      },
      sources: [
        {
          type: "finess",
          url: "https://www.data.gouv.fr/datasets/finess-structures-1",
          ...(finessNum ? { id: finessNum } : {}),
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        "Source : FINESS Structures (data.gouv.fr)",
        ...(finessNum ? [`FINESS : ${finessNum}`] : []),
        `Code INSEE : ${commune.code}`,
      ],
    });
  }

  return items;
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
      cacheNamespace: "service-public-sante-v5",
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
      });
    }

    offset += limit;
  }

  return items;
}

function buildDedupeKey(item) {
  if (
    item.idService &&
    (String(item.idService).startsWith("chu-amiens-picardie") ||
      String(item.idService).startsWith("maison-medicale-sana-terra"))
  ) {
    return item.idService;
  }
  return [
    "sante",
    cleanText(item.codeInsee),
    item.type,
    normalizeStreetKey(item.adresse || item.nom),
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

  return applyOfficialHealthOverrides(merged);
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

  const [rawCache, servicePublicItems] = await Promise.all([
    readPreExtractedSanteCache(),
    fetchServicePublicSante(deptCode, communesByCode),
  ]);

  await sleep(50);

  const preExtractedItems = buildItemsFromPreExtracted(rawCache, communesBase);
  const allRaw = [...preExtractedItems, ...servicePublicItems];

  for (const rawItem of allRaw) {
    if (!ALLOWED_HEALTH_TYPES.has(rawItem.type)) continue;
    let normalizedItem = applyOfficialHealthOverrides({ ...rawItem });

    const isProtectedOverride =
      normalizedItem.idService === "chu-amiens-picardie-80021" ||
      normalizedItem.idService === "maison-medicale-sana-terra-80413";

    if (normalizedItem.adresse && !isProtectedOverride) {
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
    `[Santé] ${totalPublished} fiches publiées sur ${byInsee.size} communes (Ameli+FINESS: ${preExtractedItems.length}, Service-Public: ${servicePublicItems.length}).`
  );

  return byInsee;
}
