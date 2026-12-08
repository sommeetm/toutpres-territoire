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

// Exclure ce qui est déjà couvert par les collecteurs dédiés
const EXCLUDED_EXISTING_CATEGORIES_RE =
  /\b(mairie|hotel\s+de\s+ville|france\s+services?|gendarmerie|brigade\s+de\s+proximite|commissariat|police\s+nationale|police\s+municipale|la\s+poste|bureau\s+de\s+poste|agence\s+postale|relais\s+poste|centre\s+hospitalier|hopital|ehpad|decheterie)\b/;

const SERVICE_TYPES = [
  {
    type: "prefecture",
    re: /\b(prefecture|sous\s+prefecture)\b/,
  },
  {
    type: "finances_publiques",
    re: /\b(finances\s+publiques|service\s+des\s+impots|tresorerie|centre\s+des\s+impots|sip\b|sie\b)\b/,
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
];

function classifyServicePublic(record) {
  const nom = cleanText(record?.nom || "");
  const nomNorm = normalizeKeyPart(nom);
  if (!nomNorm) return null;

  // 1. Écarter les catégories déjà gérées ailleurs
  if (EXCLUDED_EXISTING_CATEGORIES_RE.test(nomNorm)) {
    return null;
  }

  // 2. Identifier le sous-type administratif
  for (const entry of SERVICE_TYPES) {
    if (entry.re.test(nomNorm)) {
      return entry.type;
    }
  }

  // 3. Autres services publics d'État / départementaux pertinents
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
  }

  let totalPublished = 0;
  for (const list of byInsee.values()) {
    list.sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
    totalPublished += list.length;
  }

  console.log(
    `[Service public] ${totalPublished} fiches publiées sur ${byInsee.size} communes (département ${cleanDept}).`
  );

  return byInsee;
}
