import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";
const MAX_SERVICES_PER_COMMUNE = Number(
  process.env.MAX_SERVICES_PER_COMMUNE || 120
);
const ALLOW_INCOMPLETE_WRITE = process.env.FORCE_INCOMPLETE_WRITE === "1";
const EXPECTED_COMMUNES_BY_DEPT = {
  "80": 771,
};

function getOutputPath(deptCode) {
  if (deptCode === "80") {
    return path.join(process.cwd(), "public", "data", "territoire-somme.json");
  }
  return path.join(
    process.cwd(),
    "public",
    "data",
    `territoire-${deptCode}.json`
  );
}

function cleanText(val) {
  return String(val ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bplace d l'Église\b/gi, "place de l'Église")
    .trim();
}

function slugify(str) {
  return cleanText(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeKeyPart(val) {
  return cleanText(val)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatPhoneFr(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  let national = digits;
  if (digits.startsWith("33") && digits.length === 11) {
    national = "0" + digits.slice(2);
  }
  if (national.length === 10) {
    return national.match(/.{1,2}/g).join(" ");
  }
  return cleanText(raw);
}

function hasStreetInAddress(adresse, communeNom = "", codePostal = "") {
  const addr = cleanText(adresse);
  if (!addr) return false;
  let stripped = addr;
  if (codePostal) {
    stripped = stripped.replace(new RegExp(`\\b${codePostal}\\b`, "g"), "");
  }
  stripped = stripped.replace(/\b\d{5}\b/g, "");
  if (communeNom) {
    const normComm = normalizeKeyPart(communeNom);
    const normStripped = normalizeKeyPart(stripped);
    if (normStripped === normComm) return false;
    stripped = stripped.replace(
      new RegExp(communeNom.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      ""
    );
  }
  stripped = cleanText(stripped.replace(/[,;-]/g, " "));
  return stripped.length >= 4;
}

function findDeptColumn(columns = []) {
  const candidates = [
    "dep",
    "dept",
    "departement",
    "code_departement",
    "code departement",
    "num_dep",
    "numdep",
    "code_dept",
  ];
  for (const col of columns) {
    const k = normalizeKeyPart(col);
    if (candidates.includes(k)) return col;
  }
  return (
    columns.find((col) => {
      const k = normalizeKeyPart(col);
      return k.includes("departement") || k.startsWith("code dep");
    }) || null
  );
}

const BPE_CODE_LABELS = {
  A206: { categorie: "La Poste", label: "Bureau de poste" },
  A207: { categorie: "La Poste", label: "Relais poste" },
  A208: { categorie: "La Poste", label: "Agence postale communale" },
  F307: {
    categorie: "Bibliothèque & culture",
    label: "Bibliothèque / Médiathèque",
  },
  F312: {
    categorie: "Bibliothèque & culture",
    label: "Lieu d'exposition et médiation culturelle",
  },
  F313: { categorie: "Bibliothèque & culture", label: "Espace culturel" },
  G104: { categorie: "Tourisme & accueil", label: "Office de tourisme" },
  D101: {
    categorie: "Santé & urgences",
    label: "Établissement de santé (court séjour)",
  },
  D106: { categorie: "Santé & urgences", label: "Service d'urgences" },
  D107: { categorie: "Santé & urgences", label: "Maternité" },
  D108: { categorie: "Santé & urgences", label: "Centre de santé" },
  D113: {
    categorie: "Santé & urgences",
    label: "Maison de santé pluridisciplinaire",
  },
  D201: { categorie: "Santé & urgences", label: "Médecin généraliste" },
  D232: { categorie: "Santé & urgences", label: "Infirmier" },
  D233: {
    categorie: "Santé & urgences",
    label: "Masseur-kinésithérapeute",
  },
  D221: { categorie: "Santé & urgences", label: "Chirurgien-dentiste" },
  D301: { categorie: "Santé & urgences", label: "Pharmacie" },
  D302: {
    categorie: "Santé & urgences",
    label: "Laboratoire d'analyses médicales",
  },
};

function mapBpeCodeOrLabel(typequRaw, libelleRaw = "") {
  const code = cleanText(typequRaw).toUpperCase();
  if (BPE_CODE_LABELS[code]) {
    return BPE_CODE_LABELS[code];
  }
  if (/^D[123]\d{2}$/.test(code)) {
    return {
      categorie: "Santé & urgences",
      label: cleanText(libelleRaw) || `Équipement de santé (${code})`,
    };
  }
  const cat = normalizeServiceCategory(typequRaw, libelleRaw);
  return {
    categorie: cat,
    label: cleanText(libelleRaw) || cleanText(typequRaw) || "Équipement public",
  };
}

function normalizeServiceCategory(pivot, nom = "") {
  const p = normalizeKeyPart(`${pivot || ""} ${nom || ""}`);

  if (p.includes("france services") || p.includes("msap")) {
    return "France Services";
  }
  if (p.includes("mairie")) {
    return "Mairie & démarches";
  }
  if (
    p.includes("gendarmerie") ||
    p.includes("commissariat") ||
    p.includes("police")
  ) {
    return "Gendarmerie & police";
  }
  if (
    p.includes("decheterie") ||
    p.includes("dechetterie") ||
    p.includes("point de collecte de dechets")
  ) {
    return "Déchèterie";
  }
  if (p.includes("poste") || p.includes("courrier") || p.includes("postal")) {
    return "La Poste";
  }
  if (
    p.includes("hopital") ||
    p.includes("clinique") ||
    p.includes("sante") ||
    p.includes("urgence") ||
    p.includes("medical") ||
    p.includes("medecin") ||
    p.includes("infirmier") ||
    p.includes("kinesitherapeute") ||
    p.includes("dentiste") ||
    p.includes("pharmacie") ||
    p.includes("officine") ||
    p.includes("sage femme") ||
    p.includes("orthophoniste") ||
    p.includes("podologue") ||
    p.includes("psychologue")
  ) {
    return "Santé & urgences";
  }
  if (
    p.includes("office tourisme") ||
    p.includes("syndicat initiative") ||
    p.includes("tourisme")
  ) {
    return "Tourisme & accueil";
  }
  if (
    p.includes("bibliotheque") ||
    p.includes("mediatheque") ||
    p.includes("ludotheque") ||
    p.includes("culture")
  ) {
    return "Bibliothèque & culture";
  }
  return "Service public";
}

function normalizeCategoryKey(cat) {
  const norm = normalizeKeyPart(cat);
  if (!norm) return "";
  if (norm.includes("decheter") || norm.includes("recycl")) {
    return "decheterie";
  }
  return norm.replace(/s\b/g, "");
}

function getDedupeSignature(srv) {
  const catKey = normalizeCategoryKey(srv.categorie) || "service-public";
  const inseeKey = cleanText(srv.implantationCommuneInsee) || "sans-insee";
  const nomNorm = normalizeKeyPart(srv.nom);
  const commNorm = normalizeKeyPart(srv.implantationCommuneNom);

  if (
    catKey === "mairie & demarche" &&
    !nomNorm.includes("annexe") &&
    !nomNorm.includes("quartier") &&
    !nomNorm.includes("deleguee")
  ) {
    return `mairie-principale|${inseeKey}`;
  }

  if (catKey === "la poste") {
    const cleanPoste = nomNorm
      .replace(commNorm, "")
      .replace(
        /\b(la poste|poste|annexe|agence postale|communale|bureau de|relais|mairie|ap|rp)\b/g,
        ""
      )
      .replace(/\s+/g, " ")
      .trim();
    if (!cleanPoste) {
      return `poste-commune|${inseeKey}`;
    }
  }

  if (catKey === "decheterie") {
    const cleanDech = nomNorm
      .replace(/\(.*?\)/g, "")
      .replace(/\b(decheterie|dechetterie|de|du|des|d|l)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return `decheterie|${inseeKey}|${cleanDech || "principale"}`;
  }

  const cleanNom = nomNorm
    .replace(commNorm, "")
    .replace(/\b(de|du|des|d|l|le|la|les)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return `${catKey}|${inseeKey}|${cleanNom || nomNorm}`;
}

function buildServiceId(srv, fallbackIndex = 0) {
  const sig = getDedupeSignature(srv);
  return slugify(sig) || `srv-${fallbackIndex}`;
}

function scoreServiceCompleteness(srv) {
  let score = 0;
  const sourceNorm = normalizeKeyPart(srv.source);
  const nomNorm = normalizeKeyPart(srv.nom);

  if (sourceNorm.includes("service public")) score += 40;
  else if (sourceNorm.includes("la poste")) score += 38;
  else if (sourceNorm.includes("basilic")) score += 35;
  else if (sourceNorm.includes("sinoe")) score += 35;
  else if (sourceNorm.includes("finess")) score += 32;
  else if (sourceNorm.includes("bpe")) score += 25;
  else if (sourceNorm.includes("openstreetmap")) score += 15;

  if (
    nomNorm &&
    !/^(service public|equipement public|etablissement de sante)$/.test(nomNorm)
  ) {
    score += 12;
  }

  if (hasStreetInAddress(srv.adresse, srv.implantationCommuneNom, "")) {
    score += 30;
  } else if (cleanText(srv.adresse)) {
    score += 5;
  }

  if (Array.isArray(srv.horaires) && srv.horaires.length > 0) score += 15;
  if (cleanText(srv.telephone)) score += 10;
  if (cleanText(srv.siteWeb)) score += 10;
  if (cleanText(srv.gestionnaire)) score += 5;
  if (cleanText(srv.collectiviteCompetente)) score += 5;

  return score;
}

function isGenericOrFallbackName(nom, communeNom = "") {
  const n = normalizeKeyPart(nom);
  const c = normalizeKeyPart(communeNom);
  if (!n) return true;
  const withoutCommune = c ? normalizeKeyPart(n.replace(c, "")) : n;
  return [
    "mairie",
    "la poste",
    "poste",
    "bibliotheque",
    "mediatheque",
    "bibliotheque mediatheque",
    "pharmacie",
    "cabinet medical",
    "medecin",
    "service public",
    "equipement public",
  ].includes(withoutCommune);
}

function mergeTwoServices(primary, secondary) {
  const bestAddress = hasStreetInAddress(
    primary.adresse,
    primary.implantationCommuneNom
  )
    ? primary.adresse
    : hasStreetInAddress(secondary.adresse, secondary.implantationCommuneNom)
    ? secondary.adresse
    : primary.adresse || secondary.adresse;

  const bestNom =
    isGenericOrFallbackName(primary.nom, primary.implantationCommuneNom) &&
    !isGenericOrFallbackName(secondary.nom, secondary.implantationCommuneNom)
      ? secondary.nom
      : primary.nom || secondary.nom;

  const bestHoraires =
    primary.horaires && primary.horaires.length > 0
      ? primary.horaires
      : secondary.horaires && secondary.horaires.length > 0
      ? secondary.horaires
      : undefined;

  const mergedPreuves = Array.from(
    new Set([...(primary.preuves || []), ...(secondary.preuves || [])])
  );

  return {
    ...secondary,
    ...primary,
    nom: bestNom,
    adresse: bestAddress,
    telephone: primary.telephone || secondary.telephone || "",
    siteWeb: primary.siteWeb || secondary.siteWeb || "",
    collectiviteCompetente:
      primary.collectiviteCompetente || secondary.collectiviteCompetente || "",
    gestionnaire: primary.gestionnaire || secondary.gestionnaire || "",
    perimetreDesserte:
      primary.perimetreDesserte || secondary.perimetreDesserte || undefined,
    ...(bestHoraires ? { horaires: bestHoraires } : {}),
    preuves: mergedPreuves,
  };
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = cleanText(val).match(/^(\d{1,2})[:hH](\d{2})(?::\d{2})?$/);
  if (!m) return cleanText(val);
  const hh = m[1].padStart(2, "0");
  const mm = m[2];
  return `${hh}h${mm}`;
}

const OSM_DAY_MAP = {
  mo: "Lundi",
  tu: "Mardi",
  we: "Mercredi",
  th: "Jeudi",
  fr: "Vendredi",
  sa: "Samedi",
  su: "Dimanche",
};

function translateOsmDayToken(token) {
  const clean = cleanText(token).toLowerCase();
  if (OSM_DAY_MAP[clean]) return OSM_DAY_MAP[clean];
  const rangeMatch = clean.match(
    /^(mo|tu|we|th|fr|sa|su)\s*-\s*(mo|tu|we|th|fr|sa|su)$/
  );
  if (rangeMatch) {
    return `${OSM_DAY_MAP[rangeMatch[1]]} au ${OSM_DAY_MAP[rangeMatch[2]]}`;
  }
  return "";
}

function parseOsmOpeningHours(raw) {
  const input = cleanText(raw);
  if (!input) return [];

  if (input.toLowerCase() === "24/7") {
    return ["Ouvert 24h/24, 7j/7"];
  }

  const rules = input
    .split(";")
    .map((r) => cleanText(r))
    .filter(Boolean);

  const lines = [];

  for (const rule of rules) {
    const low = rule.toLowerCase();

    if (
      low.startsWith("ph ") ||
      low === "ph off" ||
      /^\d{4}\b/.test(low) ||
      low.endsWith(" off") ||
      low.endsWith(" closed")
    ) {
      continue;
    }

    const match = rule.match(
      /^([A-Za-z,\-\s]+?)\s+(\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2})*)$/
    );
    if (!match) continue;

    const daysPart = cleanText(match[1]);
    const timesPart = cleanText(match[2]);

    const dayLabels = daysPart
      .split(",")
      .map((d) => translateOsmDayToken(d))
      .filter(Boolean);

    if (dayLabels.length === 0) continue;

    const formattedRanges = timesPart
      .split(",")
      .map((slot) => {
        const parts = slot.split("-").map((p) => formatHeureCourte(p));
        return parts.length === 2 && parts[0] && parts[1]
          ? `${parts[0]} - ${parts[1]}`
          : "";
      })
      .filter(Boolean);

    if (formattedRanges.length === 0) continue;

    lines.push(`${dayLabels.join(", ")} : ${formattedRanges.join(" / ")}`);
  }

  return Array.from(new Set(lines)).slice(0, 12);
}

function extractHoraires(raw) {
  if (!raw) return [];
  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      if (/\b(mo|tu|we|th|fr|sa|su|ph)\b/i.test(trimmed)) {
        return parseOsmOpeningHours(trimmed);
      }
      return trimmed
        .split(/\n|;|\|/)
        .map((s) => cleanText(s))
        .filter(Boolean)
        .slice(0, 12);
    }
  }

  const lines = [];
  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const clean = cleanText(entry);
      if (clean) lines.push(clean);
      return;
    }
    if (Array.isArray(entry)) {
      for (const sub of entry) pushEntry(sub);
      return;
    }
    if (typeof entry === "object") {
      const jourDebutRaw =
        entry.nom_jour_debut ??
        entry.jour_debut ??
        entry.nom_jour ??
        entry.jour ??
        entry.jours ??
        entry.jour_semaine ??
        entry.libelle_jour ??
        entry.day ??
        "";
      const jourFinRaw = entry.nom_jour_fin ?? entry.jour_fin ?? "";

      const jourDebut = Array.isArray(jourDebutRaw)
        ? jourDebutRaw.map(cleanText).filter(Boolean).join(", ")
        : cleanText(jourDebutRaw);
      const jourFinStr = Array.isArray(jourFinRaw)
        ? jourFinRaw.map(cleanText).filter(Boolean).join(", ")
        : cleanText(jourFinRaw);

      const jourFin =
        jourFinStr && jourFinStr !== jourDebut ? `au ${jourFinStr}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1Debut = formatHeureCourte(
        entry.valeur_heure_debut_1 ?? entry.heure_debut_1 ?? entry.debut_1
      );
      const h1Fin = formatHeureCourte(
        entry.valeur_heure_fin_1 ?? entry.heure_fin_1 ?? entry.fin_1
      );
      const h2Debut = formatHeureCourte(
        entry.valeur_heure_debut_2 ?? entry.heure_debut_2 ?? entry.debut_2
      );
      const h2Fin = formatHeureCourte(
        entry.valeur_heure_fin_2 ?? entry.heure_fin_2 ?? entry.fin_2
      );

      const plage1 = h1Debut && h1Fin ? `${h1Debut} - ${h1Fin}` : "";
      const plage2 = h2Debut && h2Fin ? `${h2Debut} - ${h2Fin}` : "";
      const heuresCalc = [plage1, plage2].filter(Boolean).join(" / ");

      const heures =
        heuresCalc ||
        (typeof entry.heures === "string" ? cleanText(entry.heures) : "") ||
        (typeof entry.horaires === "string" ? cleanText(entry.horaires) : "");

      const txt = cleanText([jour, heures].filter(Boolean).join(" : "));
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushEntry(item);
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 12);
}

function normalizeUrlCandidate(val) {
  const s = cleanText(val);
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(s)) return `https://${s}`;
  return "";
}

function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const direct = normalizeUrlCandidate(raw);
    if (direct) return direct;
    try {
      return extractSiteWeb(JSON.parse(raw));
    } catch {
      return "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const candidate = extractSiteWeb(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "url", "lien", "site", "href"]) {
      if (typeof raw[key] === "string") {
        const candidate = normalizeUrlCandidate(raw[key]);
        if (candidate) return candidate;
      }
    }
  }
  return "";
}

function resolveCommuneImplantation(fields, communesBase, deptCode) {
  if (fields.insee) {
    const byInsee = communesBase.find((c) => c.code === fields.insee);
    if (byInsee) return byInsee;
  }

  const normComm = normalizeKeyPart(fields.commune);
  if (normComm) {
    const exact = communesBase.find(
      (c) => normalizeKeyPart(c.nom) === normComm
    );
    if (exact) return exact;

    const sameCp = communesBase.find(
      (c) =>
        fields.cp &&
        (c.codesPostaux || [c.codePostal]).includes(fields.cp) &&
        (normalizeKeyPart(c.nom).includes(normComm) ||
          normComm.includes(normalizeKeyPart(c.nom)))
    );
    if (sameCp) return sameCp;
  }

  if (fields.cp && fields.cp.startsWith(deptCode)) {
    const matchesCp = communesBase.filter((c) =>
      (c.codesPostaux || [c.codePostal]).includes(fields.cp)
    );
    if (matchesCp.length === 1) return matchesCp[0];
  }

  return null;
}

function findNearestCommuneByCoords(lat, lon, communesBase, maxKm = 5) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let minDist = Infinity;

  for (const c of communesBase) {
    const dLat = ((c.lat - lat) * Math.PI) / 180;
    const dLon = ((c.lon - lon) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((c.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const dist = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    if (dist < minDist) {
      minDist = dist;
      best = c;
    }
  }

  return minDist <= maxKm ? best : null;
}

function matchEpciFromLabel(label, epcisCatalog, communeFallback = null) {
  const norm = normalizeKeyPart(label);
  if (!norm) return null;

  for (const epci of epcisCatalog.values()) {
    const normEpci = normalizeKeyPart(epci.nom);
    if (
      normEpci &&
      (normEpci === norm ||
        (norm.length >= 6 && normEpci.includes(norm)) ||
        (normEpci.length >= 6 && norm.includes(normEpci)))
    ) {
      return epci;
    }
  }

  if (communeFallback?.epciCode && communeFallback?.epciNom) {
    const normFallback = normalizeKeyPart(communeFallback.epciNom);
    if (
      normFallback === norm ||
      (norm.length >= 6 && normFallback.includes(norm)) ||
      (normFallback.length >= 6 && norm.includes(normFallback))
    ) {
      return {
        code: communeFallback.epciCode,
        nom: communeFallback.epciNom,
      };
    }
  }

  return null;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url,
  { retries = 3, timeoutMs = 20000, label = "API" } = {}
) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
      return res;
    } catch (err) {
      lastError = err;
      console.warn(
        `${label} : tentative ${attempt}/${retries} échouée (${err.message})`
      );
      if (attempt < retries) await sleep(1200 * attempt);
    }
  }
  throw lastError;
}

const reverseGeocodeCache = new Map();

async function reverseGeocodeBan(lat, lon, expectedInsee = "") {
  if (typeof lat !== "number" || typeof lon !== "number") return "";
  const cacheKey = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  if (reverseGeocodeCache.has(cacheKey)) {
    return reverseGeocodeCache.get(cacheKey);
  }

  try {
    const url = `https://api-adresse.data.gouv.fr/reverse/?lon=${encodeURIComponent(
      lon
    )}&lat=${encodeURIComponent(lat)}&limit=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) {
      reverseGeocodeCache.set(cacheKey, "");
      return "";
    }
    const json = await res.json();
    const feat = json?.features?.[0]?.properties;
    if (!feat) {
      reverseGeocodeCache.set(cacheKey, "");
      return "";
    }
    if (expectedInsee && feat.citycode && feat.citycode !== expectedInsee) {
      reverseGeocodeCache.set(cacheKey, "");
      return "";
    }
    const label = cleanText(feat.label || "");
    reverseGeocodeCache.set(cacheKey, label);
    return label;
  } catch {
    reverseGeocodeCache.set(cacheKey, "");
    return "";
  }
}

async function enrichMissingAddressesWithBan(communes) {
  let enrichedCount = 0;
  let attempts = 0;

  for (const comm of communes) {
    for (const srv of comm.services || []) {
      if (
        !hasStreetInAddress(srv.adresse, comm.nom, comm.codePostal) &&
        typeof srv._lat === "number" &&
        typeof srv._lon === "number" &&
        attempts < 400
      ) {
        attempts += 1;
        const banAddr = await reverseGeocodeBan(
          srv._lat,
          srv._lon,
          comm.insee
        );
        if (banAddr && hasStreetInAddress(banAddr, comm.nom, comm.codePostal)) {
          srv.adresse = banAddr;
          srv.preuves = Array.from(
            new Set([
              ...(srv.preuves || []),
              "Adresse complétée via Base Adresse Nationale (BAN)",
            ])
          );
          enrichedCount += 1;
        }
      }
      delete srv._lat;
      delete srv._lon;
    }
  }

  console.log(
    `Base Adresse Nationale (BAN) : ${enrichedCount} adresses complétées.`
  );
}

async function getTabularColumns(resourceId, label = "tabular-api") {
  try {
    const res = await fetchWithRetry(
      `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
        resourceId
      )}/profile/`,
      { retries: 1, timeoutMs: 10000, label: `${label} (profile)` }
    );
    const json = await res.json();
    const header = json?.profile?.header;
    if (Array.isArray(header)) return header;
    if (json?.columns && Array.isArray(json.columns)) return json.columns;
  } catch {
    // fallback: inspect 1st row
  }

  try {
    const res = await fetchWithRetry(
      `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
        resourceId
      )}/data/?page_size=1&page=1`,
      { retries: 1, timeoutMs: 10000, label: `${label} (sample)` }
    );
    const json = await res.json();
    const first = json?.data?.[0];
    if (first && typeof first === "object") {
      return Object.keys(first);
    }
  } catch {
    // ignore
  }
  return [];
}

async function fetchDepartementInfo(deptCode) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(
    deptCode
  )}?fields=nom,code`;
  try {
    const res = await fetchWithRetry(url, {
      label: `API Géo (dept ${deptCode})`,
    });
    return { data: await res.json(), ok: true };
  } catch {
    return {
      data: { code: deptCode, nom: `Département ${deptCode}` },
      ok: false,
    };
  }
}

async function fetchCommunesByDepartement(deptCode) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(
    deptCode
  )}/communes?fields=nom,code,codesPostaux,population,centre,epci&format=json`;
  const res = await fetchWithRetry(url, {
    label: `API Géo (communes ${deptCode})`,
  });
  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(
      `API Géo : aucune commune reçue pour le département ${deptCode}`
    );
  }
  return data;
}

async function fetchGroupementsEtCompetences(deptCode) {
  const groupementsByInsee = new Map();
  const groupementsCatalog = new Map();
  let ok = false;

  try {
    const url = `https://api.collectivites.beta.gouv.fr/referentiel/groupements?departement=${encodeURIComponent(
      deptCode
    )}`;
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 15000,
      label: `Référentiel Collectivités (${deptCode})`,
    });
    const json = await res.json();
    const list = Array.isArray(json) ? json : json.results || json.data || [];
    ok = list.length > 0;

    for (const grp of list) {
      const id = cleanText(grp.siren ?? grp.id ?? grp.code ?? "");
      const nom = cleanText(grp.nom ?? grp.raison_sociale ?? grp.libelle ?? "");
      const nature = cleanText(grp.nature_juridique ?? grp.nature ?? "");
      const competences = Array.isArray(grp.competences)
        ? grp.competences.map((c) =>
            typeof c === "string"
              ? cleanText(c)
              : cleanText(c.libelle ?? c.nom ?? c.code ?? "")
          )
        : [];
      const membres = Array.isArray(
        grp.communes_membres ?? grp.membres ?? grp.communes
      )
        ? grp.communes_membres ?? grp.membres ?? grp.communes
        : [];

      const memberInsees = [];
      for (const m of membres) {
        const insee =
          typeof m === "string"
            ? cleanText(m)
            : cleanText(m.code_insee ?? m.insee ?? m.code ?? "");
        if (!insee) continue;
        memberInsees.push(insee);
        if (!groupementsByInsee.has(insee)) groupementsByInsee.set(insee, []);
        groupementsByInsee.get(insee).push({
          id,
          nom,
          nature,
          competences: competences.filter(Boolean),
        });
      }

      const key = id || normalizeKeyPart(nom);
      if (key) {
        groupementsCatalog.set(key, {
          code: id,
          nom,
          nature,
          competences: competences.filter(Boolean),
          communesMembresInsee: Array.from(new Set(memberInsees)),
        });
      }
    }
  } catch (err) {
    console.warn(`Référentiel Collectivités (${deptCode}) : ${err.message}`);
  }

  return { groupementsByInsee, groupementsCatalog, ok };
}

function extractDesserteInseeFromServicePublic(record, validDeptCodes) {
  const inseeSet = new Set();
  const rawZone =
    record.zone_competence ??
    record.communes_competence ??
    record.perimetre_geographique ??
    record.competence_geographique;

  if (!rawZone) return [];

  let parsed = rawZone;
  if (typeof rawZone === "string") {
    try {
      parsed = JSON.parse(rawZone);
    } catch {
      const matches = rawZone.match(/\b\d{5}\b/g);
      if (matches) {
        for (const code of matches) inseeSet.add(code);
      }
      parsed = null;
    }
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === "string" && /^\d{5}$/.test(item.trim())) {
        inseeSet.add(item.trim());
      } else if (item && typeof item === "object") {
        const code = cleanText(
          item.code_insee ??
            item.code_insee_commune ??
            item.insee ??
            item.code ??
            ""
        );
        if (/^\d{5}$/.test(code)) inseeSet.add(code);
      }
    }
  }

  return Array.from(inseeSet).filter((code) => validDeptCodes.has(code));
}

function formatServicePublicAddress(rawAdresse) {
  if (!rawAdresse) return "";
  try {
    const adresses =
      typeof rawAdresse === "string" ? JSON.parse(rawAdresse) : rawAdresse;
    const a = Array.isArray(adresses) ? adresses[0] : adresses;
    if (!a || typeof a !== "object") return "";
    const voie = cleanText(
      a.voie ??
        a.nom_voie ??
        [a.type_voie, a.libelle_voie].filter(Boolean).join(" ")
    );
    return cleanText(
      [
        a.numero_voie,
        voie,
        a.complement1,
        a.lieu_dit,
        a.code_postal,
        a.nom_commune,
      ]
        .filter(Boolean)
        .join(" ")
    );
  } catch {
    return "";
  }
}

async function fetchServicesPublics(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const validDeptCodes = new Set(communesBase.map((c) => c.code));
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;
  let ok = false;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
    let json;
    try {
      const res = await fetchWithRetry(url, {
        label: `Annuaire service-public (${deptCode}, offset=${offset})`,
      });
      json = await res.json();
      ok = true;
    } catch (err) {
      console.warn(
        `Annuaire service-public arrêté à offset=${offset} : ${err.message}`
      );
      break;
    }

    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const implantationInsee = cleanText(r.code_insee_commune);
      if (!validDeptCodes.has(implantationInsee)) continue;

      const communeImpl = communesByCode.get(implantationInsee);
      const adresseTexte = formatServicePublicAddress(r.adresse);

      let telephone = "";
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) telephone = tels[0].valeur;
      } catch {
        telephone = "";
      }

      let pivotType = "";
      try {
        const pivots =
          typeof r.pivot === "string" ? JSON.parse(r.pivot) : r.pivot;
        if (Array.isArray(pivots) && pivots[0]?.type_service_local) {
          pivotType = pivots[0].type_service_local;
        } else if (
          pivots &&
          typeof pivots === "object" &&
          pivots.type_service_local
        ) {
          pivotType = pivots.type_service_local;
        }
      } catch {
        pivotType = "";
      }

      const desserteInsees = extractDesserteInseeFromServicePublic(
        r,
        validDeptCodes
      );
      const categorie = normalizeServiceCategory(pivotType, r.nom);
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const nomService = cleanText(r.nom) || "Service public";
      const normNom = normalizeKeyPart(nomService);
      const normPivot = normalizeKeyPart(pivotType);

      const isExplicitEpciService =
        normNom.includes("communaute de communes") ||
        normNom.includes("communaute d agglomeration") ||
        normPivot.includes("epci") ||
        normPivot.includes("intercommunal");

      const item = {
        categorie,
        nom: nomService,
        adresse: adresseTexte,
        implantationCommuneInsee: implantationInsee,
        implantationCommuneNom: communeImpl?.nom || "",
        ...(desserteInsees.length > 1
          ? { perimetreDesserte: `${desserteInsees.length} communes` }
          : {}),
        ...(isExplicitEpciService && communeImpl?.epciNom
          ? { collectiviteCompetente: communeImpl.epciNom }
          : {}),
        telephone: formatPhoneFr(telephone),
        siteWeb: extractSiteWeb(r.site_internet),
        ...(horaires.length > 0 ? { horaires } : {}),
        rattachement: "confirme",
        motifRattachement:
          "Établissement implanté sur la commune (Annuaire Service-Public)",
        source: "Annuaire Service-Public",
        preuves: [
          "Source : Annuaire Service-Public",
          `Code INSEE d'implantation : ${implantationInsee}`,
          ...(pivotType ? [`Pivot : ${pivotType}`] : []),
          ...(desserteInsees.length > 0
            ? [`Communes en périmètre déclaré : ${desserteInsees.length}`]
            : []),
        ],
      };

      if (!byImplantationInsee.has(implantationInsee)) {
        byImplantationInsee.set(implantationInsee, []);
      }
      byImplantationInsee.get(implantationInsee).push(item);

      if (isExplicitEpciService && communeImpl?.epciCode) {
        if (!intercommunauxByEpci.has(communeImpl.epciCode)) {
          intercommunauxByEpci.set(communeImpl.epciCode, []);
        }
        intercommunauxByEpci.get(communeImpl.epciCode).push({
          ...item,
          collectiviteCompetente: communeImpl.epciNom,
          gestionnaire: communeImpl.epciNom,
          motifRattachement:
            "Organisme intercommunal explicitement identifié dans l'Annuaire Service-Public",
          preuves: [
            ...item.preuves,
            `EPCI identifié : ${communeImpl.epciNom} (${communeImpl.epciCode})`,
          ],
        });
      }
    }

    offset += limit;
  }

  console.log(
    `Annuaire Service-Public : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

async function fetchLaPostePointsContact(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  try {
    const pageSize = 500;
    const qs = encodeURIComponent(`${deptCode}*`);
    for (let page = 1; page <= 15; page++) {
      const url = `https://data.laposte.fr/data-fair/api/v1/datasets/laposte-poincont/lines?q=${qs}&size=${pageSize}&page=${page}`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 15000,
        label: `La Poste Points de contact (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const results = json.results || [];
      if (results.length === 0) break;
      ok = true;

      for (const r of results) {
        const insee = cleanText(r.code_insee || r.code_insee_commune || "");
        const cp = cleanText(r.code_postal || "");
        if (!insee.startsWith(deptCode) && !cp.startsWith(deptCode)) continue;

        const communeImpl =
          communesByCode.get(insee) ||
          resolveCommuneImplantation(
            {
              insee,
              cp,
              commune: cleanText(r.localite || r.commune || ""),
            },
            communesBase,
            deptCode
          );
        if (!communeImpl) continue;

        const libelle =
          cleanText(r.libelle_du_site || r.caracteristique_du_site || "") ||
          `Point de contact La Poste - ${communeImpl.nom}`;
        const adresse = cleanText(
          [
            r.adresse,
            r.complement_d_adresse,
            r.code_postal || communeImpl.codePostal,
            r.localite || communeImpl.nom,
          ]
            .filter(Boolean)
            .join(" ")
        );
        const typeSite = cleanText(r.caracteristique_du_site || "");
        const tel = formatPhoneFr(r.numero_de_telephone || r.telephone || "");

        const item = {
          categorie: "La Poste",
          nom: libelle,
          adresse,
          implantationCommuneInsee: communeImpl.code,
          implantationCommuneNom: communeImpl.nom,
          telephone: tel,
          siteWeb: "https://localiser.laposte.fr/",
          rattachement: "confirme",
          motifRattachement:
            "Point de contact postal physiquement implanté sur la commune (Open Data La Poste)",
          source: "Open Data La Poste",
          preuves: [
            "Source : Open Data La Poste (laposte-poincont)",
            `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
            ...(typeSite ? [`Type de point de contact : ${typeSite}`] : []),
          ],
        };

        if (!byImplantationInsee.has(communeImpl.code)) {
          byImplantationInsee.set(communeImpl.code, []);
        }
        byImplantationInsee.get(communeImpl.code).push(item);
      }

      if (results.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`Open Data La Poste (${deptCode}) : ${err.message}`);
  }

  console.log(
    `Open Data La Poste : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, ok };
}

async function fetchBasilicCulture(deptCode, communesBase, epcisCatalog) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  try {
    const searchRes = await fetchWithRetry(
      "https://www.data.gouv.fr/api/1/datasets/base-des-lieux-et-equipements-culturels-basilic/",
      {
        retries: 2,
        timeoutMs: 12000,
        label: "data.gouv.fr (métadonnées Basilic)",
      }
    );
    const dataset = await searchRes.json();
    const tabularResource = (dataset.resources || []).find(
      (r) =>
        r.format &&
        ["csv", "parquet", "json"].includes(normalizeKeyPart(r.format))
    );

    if (!tabularResource?.id) {
      return { byImplantationInsee, intercommunauxByEpci, ok: false };
    }

    const columns = await getTabularColumns(
      tabularResource.id,
      "Basilic Culture"
    );
    const deptCol = findDeptColumn(columns);

    if (!deptCol) {
      console.warn(
        `Basilic Culture : colonne département introuvable (${columns.join(", ")})`
      );
      return { byImplantationInsee, intercommunauxByEpci, ok: false };
    }

    const pageSize = 500;
    for (let page = 1; page <= 20; page++) {
      const url = `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
        tabularResource.id
      )}/data/?${encodeURIComponent(deptCol)}__exact=${encodeURIComponent(
        deptCode
      )}&page_size=${pageSize}&page=${page}`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 15000,
        label: `Basilic Culture (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const rows = json.data || [];
      if (rows.length === 0) break;
      ok = true;

      for (const row of rows) {
        const typeLieu = cleanText(
          row.Type_équipement_ou_lieu ??
            row.type_equipement_ou_lieu ??
            row.Type_equipement_ou_lieu ??
            ""
        );
        const normType = normalizeKeyPart(typeLieu);
        if (
          !normType.includes("bibliotheque") &&
          !normType.includes("mediatheque") &&
          !normType.includes("musee") &&
          !normType.includes("theatre") &&
          !normType.includes("cinema") &&
          !normType.includes("conservatoire")
        ) {
          continue;
        }

        const insee = cleanText(
          row.Code_Insee ?? row.code_insee ?? row.CODGEO ?? ""
        );
        const communeImpl = communesByCode.get(insee);
        if (!communeImpl) continue;

        const nomLieu =
          cleanText(row.Nom ?? row.nom ?? "") ||
          `${typeLieu || "Équipement culturel"} - ${communeImpl.nom}`;
        const adresse = cleanText(
          [
            row.Adresse ?? row.adresse ?? row.Adresse_postale ?? "",
            row.Code_postal ?? row.code_postal ?? communeImpl.codePostal,
            communeImpl.nom,
          ]
            .filter(Boolean)
            .join(" ")
        );
        const reseauBib = cleanText(
          row.Nom_du_réseau_de_bibliothèques ??
            row.nom_du_reseau_de_bibliotheques ??
            ""
        );

        const item = {
          categorie: "Bibliothèque & culture",
          nom: nomLieu,
          adresse,
          implantationCommuneInsee: communeImpl.code,
          implantationCommuneNom: communeImpl.nom,
          ...(reseauBib ? { perimetreDesserte: `Réseau : ${reseauBib}` } : {}),
          telephone: formatPhoneFr(row.Téléphone ?? row.telephone ?? ""),
          siteWeb: extractSiteWeb(row.Site_internet ?? row.site_internet ?? ""),
          rattachement: "confirme",
          motifRattachement:
            "Lieu ou équipement culturel physiquement implanté sur la commune (Ministère de la Culture - Basilic)",
          source: "Ministère de la Culture (Basilic)",
          preuves: [
            `Source : Base Basilic (ressource ${tabularResource.id})`,
            `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
            ...(typeLieu ? [`Type : ${typeLieu}`] : []),
            ...(reseauBib ? [`Réseau déclaré : ${reseauBib}`] : []),
          ],
        };

        if (!byImplantationInsee.has(communeImpl.code)) {
          byImplantationInsee.set(communeImpl.code, []);
        }
        byImplantationInsee.get(communeImpl.code).push(item);

        const matchedEpci = reseauBib
          ? matchEpciFromLabel(reseauBib, epcisCatalog, communeImpl)
          : null;
        if (matchedEpci?.code) {
          if (!intercommunauxByEpci.has(matchedEpci.code)) {
            intercommunauxByEpci.set(matchedEpci.code, []);
          }
          intercommunauxByEpci.get(matchedEpci.code).push({
            ...item,
            collectiviteCompetente: matchedEpci.nom,
            gestionnaire: reseauBib,
            motifRattachement: `Équipement rattaché au réseau intercommunal "${reseauBib}" (Ministère de la Culture - Basilic)`,
            preuves: [
              ...item.preuves,
              `EPCI identifié : ${matchedEpci.nom} (${matchedEpci.code})`,
            ],
          });
        }
      }

      if (rows.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`Basilic Culture (${deptCode}) : ${err.message}`);
  }

  console.log(
    `Basilic Culture : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

async function discoverDecheterieSources() {
  const ademeDatasets = new Set([
    "sinoe-(r)-annuaire-des-decheteries-dma",
    "sinoe-annuaire-des-decheteries",
  ]);
  const datagouvResources = [];

  try {
    const res = await fetchWithRetry(
      "https://data.ademe.fr/data-fair/api/v1/datasets?q=decheterie&size=20",
      { retries: 2, timeoutMs: 12000, label: "Catalogue ADEME (decheterie)" }
    );
    const json = await res.json();
    for (const ds of json.results || []) {
      const id = cleanText(ds.id || ds.slug || "");
      if (
        id &&
        normalizeKeyPart(`${id} ${ds.title || ""}`).includes("decheter")
      ) {
        ademeDatasets.add(id);
      }
    }
  } catch {
    // ignore catalog discovery error
  }

  try {
    const res = await fetchWithRetry(
      "https://www.data.gouv.fr/api/1/datasets/?q=decheteries%20sinoe&page_size=12",
      {
        retries: 2,
        timeoutMs: 12000,
        label: "data.gouv.fr (recherche déchèteries)",
      }
    );
    const json = await res.json();
    for (const ds of json.data || []) {
      const titleNorm = normalizeKeyPart(ds.title || "");
      if (
        !titleNorm.includes("decheter") &&
        !titleNorm.includes("dechetter") &&
        !titleNorm.includes("sinoe")
      ) {
        continue;
      }
      for (const r of ds.resources || []) {
        const fmt = normalizeKeyPart(r.format || "");
        if (r.id && ["csv", "parquet", "json"].includes(fmt)) {
          datagouvResources.push({
            id: r.id,
            title: cleanText(ds.title || ds.slug || r.id),
          });
        }
      }
    }
  } catch {
    // ignore data.gouv discovery error
  }

  return {
    ademeDatasets: Array.from(ademeDatasets),
    datagouvResources: datagouvResources.slice(0, 6),
  };
}

function extractSinoeFields(row) {
  const entries = Object.entries(row || {});
  const out = {
    dept: "",
    cp: "",
    insee: "",
    commune: "",
    nom: "",
    adresse: "",
    maitreOuvrage: "",
    gestionnaire: "",
    communesDesservies: "",
    telephone: "",
    siteWeb: "",
  };

  for (const [key, val] of entries) {
    if (val === null || val === undefined) continue;
    const k = normalizeKeyPart(key);
    const s = typeof val === "string" ? cleanText(val) : cleanText(String(val));
    if (!s) continue;

    if (!out.dept && (k === "dept" || k === "dep" || k.includes("departement")))
      out.dept = s;
    if (!out.cp && (k.includes("postal") || k === "cp" || k === "code postal"))
      out.cp = s;
    if (!out.insee && (k.includes("insee") || k === "depcom" || k === "codgeo"))
      out.insee = s;
    if (
      !out.commune &&
      (k.includes("commune") || k.includes("ville") || k === "localite")
    )
      out.commune = s;
    if (
      !out.nom &&
      (k.includes("installation") ||
        k.includes("decheter") ||
        k.includes("service") ||
        k.includes("inst") ||
        k.includes("nom") ||
        k.includes("libelle"))
    ) {
      out.nom = s;
    }
    if (!out.adresse && k.includes("adress")) out.adresse = s;
    if (
      !out.maitreOuvrage &&
      (k.includes("moa") ||
        k.includes("maitre") ||
        k.includes("collectivite") ||
        k.includes("epci"))
    ) {
      out.maitreOuvrage = s;
    }
    if (
      !out.gestionnaire &&
      (k.includes("gest") || k.includes("exploit") || k.includes("operat"))
    ) {
      out.gestionnaire = s;
    }
    if (
      !out.communesDesservies &&
      (k.includes("desserv") ||
        k.includes("perimetre") ||
        k.includes("territoire"))
    ) {
      out.communesDesservies = s;
    }
    if (!out.telephone && (k.includes("tel") || k.includes("phone")))
      out.telephone = s;
    if (
      !out.siteWeb &&
      (k.includes("site") || k.includes("url") || k.includes("web"))
    ) {
      out.siteWeb = s;
    }
  }

  return out;
}

async function fetchSinoeDecheteries(deptCode, communesBase, epcisCatalog) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  const { ademeDatasets, datagouvResources } = await discoverDecheterieSources();

  let allLines = [];
  let usedSourceLabel = "";

  for (const datasetId of ademeDatasets) {
    try {
      const pageSize = 500;
      const collected = [];
      for (let page = 1; page <= 100; page++) {
        const url = `https://data.ademe.fr/data-fair/api/v1/datasets/${encodeURIComponent(
          datasetId
        )}/lines?size=${pageSize}&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 2,
          timeoutMs: 20000,
          label: `ADEME SINOE (${datasetId}, page=${page})`,
        });
        const json = await res.json();
        const results = json.results || [];
        if (results.length === 0) break;
        collected.push(...results);
        const total = json.total ?? json.count ?? Infinity;
        if (collected.length >= total) break;
      }
      if (collected.length > 0) {
        allLines = collected;
        usedSourceLabel = `ADEME SINOE (${datasetId})`;
        console.log(
          `ADEME SINOE : jeu '${datasetId}' chargé (${allLines.length} lignes).`
        );
        break;
      }
    } catch (err) {
      console.warn(`Dataset ADEME ${datasetId} inaccessible : ${err.message}`);
    }
  }

  if (allLines.length === 0 && datagouvResources.length > 0) {
    for (const resInfo of datagouvResources) {
      try {
        const columns = await getTabularColumns(
          resInfo.id,
          `data.gouv Déchèteries (${resInfo.id})`
        );
        const deptCol = findDeptColumn(columns);
        const collected = [];
        for (let page = 1; page <= 30; page++) {
          const filterParam = deptCol
            ? `&${encodeURIComponent(deptCol)}__exact=${encodeURIComponent(
                deptCode
              )}`
            : "";
          const url = `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
            resInfo.id
          )}/data/?page_size=500&page=${page}${filterParam}`;
          const res = await fetchWithRetry(url, {
            retries: 2,
            timeoutMs: 15000,
            label: `data.gouv Déchèteries (${resInfo.id}, page=${page})`,
          });
          const json = await res.json();
          const rows = json.data || [];
          if (rows.length === 0) break;
          collected.push(...rows);
          if (rows.length < 500) break;
        }
        if (collected.length > 0) {
          allLines = collected;
          usedSourceLabel = `data.gouv.fr - ${resInfo.title} (${resInfo.id})`;
          console.log(
            `Déchèteries data.gouv.fr (${resInfo.id}) : ${allLines.length} lignes chargées.`
          );
          break;
        }
      } catch (err) {
        console.warn(
          `Ressource déchèteries ${resInfo.id} inaccessible : ${err.message}`
        );
      }
    }
  }

  if (allLines.length === 0) {
    console.warn(
      `Déchèteries (${deptCode}) : aucune donnée récupérable depuis ADEME ou data.gouv.fr.`
    );
    return { byImplantationInsee, intercommunauxByEpci, ok: false };
  }

  const cpPrefixRegex = new RegExp(`^${deptCode}\\d{3}$`);
  const deptLines = allLines.filter((row) => {
    const f = extractSinoeFields(row);
    return (
      f.dept === deptCode ||
      f.insee.startsWith(deptCode) ||
      cpPrefixRegex.test(f.cp) ||
      (f.commune &&
        communesBase.some(
          (c) => normalizeKeyPart(c.nom) === normalizeKeyPart(f.commune)
        ))
    );
  });

  for (const row of deptLines) {
    const f = extractSinoeFields(row);
    const communeImpl = resolveCommuneImplantation(f, communesBase, deptCode);

    const nomInstallation = cleanText(
      f.nom
        ? f.maitreOuvrage &&
          !f.nom.toLowerCase().includes(f.maitreOuvrage.toLowerCase())
          ? `${f.nom} (${f.maitreOuvrage})`
          : f.nom
        : communeImpl
        ? `Déchèterie de ${communeImpl.nom}${
            f.maitreOuvrage ? ` (${f.maitreOuvrage})` : ""
          }`
        : "Déchèterie"
    );

    const adresseComplete = cleanText(
      [
        f.adresse,
        f.cp || communeImpl?.codePostal || "",
        communeImpl?.nom || f.commune || "",
      ]
        .filter(Boolean)
        .join(" ")
    );

    const epciMoa = matchEpciFromLabel(
      f.maitreOuvrage,
      epcisCatalog,
      communeImpl
    );
    const epciGest = matchEpciFromLabel(
      f.gestionnaire,
      epcisCatalog,
      communeImpl
    );
    const epciGestion = epciMoa || epciGest;

    if (communeImpl) {
      const itemCommune = {
        categorie: "Déchèterie",
        nom: nomInstallation,
        adresse: adresseComplete,
        implantationCommuneInsee: communeImpl.code,
        implantationCommuneNom: communeImpl.nom,
        ...(f.communesDesservies
          ? { perimetreDesserte: f.communesDesservies }
          : {}),
        telephone: formatPhoneFr(f.telephone),
        siteWeb: extractSiteWeb(f.siteWeb),
        collectiviteCompetente:
          f.maitreOuvrage || epciGestion?.nom || communeImpl.epciNom || "",
        gestionnaire: f.gestionnaire || f.maitreOuvrage || "",
        rattachement: "confirme",
        motifRattachement:
          "Établissement physiquement implanté sur la commune (ADEME SINOE)",
        source: "ADEME SINOE",
        preuves: [
          `Source : ${usedSourceLabel}`,
          `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
          ...(f.maitreOuvrage
            ? [`Maître d'ouvrage SINOE : ${f.maitreOuvrage}`]
            : []),
          ...(f.gestionnaire ? [`Gestionnaire SINOE : ${f.gestionnaire}`] : []),
          ...(f.communesDesservies
            ? [`Périmètre / desserte SINOE : ${f.communesDesservies}`]
            : []),
        ],
      };

      if (!byImplantationInsee.has(communeImpl.code)) {
        byImplantationInsee.set(communeImpl.code, []);
      }
      byImplantationInsee.get(communeImpl.code).push(itemCommune);
    }

    if (epciGestion?.code) {
      const isDirectEpciGestion = Boolean(epciMoa || epciGest);
      const itemEpci = {
        categorie: "Déchèterie",
        nom: nomInstallation,
        adresse: adresseComplete,
        ...(communeImpl
          ? {
              implantationCommuneInsee: communeImpl.code,
              implantationCommuneNom: communeImpl.nom,
            }
          : {}),
        ...(f.communesDesservies
          ? { perimetreDesserte: f.communesDesservies }
          : {}),
        telephone: formatPhoneFr(f.telephone),
        siteWeb: extractSiteWeb(f.siteWeb),
        collectiviteCompetente: f.maitreOuvrage || epciGestion.nom,
        gestionnaire: f.gestionnaire || f.maitreOuvrage || epciGestion.nom,
        rattachement: isDirectEpciGestion ? "confirme" : "non_confirme",
        motifRattachement: isDirectEpciGestion
          ? `Gestion ou maîtrise d'ouvrage rattachée à ${epciGestion.nom} (ADEME SINOE)`
          : "Rattachement intercommunal partiel (ADEME SINOE)",
        source: "ADEME SINOE",
        preuves: [
          `Source : ${usedSourceLabel}`,
          `EPCI : ${epciGestion.nom} (${epciGestion.code})`,
          ...(communeImpl
            ? [`Implantation : ${communeImpl.nom} (${communeImpl.code})`]
            : ["Implantation communale non précisée dans SINOE"]),
          ...(f.maitreOuvrage ? [`MOA : ${f.maitreOuvrage}`] : []),
          ...(f.gestionnaire ? [`Gestionnaire : ${f.gestionnaire}`] : []),
          ...(f.communesDesservies
            ? [`Périmètre / desserte : ${f.communesDesservies}`]
            : []),
        ],
      };

      if (!intercommunauxByEpci.has(epciGestion.code)) {
        intercommunauxByEpci.set(epciGestion.code, []);
      }
      intercommunauxByEpci.get(epciGestion.code).push(itemEpci);
    }
  }

  console.log(
    `ADEME SINOE (${deptCode}) : ${byImplantationInsee.size} communes d'implantation, ${intercommunauxByEpci.size} EPCI alimentés (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok: true };
}

async function fetchFinessEtablissements(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  try {
    const queries = [
      "finess%20etablissements",
      "finess%20structures",
      "finess%20sante",
      "finess",
    ];
    const candidateResources = [];

    for (const q of queries) {
      try {
        const res = await fetchWithRetry(
          `https://www.data.gouv.fr/api/1/datasets/?q=${q}&page_size=10`,
          { retries: 2, timeoutMs: 12000, label: `data.gouv.fr (${q})` }
        );
        const json = await res.json();

        for (const ds of json.data || []) {
          for (const r of ds.resources || []) {
            const fmt = normalizeKeyPart(r.format || "");
            if (r.id && ["csv", "parquet", "json"].includes(fmt)) {
              candidateResources.push(r);
            }
          }
        }
      } catch {
        // continue
      }
    }

    for (const r of candidateResources.slice(0, 8)) {
      try {
        const columns = await getTabularColumns(r.id, `FINESS (${r.id})`);
        if (columns.length === 0) continue;
        const deptCol = findDeptColumn(columns);

        const pageSize = 500;
        let loadedFromThis = 0;

        for (let page = 1; page <= 25; page++) {
          const filterParam = deptCol
            ? `&${encodeURIComponent(deptCol)}__exact=${encodeURIComponent(
                deptCode
              )}`
            : "";
          const url = `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
            r.id
          )}/data/?page_size=${pageSize}&page=${page}${filterParam}`;
          const rRes = await fetchWithRetry(url, {
            retries: 2,
            timeoutMs: 15000,
            label: `FINESS (${r.id}, page=${page})`,
          });
          const rJson = await rRes.json();
          const rows = rJson.data || [];
          if (rows.length === 0) break;

          for (const row of rows) {
            const insee = cleanText(
              row.commune ??
                row.code_commune ??
                row.code_insee ??
                row.COM ??
                row.DEPCOM ??
                row.commune_insee ??
                ""
            );
            const cp = cleanText(row.code_postal ?? row.cp ?? row.CP ?? "");
            const depVal = cleanText(
              deptCol ? row[deptCol] : row.departement ?? row.dep ?? ""
            );
            if (
              depVal !== deptCode &&
              !insee.startsWith(deptCode) &&
              !cp.startsWith(deptCode)
            ) {
              continue;
            }

            const commune =
              communesByCode.get(insee) ||
              resolveCommuneImplantation(
                {
                  insee,
                  cp,
                  commune: cleanText(
                    row.commune_libelle ?? row.ville ?? row.nom_commune ?? ""
                  ),
                },
                communesBase,
                deptCode
              );
            if (!commune) continue;

            const libelle = cleanText(
              row.rs ??
                row.raison_sociale ??
                row.libelle ??
                row.nom ??
                row.structure_nom ??
                ""
            );
            const categorieLib = cleanText(
              row.libelle_categorie_etablissement ??
                row.libcategetab ??
                row.categorie ??
                row.type_structure ??
                ""
            );
            const cat = normalizeServiceCategory(categorieLib, libelle);
            if (cat !== "Santé & urgences") continue;

            const nomFinal =
              libelle ||
              `${categorieLib || "Établissement de santé"} - ${commune.nom}`;
            const adresse = cleanText(
              [
                row.adresse ?? row.ligneacheminement ?? row.voie ?? "",
                cp || commune.codePostal,
                commune.nom,
              ]
                .filter(Boolean)
                .join(" ")
            );

            const item = {
              categorie: "Santé & urgences",
              nom: nomFinal,
              adresse,
              implantationCommuneInsee: commune.code,
              implantationCommuneNom: commune.nom,
              telephone: formatPhoneFr(row.telephone ?? row.tel ?? ""),
              siteWeb: "",
              rattachement: "confirme",
              motifRattachement:
                "Établissement sanitaire ou médico-social implanté sur la commune (FINESS)",
              source: "FINESS",
              preuves: [
                `Source : FINESS (ressource ${r.id})`,
                `Commune d'implantation : ${commune.nom} (${commune.code})`,
                ...(categorieLib ? [`Catégorie FINESS : ${categorieLib}`] : []),
              ],
            };

            if (!byImplantationInsee.has(commune.code)) {
              byImplantationInsee.set(commune.code, []);
            }
            byImplantationInsee.get(commune.code).push(item);
            loadedFromThis += 1;
          }

          if (rows.length < pageSize) break;
        }

        if (loadedFromThis > 0) {
          ok = true;
          console.log(
            `FINESS : ressource ${r.id} exploitable (${loadedFromThis} entrées ${deptCode}).`
          );
          break;
        }
      } catch {
        // try next resource
      }
    }
  } catch (err) {
    console.warn(`FINESS (${deptCode}) : ${err.message}`);
  }

  console.log(
    `FINESS (${deptCode}) : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, ok };
}

async function fetchInseeBpeEquipements(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  try {
    const datasetSlugs = [
      "bpe-base-permanente-des-equipements",
      "base-permanente-des-equipements-2",
      "base-permanente-des-equipements",
    ];
    let tabularResource = null;

    for (const slug of datasetSlugs) {
      try {
        const res = await fetchWithRetry(
          `https://www.data.gouv.fr/api/1/datasets/${slug}/`,
          { retries: 1, timeoutMs: 10000, label: `data.gouv.fr (${slug})` }
        );
        const ds = await res.json();
        tabularResource = (ds.resources || []).find(
          (r) =>
            r.format &&
            ["csv", "parquet", "json"].includes(normalizeKeyPart(r.format))
        );
        if (tabularResource?.id) break;
      } catch {
        // try next dataset slug
      }
    }

    if (!tabularResource?.id) {
      return { byImplantationInsee, ok: false };
    }

    const columns = await getTabularColumns(tabularResource.id, "INSEE BPE");
    const deptCol = findDeptColumn(columns);

    const pageSize = 500;
    for (let page = 1; page <= 40; page++) {
      const filterParam = deptCol
        ? `&${encodeURIComponent(deptCol)}__exact=${encodeURIComponent(
            deptCode
          )}`
        : "";
      const url = `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
        tabularResource.id
      )}/data/?page_size=${pageSize}&page=${page}${filterParam}`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 15000,
        label: `INSEE BPE (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const rows = json.data || [];
      if (rows.length === 0) break;
      ok = true;

      for (const row of rows) {
        const insee = cleanText(
          row.DEPCOM ?? row.depcom ?? row.CODGEO ?? row.codgeo ?? row.COM ?? ""
        );
        const depVal = cleanText(
          deptCol ? row[deptCol] : row.DEP ?? row.dep ?? ""
        );
        if (depVal !== deptCode && !insee.startsWith(deptCode)) continue;

        const commune = communesByCode.get(insee);
        if (!commune) continue;

        const typeEq = cleanText(row.TYPEQU ?? row.typequ ?? "");
        const libTypeEq = cleanText(
          row.LIB_TYPEQU ?? row.lib_typequ ?? row.LIBELLE ?? row.libelle ?? ""
        );
        const mapped = mapBpeCodeOrLabel(typeEq, libTypeEq);

        if (mapped.categorie === "Service public") continue;

        const nomEq =
          cleanText(row.NOM ?? row.nom ?? "") ||
          `${mapped.label} - ${commune.nom}`;

        const adresseEq = cleanText(
          [row.ADRESSE ?? row.adresse ?? "", commune.codePostal, commune.nom]
            .filter(Boolean)
            .join(" ")
        );

        const item = {
          categorie: mapped.categorie,
          nom: nomEq,
          adresse: adresseEq,
          implantationCommuneInsee: commune.code,
          implantationCommuneNom: commune.nom,
          telephone: "",
          siteWeb: "",
          rattachement: "confirme",
          motifRattachement:
            "Équipement de proximité référencé sur la commune (INSEE BPE)",
          source: "INSEE BPE",
          preuves: [
            `Source : INSEE BPE (ressource ${tabularResource.id})`,
            `Commune d'implantation (DEPCOM) : ${commune.nom} (${commune.code})`,
            ...(typeEq ? [`Code TYPEQU BPE : ${typeEq}`] : []),
          ],
        };

        if (!byImplantationInsee.has(insee)) {
          byImplantationInsee.set(insee, []);
        }
        byImplantationInsee.get(insee).push(item);
      }

      if (rows.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`INSEE BPE (${deptCode}) : ${err.message}`);
  }

  console.log(
    `INSEE BPE (${deptCode}) : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, ok };
}

function classifyOsmTags(tags = {}) {
  const amenity = cleanText(tags.amenity).toLowerCase();
  const healthcare = cleanText(tags.healthcare).toLowerCase();
  const tourism = cleanText(tags.tourism).toLowerCase();
  const info = cleanText(tags.information).toLowerCase();
  const recyclingType = cleanText(tags.recycling_type).toLowerCase();
  const postOffice = cleanText(tags.post_office).toLowerCase();

  if (amenity === "townhall") {
    return { categorie: "Mairie & démarches", defaultNom: "Mairie" };
  }
  if (amenity === "post_office" || postOffice) {
    return {
      categorie: "La Poste",
      defaultNom:
        postOffice === "post_partner" || postOffice === "bureau"
          ? "Agence postale / Relais poste"
          : "Bureau de poste",
    };
  }
  if (amenity === "library") {
    return {
      categorie: "Bibliothèque & culture",
      defaultNom: "Médiathèque",
    };
  }
  if (
    (amenity === "recycling" && recyclingType === "centre") ||
    amenity === "waste_disposal"
  ) {
    return { categorie: "Déchèterie", defaultNom: "Déchèterie" };
  }
  if (amenity === "police") {
    return {
      categorie: "Gendarmerie & police",
      defaultNom: "Gendarmerie / Police",
    };
  }
  if (
    [
      "doctors",
      "clinic",
      "hospital",
      "pharmacy",
      "dentist",
      "nursing_home",
    ].includes(amenity) ||
    [
      "centre",
      "doctor",
      "pharmacy",
      "clinic",
      "hospital",
      "dentist",
      "physiotherapist",
      "nurse",
      "midwife",
      "psychotherapist",
      "podiatrist",
      "speech_therapist",
      "laboratory",
    ].includes(healthcare)
  ) {
    const hcMap = {
      centre: "Maison de santé / Centre de santé",
      doctor: "Cabinet médical / Médecin",
      pharmacy: "Pharmacie",
      clinic: "Maison de santé / Clinique",
      hospital: "Hôpital / Clinique",
      dentist: "Chirurgien-dentiste",
      physiotherapist: "Masseur-kinésithérapeute",
      nurse: "Cabinet infirmier",
      midwife: "Sage-femme",
      psychotherapist: "Psychologue / Psychothérapeute",
      podiatrist: "Pédicure-podologue",
      speech_therapist: "Orthophoniste",
      laboratory: "Laboratoire d'analyses médicales",
    };
    const amMap = {
      doctors: "Cabinet médical / Médecin",
      clinic: "Maison de santé / Centre médical",
      hospital: "Hôpital / Clinique",
      pharmacy: "Pharmacie",
      dentist: "Chirurgien-dentiste",
      nursing_home: "Établissement médico-social",
    };
    return {
      categorie: "Santé & urgences",
      defaultNom: hcMap[healthcare] || amMap[amenity] || "Établissement de santé",
    };
  }
  if (tourism === "information" && info === "office") {
    return {
      categorie: "Tourisme & accueil",
      defaultNom: "Office de tourisme",
    };
  }
  return null;
}

async function fetchOsmServices(deptCode, communesBase, epcisCatalog) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  let ok = false;

  const selectors = `
  nwr["amenity"="townhall"];
  nwr["amenity"="post_office"];
  nwr["post_office"];
  nwr["amenity"="library"];
  nwr["amenity"="recycling"]["recycling_type"="centre"];
  nwr["amenity"="waste_disposal"];
  nwr["amenity"="police"];
  nwr["amenity"~"^(doctors|clinic|hospital|pharmacy|dentist|nursing_home)$"];
  nwr["healthcare"~"^(centre|doctor|pharmacy|clinic|hospital|dentist|physiotherapist|nurse|midwife|psychotherapist|podiatrist|speech_therapist|laboratory)$"];
  nwr["tourism"="information"]["information"="office"];
  `.trim();

  const areaQuery = `
[out:json][timeout:35];
area["ref:INSEE"="${deptCode}"]["admin_level"="6"]->.dept;
(
${selectors.replace(/^/gm, "  (area.dept)")}
);
out center tags;
  `.trim();

  // Bounding box repli pour le département 80 (Somme)
  const bboxQuery = `
[out:json][timeout:35];
(
${selectors.replace(/^/gm, "  (49.6,1.35,50.35,3.2)")}
);
out center tags;
  `.trim();

  const queriesToTry = [
    { name: "area-80", query: areaQuery },
    { name: "bbox-somme", query: bboxQuery },
  ];

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];

  let elements = [];
  for (const qObj of queriesToTry) {
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(qObj.query)}`,
          signal: AbortSignal.timeout(40000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        elements = Array.isArray(json.elements) ? json.elements : [];
        if (elements.length > 0) {
          ok = true;
          console.log(
            `OpenStreetMap (${qObj.name} @ ${endpoint}) : ${elements.length} objets bruts récupérés.`
          );
          break;
        }
      } catch (err) {
        console.warn(
          `OpenStreetMap (${qObj.name} @ ${endpoint}) : ${err.message}`
        );
      }
    }
    if (elements.length > 0) break;
  }

  for (const el of elements) {
    const tags = el.tags || {};
    const classified = classifyOsmTags(tags);
    if (!classified) continue;

    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;

    const communeImpl =
      resolveCommuneImplantation(
        {
          insee: cleanText(tags["ref:INSEE"] || ""),
          cp: cleanText(tags["addr:postcode"] || ""),
          commune: cleanText(tags["addr:city"] || ""),
        },
        communesBase,
        deptCode
      ) || findNearestCommuneByCoords(lat, lon, communesBase, 5);

    if (!communeImpl) continue;

    const rawName = cleanText(tags.name || tags.official_name || "");
    const nom =
      rawName ||
      (cleanText(tags.operator || "")
        ? `${classified.defaultNom} - ${cleanText(tags.operator)}`
        : `${classified.defaultNom} - ${communeImpl.nom}`);

    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]]
        .filter(Boolean)
        .join(" ")
    );
    const adresse = cleanText(
      [
        rue,
        cleanText(tags["addr:postcode"]) || communeImpl.codePostal,
        cleanText(tags["addr:city"]) || communeImpl.nom,
      ]
        .filter(Boolean)
        .join(" ")
    );

    const operator = cleanText(tags.operator || "");
    const horairesRaw = cleanText(tags.opening_hours || "");
    const horairesParsed = horairesRaw
      ? parseOsmOpeningHours(horairesRaw)
      : [];

    const item = {
      categorie: classified.categorie,
      nom,
      adresse,
      implantationCommuneInsee: communeImpl.code,
      implantationCommuneNom: communeImpl.nom,
      telephone: formatPhoneFr(tags.phone || tags["contact:phone"] || ""),
      siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || ""),
      ...(horairesParsed.length > 0 ? { horaires: horairesParsed } : {}),
      ...(operator ? { gestionnaire: operator } : {}),
      rattachement: "confirme",
      motifRattachement:
        "Équipement géolocalisé sur la commune (OpenStreetMap)",
      source: "OpenStreetMap",
      preuves: [
        `Source : OpenStreetMap (${el.type}/${el.id})`,
        `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
        ...(operator ? [`Opérateur OSM : ${operator}`] : []),
      ],
      ...(typeof lat === "number" && typeof lon === "number"
        ? { _lat: lat, _lon: lon }
        : {}),
    };

    if (!byImplantationInsee.has(communeImpl.code)) {
      byImplantationInsee.set(communeImpl.code, []);
    }
    byImplantationInsee.get(communeImpl.code).push(item);

    const matchedEpci = operator
      ? matchEpciFromLabel(operator, epcisCatalog, communeImpl)
      : null;
    if (matchedEpci?.code) {
      if (!intercommunauxByEpci.has(matchedEpci.code)) {
        intercommunauxByEpci.set(matchedEpci.code, []);
      }
      intercommunauxByEpci.get(matchedEpci.code).push({
        ...item,
        collectiviteCompetente: matchedEpci.nom,
        gestionnaire: operator,
        motifRattachement: `Équipement géré par ${matchedEpci.nom} (OpenStreetMap operator)`,
        preuves: [
          ...item.preuves,
          `EPCI identifié : ${matchedEpci.nom} (${matchedEpci.code})`,
        ],
      });
    }
  }

  console.log(
    `OpenStreetMap (${deptCode}) : ${byImplantationInsee.size} communes alimentées (80415=${
      (byImplantationInsee.get("80415") || []).length
    }).`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

function cleanServicesList(services, maxItems = MAX_SERVICES_PER_COMMUNE) {
  const bySignature = new Map();

  for (let i = 0; i < (services || []).length; i++) {
    const raw = services[i];
    if (!raw || typeof raw !== "object") continue;

    const categorie = cleanText(raw.categorie) || "Service public";
    const nom = cleanText(raw.nom) || "Service public";
    const adresse = cleanText(raw.adresse);
    const normalizedItem = {
      ...raw,
      categorie,
      nom,
      adresse,
    };

    const sig = getDedupeSignature(normalizedItem);
    const existing = bySignature.get(sig);

    if (!existing) {
      bySignature.set(sig, normalizedItem);
    } else {
      const scoreExisting = scoreServiceCompleteness(existing);
      const scoreNew = scoreServiceCompleteness(normalizedItem);
      const merged =
        scoreNew > scoreExisting
          ? mergeTwoServices(normalizedItem, existing)
          : mergeTwoServices(existing, normalizedItem);
      bySignature.set(sig, merged);
    }
  }

  const out = [];
  let idx = 0;
  for (const srv of bySignature.values()) {
    const idService = buildServiceId(srv, idx++);
    out.push({
      ...srv,
      idService,
    });
  }

  return out.slice(0, maxItems);
}

async function canPreserveExistingValidFile(targetPath, expectedCount) {
  try {
    const raw = await fs.readFile(targetPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.communes)) return false;
    if (expectedCount && parsed.communes.length === expectedCount) return true;
    return parsed.communes.length > 0;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(targetPath, payload, validationMeta) {
  const serialized = JSON.stringify(payload, null, 2) + "\n";

  const memCheck = JSON.parse(serialized);
  if (!Array.isArray(memCheck.communes) || memCheck.communes.length === 0) {
    throw new Error("Payload JSON invalide : tableau 'communes' vide.");
  }

  const expectedCount = EXPECTED_COMMUNES_BY_DEPT[memCheck.departement?.code];
  const countMismatch =
    Boolean(expectedCount) && memCheck.communes.length !== expectedCount;

  if (
    !ALLOW_INCOMPLETE_WRITE &&
    (countMismatch || !validationMeta.hasReliableSource)
  ) {
    const hasExisting = await canPreserveExistingValidFile(
      targetPath,
      expectedCount
    );
    if (hasExisting) {
      throw new Error(
        `Écriture annulée pour préserver le fichier existant valide : communes=${memCheck.communes.length} (attendu=${expectedCount ?? "n/a"}), sourcesValides=${validationMeta.hasReliableSource}. Définissez FORCE_INCOMPLETE_WRITE=1 pour forcer.`
      );
    }
  }

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await fs.writeFile(tempPath, serialized, "utf-8");

    const tmpContent = await fs.readFile(tempPath, "utf-8");
    const tmpParsed = JSON.parse(tmpContent);
    if (
      !Array.isArray(tmpParsed.communes) ||
      tmpParsed.communes.length !== memCheck.communes.length
    ) {
      throw new Error(
        "Échec de vérification d'intégrité sur le fichier temporaire."
      );
    }

    await fs.rename(tempPath, targetPath);

    const finalContent = await fs.readFile(targetPath, "utf-8");
    const finalParsed = JSON.parse(finalContent);
    const lastCommune = finalParsed.communes[finalParsed.communes.length - 1];
    console.log(
      `Validation OK : ${finalParsed.communes.length} communes, ${
        Object.keys(finalParsed.epcis || {}).length
      } EPCI, dernière commune = "${lastCommune.nom}" (${
        lastCommune.codePostal
      }).`
    );
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

async function main() {
  const deptCode = cleanText(DEFAULT_DEPT_CODE);
  const outputPath = getOutputPath(deptCode);

  console.log(`Analyse territoriale officielle (département ${deptCode})...`);
  const [deptRes, rawCommunes, groupementsRes] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode),
    fetchGroupementsEtCompetences(deptCode),
  ]);
  const deptInfo = deptRes.data;
  const { groupementsByInsee, groupementsCatalog } = groupementsRes;

  const epcisCatalog = new Map();
  for (const [key, grp] of groupementsCatalog.entries()) {
    epcisCatalog.set(key, {
      code: grp.code || key,
      nom: grp.nom,
      nature: grp.nature,
      communesMembresInsee: [...grp.communesMembresInsee],
      competences: [...grp.competences],
      servicesIntercommunaux: [],
    });
  }

  const communesBase = rawCommunes.map((c) => {
    const lon = c.centre?.coordinates?.[0] ?? 2.3;
    const lat = c.centre?.coordinates?.[1] ?? 46.6;
    const codesPostaux =
      Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0
        ? c.codesPostaux
        : [`${deptCode}000`];

    const epciCode = cleanText(c.epci?.code || "");
    const epciNom = cleanText(c.epci?.nom || "");

    const existingGroupements = groupementsByInsee.get(c.code) || [];
    if (
      epciCode &&
      !existingGroupements.some(
        (g) =>
          g.id === epciCode ||
          normalizeKeyPart(g.nom) === normalizeKeyPart(epciNom)
      )
    ) {
      existingGroupements.unshift({
        id: epciCode,
        nom: epciNom,
        nature: "EPCI",
        competences: [],
      });
      groupementsByInsee.set(c.code, existingGroupements);
    }

    if (epciCode) {
      const epciKey = epciCode || normalizeKeyPart(epciNom);
      if (!epcisCatalog.has(epciKey)) {
        epcisCatalog.set(epciKey, {
          code: epciCode,
          nom: epciNom,
          nature: "EPCI",
          communesMembresInsee: [c.code],
          competences: [],
          servicesIntercommunaux: [],
        });
      } else {
        const entry = epcisCatalog.get(epciKey);
        if (!entry.nom && epciNom) entry.nom = epciNom;
        if (!entry.communesMembresInsee.includes(c.code)) {
          entry.communesMembresInsee.push(c.code);
        }
      }
    }

    return {
      code: c.code,
      nom: cleanText(c.nom),
      codePostal: codesPostaux[0],
      codesPostaux,
      epciCode,
      epciNom,
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  const [spRes, posteRes, basilicRes, sinoeRes, finessRes, bpeRes, osmRes] =
    await Promise.all([
      fetchServicesPublics(deptCode, communesBase),
      fetchLaPostePointsContact(deptCode, communesBase),
      fetchBasilicCulture(deptCode, communesBase, epcisCatalog),
      fetchSinoeDecheteries(deptCode, communesBase, epcisCatalog),
      fetchFinessEtablissements(deptCode, communesBase),
      fetchInseeBpeEquipements(deptCode, communesBase),
      fetchOsmServices(deptCode, communesBase, epcisCatalog),
    ]);

  const communes = communesBase
    .map((c) => {
      const merged = [
        ...(spRes.byImplantationInsee.get(c.code) || []),
        ...(posteRes.byImplantationInsee.get(c.code) || []),
        ...(basilicRes.byImplantationInsee.get(c.code) || []),
        ...(sinoeRes.byImplantationInsee.get(c.code) || []),
        ...(finessRes.byImplantationInsee.get(c.code) || []),
        ...(osmRes.byImplantationInsee.get(c.code) || []),
        ...(bpeRes.byImplantationInsee.get(c.code) || []),
      ];

      const cleaned = cleanServicesList(merged, MAX_SERVICES_PER_COMMUNE);
      const services =
        cleaned.length > 0
          ? cleaned
          : [
              {
                idService: buildServiceId(
                  {
                    categorie: "Mairie & démarches",
                    nom: `Mairie de ${c.nom}`,
                    adresse: `${c.codePostal} ${c.nom}`,
                    implantationCommuneInsee: c.code,
                    source: "API Géo",
                  },
                  0
                ),
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${c.codePostal} ${c.nom}`,
                implantationCommuneInsee: c.code,
                implantationCommuneNom: c.nom,
                telephone: "",
                siteWeb: "",
                rattachement: "confirme",
                motifRattachement:
                  "Commune officielle référencée dans l'API Géo (implantation par défaut en l'absence d'autre source)",
                source: "API Géo",
                preuves: ["Source : API Géo", `Code INSEE : ${c.code}`],
              },
            ];

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: c.codePostal,
        epciCode: c.epciCode,
        epciNom: c.epciNom,
        groupements: groupementsByInsee.get(c.code) || [],
        population: c.population,
        secteur: `Territoire ${deptCode}`,
        lat: c.lat,
        lon: c.lon,
        marches: [],
        services,
      };
    })
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));

  await enrichMissingAddressesWithBan(communes);

  const epcis = {};
  for (const [epciKey, epciEntry] of epcisCatalog.entries()) {
    const code = epciEntry.code || epciKey;
    const combinedInterco = [
      ...(sinoeRes.intercommunauxByEpci.get(code) || []),
      ...(basilicRes.intercommunauxByEpci.get(code) || []),
      ...(spRes.intercommunauxByEpci.get(code) || []),
      ...(osmRes.intercommunauxByEpci.get(code) || []),
    ];
    const cleanedInterco = cleanServicesList(combinedInterco, 200).map((s) => {
      const copy = { ...s };
      delete copy._lat;
      delete copy._lon;
      return copy;
    });
    epcis[code] = {
      code,
      nom: epciEntry.nom,
      nature: epciEntry.nature || "EPCI",
      communesMembresInsee: epciEntry.communesMembresInsee.sort(),
      competences: epciEntry.competences,
      servicesIntercommunaux: cleanedInterco,
    };
  }

  const expectedCount = EXPECTED_COMMUNES_BY_DEPT[deptCode];
  if (expectedCount && communes.length !== expectedCount) {
    console.warn(
      `Attention : ${communes.length} communes générées pour le département ${deptCode} (attendu : ${expectedCount}).`
    );
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    departement: {
      code: deptInfo.code || deptCode,
      nom: deptInfo.nom || `Département ${deptCode}`,
      totalCommunes: communes.length,
    },
    communes,
    epcis,
  };

  await writeJsonAtomic(outputPath, payload, {
    hasReliableSource:
      spRes.ok ||
      posteRes.ok ||
      basilicRes.ok ||
      sinoeRes.ok ||
      finessRes.ok ||
      bpeRes.ok ||
      osmRes.ok,
  });

  const temoin = communes.find((c) => c.insee === "80415");
  if (temoin) {
    console.log(
      `Contrôle témoin ${temoin.nom} (${temoin.insee}) : ${temoin.services.length} services ->`,
      temoin.services.map(
        (s) => `${s.categorie}: ${s.nom} | ${s.adresse} [${s.source}]`
      )
    );
    const epciTemoin = temoin.epciCode ? epcis[temoin.epciCode] : null;
    if (epciTemoin) {
      console.log(
        `Contrôle témoin EPCI ${epciTemoin.nom} (${epciTemoin.code}) : ${epciTemoin.servicesIntercommunaux.length} services intercommunaux.`
      );
    }
  }

  console.log(
    `Fichier généré (${outputPath}) : ${communes.length} communes enregistrées.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
