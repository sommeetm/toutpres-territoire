import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";
const MAX_SERVICES_PER_COMMUNE = Number(
  process.env.MAX_SERVICES_PER_COMMUNE || 150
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
    .replace(/\bVendred1\b/g, "Vendredi")
    .trim();
}

function isPureNumericCode(str) {
  return /^\d+$/.test(cleanText(str));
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
    p.includes("sisa") ||
    p.includes("msp") ||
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
    p.includes("orthoptiste") ||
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
    if (srv.externalId) {
      return `la-poste|${inseeKey}|${cleanText(srv.externalId)}`;
    }
    const cleanPoste = nomNorm
      .replace(commNorm, "")
      .replace(
        /\b(la poste|poste|annexe|agence postale communale|agence postale intercommunale|agence postale|relais poste commercant|relais poste|bureau de poste|communale|bureau de|relais|mairie|ap|rp)\b/g,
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

  if (srv.finessGeo) {
    return `finess|${inseeKey}|${cleanText(srv.finessGeo)}`;
  }

  if (srv.rpps) {
    return `rpps|${inseeKey}|${cleanText(srv.rpps)}`;
  }

  const cleanNom = nomNorm
    .replace(commNorm, "")
    .replace(/\b(de|du|des|d|l|le|la|les|sisa|selarl|scm|scp)\b/g, "")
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
  else if (
    sourceNorm.includes("finess") ||
    sourceNorm.includes("annuaire sante")
  )
    score += 37;
  else if (sourceNorm.includes("sinoe")) score += 36;
  else if (sourceNorm.includes("recherche entreprises")) score += 35;
  else if (sourceNorm.includes("openstreetmap")) score += 30;

  if (
    nomNorm &&
    !isPureNumericCode(nomNorm) &&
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
  if (!n || isPureNumericCode(n)) return true;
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

  const mergedProfessionnels = Array.from(
    new Set([
      ...(primary.professionnelsAssocies || []),
      ...(secondary.professionnelsAssocies || []),
    ])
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
    ...(mergedProfessionnels.length > 0
      ? { professionnelsAssocies: mergedProfessionnels }
      : {}),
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

function extractLaPosteHoraires(record) {
  if (!record || typeof record !== "object") return [];

  const days = [
    ["Lundi", record.horaires_lundi],
    ["Mardi", record.horaires_mardi],
    ["Mercredi", record.horaires_mercredi],
    ["Jeudi", record.horaires_jeudi],
    ["Vendredi", record.horaires_vendredi],
    ["Samedi", record.horaires_samedi],
    ["Dimanche", record.horaires_dimanche],
  ];
  const lines = [];
  for (const [label, val] of days) {
    const clean = cleanText(val);
    if (!clean || /^ferm[ée]/i.test(clean) || clean === "-") continue;
    const formatted = clean
      .replace(/(\d{1,2}):(\d{2})/g, "$1h$2")
      .replace(/\s*-\s*/g, " - ")
      .replace(/\s*;\s*|\s*\/\s*/g, " / ");
    lines.push(`${label} : ${formatted}`);
  }
  if (lines.length > 0) return lines;

  for (const [key, val] of Object.entries(record)) {
    if (!val) continue;
    const kn = normalizeKeyPart(key);
    if (kn.includes("horaire") || kn.includes("ouverture")) {
      const extracted = extractHoraires(val);
      if (extracted.length > 0) return extracted;
    }
  }

  return [];
}

function normalizeLaPostePointType(rawType = "", rawLabel = "") {
  const combined = normalizeKeyPart(`${rawType || ""} ${rawLabel || ""}`);
  if (combined.includes("agence postale communale")) {
    return "Agence postale communale";
  }
  if (combined.includes("agence postale intercommunale")) {
    return "Agence postale intercommunale";
  }
  if (combined.includes("agence postale") || /\bap\b/.test(combined)) {
    return "Agence postale communale";
  }
  if (combined.includes("relais poste")) {
    return "Relais poste commerçant";
  }
  if (combined.includes("bureau de poste")) {
    return "Bureau de poste";
  }
  return cleanText(rawType) || "Point de contact postal";
}

function buildLaPosteDisplayName(rawLabel, normalizedType, communeNom) {
  const cleanRaw = cleanText(rawLabel);

  if (normalizedType === "Agence postale communale") {
    return `Agence postale communale — ${communeNom}`;
  }
  if (normalizedType === "Agence postale intercommunale") {
    return `Agence postale intercommunale — ${communeNom}`;
  }
  if (normalizedType === "Relais poste commerçant") {
    const enseigne = cleanRaw
      .replace(
        new RegExp(communeNom.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
        ""
      )
      .replace(/\b(RP|RELAIS POSTE|LA POSTE)\b/gi, "")
      .trim();
    return enseigne
      ? `Relais poste commerçant (${enseigne}) — ${communeNom}`
      : `Relais poste commerçant — ${communeNom}`;
  }
  if (normalizedType === "Bureau de poste") {
    return `Bureau de poste — ${communeNom}`;
  }
  return cleanRaw || `Point de contact La Poste — ${communeNom}`;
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
  if (!norm || isPureNumericCode(norm)) return null;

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
  { retries = 3, timeoutMs = 20000, label = "API", headers = {} } = {}
) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "ToutPresTerritoire/0.1",
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
      return res;
    } catch (err) {
      lastError = err;
      console.warn(
        `${label} : tentative ${attempt}/${retries} échouée (${err.message})`
      );
      if (attempt < retries) {
        const waitMs = String(err.message).includes("429")
          ? 4000 * attempt
          : 1200 * attempt;
        await sleep(waitMs);
      }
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
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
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

const banSearchCache = new Map();

async function searchBanForDecheterieAddress(communeNom, codePostal = "") {
  const key = `${normalizeKeyPart(communeNom)}|${codePostal}`;
  if (banSearchCache.has(key)) return banSearchCache.get(key);

  try {
    const q = encodeURIComponent(
      `decheterie ${communeNom} ${codePostal}`.trim()
    );
    const url = `https://api-adresse.data.gouv.fr/search/?q=${q}&limit=5`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      banSearchCache.set(key, "");
      return "";
    }
    const json = await res.json();
    const feats = json?.features || [];
    for (const f of feats) {
      const props = f.properties || {};
      const normCity = normalizeKeyPart(props.city || "");
      if (normCity !== normalizeKeyPart(communeNom)) continue;
      const label = cleanText(props.label || "");
      if (hasStreetInAddress(label, communeNom, codePostal)) {
        banSearchCache.set(key, label);
        return label;
      }
    }
    banSearchCache.set(key, "");
    return "";
  } catch {
    banSearchCache.set(key, "");
    return "";
  }
}

async function enrichDecheterieAddresses(communes, epcis) {
  let updated = 0;

  for (const comm of communes) {
    for (const srv of comm.services || []) {
      if (
        normalizeCategoryKey(srv.categorie) === "decheterie" &&
        !hasStreetInAddress(
          srv.adresse,
          srv.implantationCommuneNom || comm.nom,
          comm.codePostal
        )
      ) {
        const targetCommune = srv.implantationCommuneNom || comm.nom;
        const foundAddr = await searchBanForDecheterieAddress(
          targetCommune,
          comm.codePostal
        );
        if (foundAddr) {
          srv.adresse = foundAddr;
          srv.preuves = Array.from(
            new Set([
              ...(srv.preuves || []),
              "Adresse déchèterie précisée via BAN",
            ])
          );
          updated += 1;
        }
      }
    }
  }

  for (const epci of Object.values(epcis || {})) {
    for (const srv of epci.servicesIntercommunaux || []) {
      if (
        normalizeCategoryKey(srv.categorie) === "decheterie" &&
        !hasStreetInAddress(srv.adresse, srv.implantationCommuneNom || "")
      ) {
        const targetCommune = srv.implantationCommuneNom || "";
        if (!targetCommune) continue;
        const foundAddr = await searchBanForDecheterieAddress(targetCommune, "");
        if (foundAddr) {
          srv.adresse = foundAddr;
          srv.preuves = Array.from(
            new Set([
              ...(srv.preuves || []),
              "Adresse déchèterie précisée via BAN",
            ])
          );
          updated += 1;
        }
      }
    }
  }

  if (updated > 0) {
    console.log(`Adresses déchèteries précisées via BAN : ${updated}.`);
  }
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

      const isMairie = categorie === "Mairie & démarches";

      const isExplicitEpciService =
        !isMairie &&
        (normNom.includes("communaute de communes") ||
          normNom.includes("communaute d agglomeration") ||
          normPivot.includes("epci") ||
          normPivot.includes("intercommunal"));

      const item = {
        categorie,
        nom: nomService,
        adresse: adresseTexte,
        implantationCommuneInsee: implantationInsee,
        implantationCommuneNom: communeImpl?.nom || "",
        ...(isMairie ? { communeStrict: true } : {}),
        ...(!isMairie && desserteInsees.length > 1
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
          ...(!isMairie && desserteInsees.length > 0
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
    `Annuaire Service-Public : ${byImplantationInsee.size} communes alimentées.`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

async function fetchLaPosteDatasetLines(datasetId, deptCode, labelPrefix) {
  const rows = [];
  const pageSize = 500;
  const qs = encodeURIComponent(`${deptCode}*`);
  for (let page = 1; page <= 15; page++) {
    const url = `https://data.laposte.fr/data-fair/api/v1/datasets/${encodeURIComponent(
      datasetId
    )}/lines?q=${qs}&size=${pageSize}&page=${page}`;
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 15000,
      label: `${labelPrefix} (${deptCode}, page=${page})`,
    });
    const json = await res.json();
    const results = json.results || [];
    if (results.length === 0) break;
    rows.push(...results);
    if (results.length < pageSize) break;
  }
  return rows;
}

function getLaPostePointKey(r) {
  return cleanText(
    r.identifiant ||
      r.identifiant_du_site ||
      r.id_site ||
      r.code_site ||
      ""
  );
}

function parseLaPosteOuverturRows(rows = []) {
  const dayNames = [
    "Dimanche",
    "Lundi",
    "Mardi",
    "Mercredi",
    "Jeudi",
    "Vendredi",
    "Samedi",
  ];
  const orderedDays = [
    "Lundi",
    "Mardi",
    "Mercredi",
    "Jeudi",
    "Vendredi",
    "Samedi",
    "Dimanche",
  ];
  const byDay = new Map();

  for (const row of rows) {
    const direct = extractLaPosteHoraires(row);
    if (direct.length > 0) {
      return direct;
    }

    const dateStr = cleanText(
      row.date || row.date_ouverture || row.jour || ""
    );
    const plage = cleanText(
      row.plage_horaire ||
        row.plages_horaires ||
        row.horaires_ouverture ||
        (row.heure_debut && row.heure_fin
          ? `${formatHeureCourte(row.heure_debut)} - ${formatHeureCourte(
              row.heure_fin
            )}`
          : "")
    );
    if (!dateStr || !plage || /ferm[ée]/i.test(plage)) continue;

    let dayLabel = "";
    const parsedDate = new Date(dateStr);
    if (!Number.isNaN(parsedDate.getTime())) {
      dayLabel = dayNames[parsedDate.getUTCDay()];
    } else {
      const found = orderedDays.find((d) =>
        normalizeKeyPart(dateStr).startsWith(normalizeKeyPart(d))
      );
      if (found) dayLabel = found;
    }

    if (dayLabel && !byDay.has(dayLabel)) {
      const formatted = plage
        .replace(/(\d{1,2}):(\d{2})/g, "$1h$2")
        .replace(/\s*-\s*/g, " - ")
        .replace(/\s*;\s*|\s*\/\s*/g, " / ");
      byDay.set(dayLabel, formatted);
    }
  }

  return orderedDays
    .filter((d) => byDay.has(d))
    .map((d) => `${d} : ${byDay.get(d)}`);
}

async function fetchLaPostePointsContact(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  try {
    const [baseLines, detailLines, horairesLines] = await Promise.all([
      fetchLaPosteDatasetLines(
        "laposte-poincont",
        deptCode,
        "La Poste Poincont"
      ).catch(() => []),
      fetchLaPosteDatasetLines(
        "laposte-poincont2",
        deptCode,
        "La Poste Poincont2"
      ).catch(() => []),
      fetchLaPosteDatasetLines(
        "laposte-ouvertur",
        deptCode,
        "La Poste Ouvertur"
      ).catch(() => []),
    ]);

    const detailByKey = new Map();
    for (const d of detailLines) {
      const k = getLaPostePointKey(d);
      if (k) detailByKey.set(k, d);
    }

    const horairesByKey = new Map();
    for (const h of horairesLines) {
      const k = getLaPostePointKey(h);
      if (k) {
        const list = horairesByKey.get(k) || [];
        list.push(h);
        horairesByKey.set(k, list);
      }
    }

    const combinedRows = [...baseLines, ...detailLines];
    if (combinedRows.length > 0) ok = true;

    for (const r of combinedRows) {
      const pointKey = getLaPostePointKey(r);
      const det = pointKey ? detailByKey.get(pointKey) || {} : {};
      const mergedRaw = { ...r, ...det };

      const insee = cleanText(
        mergedRaw.code_insee || mergedRaw.code_insee_commune || ""
      );
      const cp = cleanText(mergedRaw.code_postal || "");
      if (!insee.startsWith(deptCode) && !cp.startsWith(deptCode)) continue;

      const communeImpl =
        communesByCode.get(insee) ||
        resolveCommuneImplantation(
          {
            insee,
            cp,
            commune: cleanText(mergedRaw.localite || mergedRaw.commune || ""),
          },
          communesBase,
          deptCode
        );
      if (!communeImpl) continue;

      const rawType = cleanText(
        mergedRaw.caracteristique_du_site ||
          mergedRaw.type_de_site ||
          mergedRaw.categorie_du_site ||
          ""
      );
      const rawLabel = cleanText(
        mergedRaw.libelle_du_site || mergedRaw.nom_du_site || ""
      );
      const typeNormalise = normalizeLaPostePointType(rawType, rawLabel);
      const libelle = buildLaPosteDisplayName(
        rawLabel,
        typeNormalise,
        communeImpl.nom
      );

      const adresse = cleanText(
        [
          mergedRaw.adresse,
          mergedRaw.complement_d_adresse,
          mergedRaw.code_postal || communeImpl.codePostal,
          mergedRaw.localite || communeImpl.nom,
        ]
          .filter(Boolean)
          .join(" ")
      );

      const tel = formatPhoneFr(
        mergedRaw.numero_de_telephone || mergedRaw.telephone || ""
      );
      const siteWeb =
        extractSiteWeb(mergedRaw.site_internet || mergedRaw.url || "") ||
        "https://localiser.laposte.fr/";

      let horairesPoste = extractLaPosteHoraires(mergedRaw);
      if (
        horairesPoste.length === 0 &&
        pointKey &&
        horairesByKey.has(pointKey)
      ) {
        horairesPoste = parseLaPosteOuverturRows(horairesByKey.get(pointKey));
      }

      const item = {
        categorie: "La Poste",
        ...(pointKey ? { externalId: `laposte-${pointKey}` } : {}),
        nom: libelle,
        adresse,
        implantationCommuneInsee: communeImpl.code,
        implantationCommuneNom: communeImpl.nom,
        telephone: tel,
        siteWeb,
        ...(horairesPoste.length > 0 ? { horaires: horairesPoste } : {}),
        rattachement: "confirme",
        motifRattachement:
          "Point de contact postal physiquement implanté sur la commune (Open Data La Poste)",
        source: "Open Data La Poste",
        preuves: [
          "Source : Open Data La Poste",
          `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
          `Type de point de contact : ${typeNormalise}`,
          ...(rawLabel ? [`Libellé réseau La Poste : ${rawLabel}`] : []),
          ...(pointKey ? [`Identifiant point de contact : ${pointKey}`] : []),
        ],
      };

      if (!byImplantationInsee.has(communeImpl.code)) {
        byImplantationInsee.set(communeImpl.code, []);
      }
      byImplantationInsee.get(communeImpl.code).push(item);
    }
  } catch (err) {
    console.warn(`Open Data La Poste (${deptCode}) : ${err.message}`);
  }

  console.log(
    `Open Data La Poste : ${byImplantationInsee.size} communes alimentées.`
  );
  return { byImplantationInsee, ok };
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
    horaires: "",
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
      !isPureNumericCode(s) &&
      (k.includes("installation") ||
        k.includes("decheter") ||
        k.includes("nom") ||
        k.includes("libelle") ||
        k.includes("service"))
    ) {
      out.nom = s;
    }

    if (!out.adresse && k.includes("adress")) out.adresse = s;

    if (
      !out.maitreOuvrage &&
      !isPureNumericCode(s) &&
      (k.includes("moa") ||
        k.includes("maitre") ||
        k.includes("collectivite") ||
        k.includes("epci"))
    ) {
      out.maitreOuvrage = s;
    }

    if (
      !out.gestionnaire &&
      !isPureNumericCode(s) &&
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
    if (!out.horaires && (k.includes("horaire") || k.includes("ouverture"))) {
      out.horaires = s;
    }
  }

  return out;
}

function buildDecheterieLabel(f, communeImpl, epciGestion) {
  const lieu = communeImpl?.nom || f.commune || "";
  const intercoLabel = epciGestion?.nom || f.maitreOuvrage || "";
  const rawNom = cleanText(f.nom);

  if (rawNom && !isPureNumericCode(rawNom)) {
    const lowNom = normalizeKeyPart(rawNom);
    const hasDechet = lowNom.includes("dechet");
    const base = hasDechet
      ? rawNom
      : lieu
      ? `Déchèterie ${lieu} — ${rawNom}`
      : `Déchèterie ${rawNom}`;

    if (
      intercoLabel &&
      !normalizeKeyPart(base).includes(normalizeKeyPart(intercoLabel))
    ) {
      return `${base} (${intercoLabel})`;
    }
    return base;
  }

  if (lieu) {
    return intercoLabel
      ? `Déchèterie de ${lieu} (${intercoLabel})`
      : `Déchèterie de ${lieu}`;
  }

  return intercoLabel ? `Déchèterie (${intercoLabel})` : "Déchèterie";
}

async function fetchSinoeDecheteries(deptCode, communesBase, epcisCatalog) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  let ok = false;

  const datasetId = "sinoe-(r)-annuaire-des-decheteries-dma";
  const allDeptLines = [];

  try {
    const pageSize = 500;
    const qs = encodeURIComponent(`${deptCode}*`);
    for (let page = 1; page <= 10; page++) {
      const url = `https://data.ademe.fr/data-fair/api/v1/datasets/${encodeURIComponent(
        datasetId
      )}/lines?q=${qs}&size=${pageSize}&page=${page}`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 15000,
        label: `ADEME SINOE (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const results = json.results || [];
      if (results.length === 0) break;
      allDeptLines.push(...results);
      if (results.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`ADEME SINOE (${deptCode}) : ${err.message}`);
  }

  const cpPrefixRegex = new RegExp(`^${deptCode}\\d{3}$`);
  const deptLines = allDeptLines.filter((row) => {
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

  if (deptLines.length > 0) ok = true;

  for (const row of deptLines) {
    const f = extractSinoeFields(row);
    const communeImpl = resolveCommuneImplantation(f, communesBase, deptCode);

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
    const epciGestion =
      epciMoa ||
      epciGest ||
      (communeImpl?.epciCode
        ? { code: communeImpl.epciCode, nom: communeImpl.epciNom }
        : null);

    const nomInstallation = buildDecheterieLabel(f, communeImpl, epciGestion);

    const adresseComplete = cleanText(
      [
        f.adresse,
        f.cp || communeImpl?.codePostal || "",
        communeImpl?.nom || f.commune || "",
      ]
        .filter(Boolean)
        .join(" ")
    );

    const horairesParsed = f.horaires ? extractHoraires(f.horaires) : [];
    const gestionnaireClean =
      f.gestionnaire && !isPureNumericCode(f.gestionnaire)
        ? f.gestionnaire
        : epciGestion?.nom || "";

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
        ...(horairesParsed.length > 0 ? { horaires: horairesParsed } : {}),
        collectiviteCompetente: epciGestion?.nom || communeImpl.epciNom || "",
        gestionnaire: gestionnaireClean,
        rattachement: "confirme",
        motifRattachement:
          "Établissement physiquement implanté sur la commune (ADEME SINOE)",
        source: "ADEME SINOE",
        preuves: [
          `Source : ADEME SINOE (${datasetId})`,
          `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
          ...(epciGestion?.nom
            ? [`Intercommunalité : ${epciGestion.nom}`]
            : []),
          ...(gestionnaireClean ? [`Gestionnaire : ${gestionnaireClean}`] : []),
        ],
      };

      if (!byImplantationInsee.has(communeImpl.code)) {
        byImplantationInsee.set(communeImpl.code, []);
      }
      byImplantationInsee.get(communeImpl.code).push(itemCommune);
    }

    if (epciGestion?.code) {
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
        ...(horairesParsed.length > 0 ? { horaires: horairesParsed } : {}),
        collectiviteCompetente: epciGestion.nom,
        gestionnaire: gestionnaireClean || epciGestion.nom,
        rattachement: "confirme",
        motifRattachement: `Déchèterie intercommunale rattachée à ${epciGestion.nom} (ADEME SINOE)`,
        source: "ADEME SINOE",
        preuves: [
          `Source : ADEME SINOE (${datasetId})`,
          `EPCI : ${epciGestion.nom} (${epciGestion.code})`,
          ...(communeImpl
            ? [`Implantation : ${communeImpl.nom} (${communeImpl.code})`]
            : []),
          ...(gestionnaireClean ? [`Gestionnaire : ${gestionnaireClean}`] : []),
        ],
      };

      if (!intercommunauxByEpci.has(epciGestion.code)) {
        intercommunauxByEpci.set(epciGestion.code, []);
      }
      intercommunauxByEpci.get(epciGestion.code).push(itemEpci);
    }
  }

  console.log(
    `ADEME SINOE (${deptCode}) : ${byImplantationInsee.size} communes d'implantation, ${intercommunauxByEpci.size} EPCI alimentés.`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

function evaluateHealthSireneEntity({
  nomEnseigne,
  adresse,
  naf,
  natureJuridique,
}) {
  const normName = normalizeKeyPart(nomEnseigne);
  const normAddr = normalizeKeyPart(adresse);
  const cleanNaf = cleanText(naf).toUpperCase();
  const cleanNj = cleanText(natureJuridique);

  if (
    cleanNaf === "52.10B" ||
    cleanNaf === "68.20B" ||
    cleanNaf === "86.90D" ||
    cleanNaf === "88.91A" ||
    /\b(halte garderie|creche|raperie|cooperative|agricole|ferme|exploitation|stockage|entrepot|silo|logistique|transports?)\b/.test(
      normName
    ) ||
    /\b(raperie|cooperative)\b/.test(normAddr) ||
    (normName === "maison medicale" && normAddr.includes("mairie"))
  ) {
    return { keep: false, isMaisonSante: false };
  }

  const allowedHealthNafs = new Set([
    "47.73Z",
    "86.10Z",
    "86.21Z",
    "86.22C",
    "86.23Z",
    "86.90A",
    "86.90B",
    "86.90E",
    "86.90F",
  ]);

  const isMaisonSanteLabel =
    /\bsisa\b/.test(normName) ||
    /\bmsp\b/.test(normName) ||
    normName.includes("maison de sante") ||
    normName.includes("maison medicale") ||
    normName.includes("pole de sante") ||
    normName.includes("centre de sante") ||
    normName.includes("cabinet medical") ||
    normName.includes("centre medical");

  if (cleanNj === "6599") {
    return { keep: true, isMaisonSante: true };
  }

  if (isMaisonSanteLabel && allowedHealthNafs.has(cleanNaf)) {
    return { keep: true, isMaisonSante: true };
  }

  if (allowedHealthNafs.has(cleanNaf)) {
    return { keep: true, isMaisonSante: false };
  }

  return { keep: false, isMaisonSante: false };
}

async function fetchSanteRechercheEntreprises(deptCode, communesBase) {
  const byImplantationInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  let ok = false;

  const queries = [
    "maison de sante",
    "maison medicale",
    "maison pluriprofessionnelle",
    "pole de sante",
    "centre de sante",
    "centre medical",
    "sisa",
    "msp",
    "cabinet medical",
    "pharmacie",
    "infirmier",
    "kinesitherapeute",
    "dentiste",
  ];

  const nafCodes = [
    "86.21Z",
    "47.73Z",
    "86.23Z",
    "86.90E",
    "86.10Z",
    "86.22C",
    "86.90A",
    "86.90B",
    "86.90F",
  ];

  const seenSiret = new Set();
  let consecutive429 = 0;

  const ingestSirenePage = (results = []) => {
    for (const ent of results) {
      const allEtabs = [
        ...(ent.siege ? [ent.siege] : []),
        ...(Array.isArray(ent.matching_etablissements)
          ? ent.matching_etablissements
          : []),
      ];

      for (const etab of allEtabs) {
        const insee = cleanText(etab.commune || ent.siege?.commune || "");
        const cp = cleanText(etab.code_postal || ent.siege?.code_postal || "");
        if (!insee.startsWith(deptCode) && !cp.startsWith(deptCode)) {
          continue;
        }

        const commune =
          communesByCode.get(insee) ||
          resolveCommuneImplantation(
            {
              insee,
              cp,
              commune: cleanText(
                etab.libelle_commune || ent.siege?.libelle_commune || ""
              ),
            },
            communesBase,
            deptCode
          );
        if (!commune) continue;

        const nomEnseigne = cleanText(
          (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
            etab.nom_commercial ||
            ent.nom_complet ||
            ent.nom_raison_sociale ||
            ""
        );
        const naf = cleanText(
          etab.activite_principale || ent.activite_principale || ""
        );
        const natureJuridique = cleanText(ent.nature_juridique || "");
        const adresse = cleanText(
          etab.adresse ||
            [
              etab.numero_voie,
              etab.type_voie,
              etab.libelle_voie,
              cp || commune.codePostal,
              commune.nom,
            ]
              .filter(Boolean)
              .join(" ")
        );

        const evalResult = evaluateHealthSireneEntity({
          nomEnseigne,
          adresse,
          naf,
          natureJuridique,
        });
        if (!evalResult.keep) continue;

        const siret = cleanText(etab.siret || ent.siren || "");
        if (siret && seenSiret.has(siret)) continue;
        if (siret) seenSiret.add(siret);

        const nomAffiche =
          evalResult.isMaisonSante &&
          !/maison|pole|centre|sisa|msp|cabinet/i.test(nomEnseigne)
            ? `Maison de santé — ${nomEnseigne}`
            : nomEnseigne || `Structure de santé - ${commune.nom}`;

        const item = {
          categorie: "Santé & urgences",
          nom: nomAffiche,
          adresse,
          implantationCommuneInsee: commune.code,
          implantationCommuneNom: commune.nom,
          telephone: "",
          siteWeb: "",
          rattachement: "confirme",
          motifRattachement: evalResult.isMaisonSante
            ? "Maison de santé / structure de soins implantée sur la commune (Répertoire SIRENE)"
            : "Structure de santé ou officine implantée sur la commune (Répertoire SIRENE)",
          source: "Recherche Entreprises (SIRENE)",
          preuves: [
            "Source : API Recherche Entreprises (SIRENE)",
            `Commune d'implantation : ${commune.nom} (${commune.code})`,
            ...(naf ? [`Code NAF : ${naf}`] : []),
            ...(natureJuridique === "6599"
              ? ["Statut : SISA (Maison de santé pluridisciplinaire)"]
              : []),
            ...(siret ? [`SIRET : ${siret}`] : []),
          ],
        };

        if (!byImplantationInsee.has(commune.code)) {
          byImplantationInsee.set(commune.code, []);
        }
        byImplantationInsee.get(commune.code).push(item);
      }
    }
  };

  for (const q of queries) {
    if (consecutive429 >= 3) {
      console.warn(
        "Recherche Entreprises : quota HTTP 429 atteint, pause de 8s..."
      );
      await sleep(8000);
      consecutive429 = 0;
    }

    for (let page = 1; page <= 6; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
          q
        )}&departement=${encodeURIComponent(deptCode)}&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 12000,
          label: `Recherche Entreprises Santé (${q}, p=${page})`,
        });
        const json = await res.json();
        const results = json.results || [];
        consecutive429 = 0;
        if (results.length === 0) break;
        ok = true;
        ingestSirenePage(results);
        if (results.length < 25) break;
        await sleep(600);
      } catch (err) {
        if (String(err.message).includes("429")) {
          consecutive429 += 1;
          await sleep(4500);
        } else {
          console.warn(`Recherche Entreprises (${q}) : ${err.message}`);
        }
        break;
      }
    }
  }

  for (const nafCode of nafCodes) {
    if (consecutive429 >= 3) {
      console.warn(
        "Recherche Entreprises NAF : limite HTTP 429 atteinte, pause de 8s..."
      );
      await sleep(8000);
      consecutive429 = 0;
    }

    for (let page = 1; page <= 12; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?departement=${encodeURIComponent(
          deptCode
        )}&activite_principale=${encodeURIComponent(
          nafCode
        )}&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 12000,
          label: `Recherche Entreprises NAF (${nafCode}, p=${page})`,
        });
        const json = await res.json();
        const results = json.results || [];
        consecutive429 = 0;
        if (results.length === 0) break;
        ok = true;
        ingestSirenePage(results);
        if (results.length < 25) break;
        await sleep(650);
      } catch (err) {
        if (String(err.message).includes("429")) {
          consecutive429 += 1;
          await sleep(4500);
        } else {
          console.warn(`Recherche Entreprises NAF (${nafCode}) : ${err.message}`);
        }
        break;
      }
    }
  }

  console.log(
    `Recherche Entreprises Santé (${deptCode}) : ${byImplantationInsee.size} communes alimentées.`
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
          ? "Relais poste commerçant"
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

function buildOverpassUnion(filterBlock, scopeExpr) {
  const filters = filterBlock
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const lines = [];
  for (const f of filters) {
    const cleanFilter = f.replace(/^nwr/, "").replace(/;$/, "");
    lines.push(`  node${cleanFilter}${scopeExpr};`);
    lines.push(`  way${cleanFilter}${scopeExpr};`);
    lines.push(`  relation${cleanFilter}${scopeExpr};`);
  }
  return lines.join("\n");
}

async function fetchOsmServices(deptCode, communesBase, epcisCatalog) {
  const byImplantationInsee = new Map();
  const intercommunauxByEpci = new Map();
  let ok = false;

  const filterBlock = `
  ["amenity"="townhall"];
  ["amenity"="post_office"];
  ["post_office"];
  ["amenity"="library"];
  ["amenity"="recycling"]["recycling_type"="centre"];
  ["amenity"="waste_disposal"];
  ["amenity"="police"];
  ["amenity"~"^(doctors|clinic|hospital|pharmacy|dentist|nursing_home)$"];
  ["healthcare"~"^(centre|doctor|pharmacy|clinic|hospital|dentist|physiotherapist|nurse|midwife|psychotherapist|podiatrist|speech_therapist|laboratory)$"];
  ["tourism"="information"]["information"="office"];
  `.trim();

  const areaQuery = `
[out:json][timeout:60];
area["ref:INSEE"="${deptCode}"]["admin_level"="6"]->.dept;
(
${buildOverpassUnion(filterBlock, "(area.dept)")}
);
out center tags;
  `.trim();

  const bboxQuery = `
[out:json][timeout:60];
(
${buildOverpassUnion(filterBlock, "(49.6,1.35,50.35,3.2)")}
);
out center tags;
  `.trim();

  const queriesToTry = [
    { name: `area-${deptCode}`, query: areaQuery },
    { name: "bbox-somme", query: bboxQuery },
  ];

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ];

  let elements = [];
  for (const qObj of queriesToTry) {
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "User-Agent": "ToutPresTerritoire/0.1",
          },
          body: `data=${encodeURIComponent(qObj.query)}`,
          signal: AbortSignal.timeout(45000),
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
      rawName && !isPureNumericCode(rawName)
        ? rawName
        : cleanText(tags.operator || "") && !isPureNumericCode(tags.operator)
        ? `${classified.defaultNom} - ${cleanText(tags.operator)}`
        : `${classified.defaultNom} - ${communeImpl.nom}`;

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

    const isMairie = classified.categorie === "Mairie & démarches";

    const item = {
      categorie: classified.categorie,
      nom,
      adresse,
      implantationCommuneInsee: communeImpl.code,
      implantationCommuneNom: communeImpl.nom,
      ...(isMairie ? { communeStrict: true } : {}),
      telephone: formatPhoneFr(tags.phone || tags["contact:phone"] || ""),
      siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || ""),
      ...(horairesParsed.length > 0 ? { horaires: horairesParsed } : {}),
      ...(operator && !isPureNumericCode(operator)
        ? { gestionnaire: operator }
        : {}),
      rattachement: "confirme",
      motifRattachement:
        "Équipement géolocalisé sur la commune (OpenStreetMap)",
      source: "OpenStreetMap",
      preuves: [
        `Source : OpenStreetMap (${el.type}/${el.id})`,
        `Commune d'implantation : ${communeImpl.nom} (${communeImpl.code})`,
        ...(operator && !isPureNumericCode(operator)
          ? [`Opérateur OSM : ${operator}`]
          : []),
      ],
      ...(typeof lat === "number" && typeof lon === "number"
        ? { _lat: lat, _lon: lon }
        : {}),
    };

    if (!byImplantationInsee.has(communeImpl.code)) {
      byImplantationInsee.set(communeImpl.code, []);
    }
    byImplantationInsee.get(communeImpl.code).push(item);

    const matchedEpci =
      !isMairie && operator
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
    `OpenStreetMap (${deptCode}) : ${byImplantationInsee.size} communes alimentées.`
  );
  return { byImplantationInsee, intercommunauxByEpci, ok };
}

async function enrichHealthContactDetails(communes) {
  let enrichedCount = 0;
  const targets = [];

  for (const comm of communes) {
    for (const srv of comm.services || []) {
      if (
        srv.categorie === "Santé & urgences" &&
        (!srv.telephone || !srv.siteWeb || !srv.horaires?.length)
      ) {
        targets.push({ comm, srv });
      }
    }
  }

  const uniqueCommuneQueries = Array.from(
    new Map(
      targets.map(({ comm, srv }) => [
        `${comm.code}|${normalizeKeyPart(srv.nom).slice(0, 24)}`,
        { comm, srv },
      ])
    ).values()
  ).slice(0, 180);

  const santeByCommune = new Map();

  for (const { comm, srv } of uniqueCommuneQueries) {
    if (santeByCommune.has(comm.code)) continue;
    try {
      const q = encodeURIComponent(`${srv.nom} ${comm.codePostal} ${comm.nom}`);
      const url = `https://www.sante.fr/api/v1/search?q=${q}`;
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "ToutPresTerritoire/0.1",
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const items = Array.isArray(json?.results)
        ? json.results
        : Array.isArray(json?.data)
        ? json.data
        : [];
      if (items.length > 0) {
        santeByCommune.set(comm.code, items);
      }
    } catch {
      // Silencieux si l'endpoint Santé.fr n'est pas accessible
    }
  }

  for (const { comm, srv } of targets) {
    const candidates = santeByCommune.get(comm.code) || [];
    const srvNorm = normalizeKeyPart(srv.nom);
    const match = candidates.find((c) => {
      const candNorm = normalizeKeyPart(
        c?.title || c?.name || c?.libelle || c?.nom || ""
      );
      return (
        candNorm &&
        (candNorm.includes(srvNorm) || srvNorm.includes(candNorm))
      );
    });
    if (!match) continue;

    const tel = formatPhoneFr(
      match.phone || match.telephone || match.tel || ""
    );
    const web = extractSiteWeb(match.website || match.url || match.site || "");
    const hours = extractHoraires(
      match.opening_hours || match.horaires || match.plages_ouverture || ""
    );

    let changed = false;
    if (!srv.telephone && tel) {
      srv.telephone = tel;
      changed = true;
    }
    if (!srv.siteWeb && web) {
      srv.siteWeb = web;
      changed = true;
    }
    if ((!srv.horaires || srv.horaires.length === 0) && hours.length > 0) {
      srv.horaires = hours;
      changed = true;
    }
    if (changed) {
      srv.preuves = Array.from(
        new Set([...(srv.preuves || []), "Coordonnées/horaires enrichis"])
      );
      enrichedCount += 1;
    }
  }

  if (enrichedCount > 0) {
    console.log(`Enrichissement Santé : ${enrichedCount} fiches complétées.`);
  }
}

function cleanServicesList(
  services,
  maxItems = MAX_SERVICES_PER_COMMUNE,
  ownerInsee = ""
) {
  const bySignature = new Map();

  for (let i = 0; i < (services || []).length; i++) {
    const raw = services[i];
    if (!raw || typeof raw !== "object") continue;

    const categorie = cleanText(raw.categorie) || "Service public";
    const implInsee = cleanText(raw.implantationCommuneInsee);

    if (
      categorie === "Mairie & démarches" &&
      ownerInsee &&
      implInsee &&
      implInsee !== ownerInsee
    ) {
      continue;
    }

    const nom = cleanText(raw.nom) || "Service public";
    const adresse = cleanText(raw.adresse);
    const normalizedItem = {
      ...raw,
      categorie,
      nom,
      adresse,
      ...(categorie === "Mairie & démarches" ? { communeStrict: true } : {}),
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
    const copy = { ...srv, idService };
    delete copy.externalId;
    delete copy.finessGeo;
    delete copy.rpps;
    out.push(copy);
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
  const [deptRes, rawCommunes] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode),
  ]);
  const deptInfo = deptRes.data;

  const epcisCatalog = new Map();
  const groupementsByInsee = new Map();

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

  const [spRes, posteRes, sinoeRes, santeRes, osmRes] = await Promise.all([
    fetchServicesPublics(deptCode, communesBase),
    fetchLaPostePointsContact(deptCode, communesBase),
    fetchSinoeDecheteries(deptCode, communesBase, epcisCatalog),
    fetchSanteRechercheEntreprises(deptCode, communesBase),
    fetchOsmServices(deptCode, communesBase, epcisCatalog),
  ]);

  const communes = communesBase
    .map((c) => {
      const merged = [
        ...(spRes.byImplantationInsee.get(c.code) || []),
        ...(posteRes.byImplantationInsee.get(c.code) || []),
        ...(sinoeRes.byImplantationInsee.get(c.code) || []),
        ...(santeRes.byImplantationInsee.get(c.code) || []),
        ...(osmRes.byImplantationInsee.get(c.code) || []),
      ];

      const cleaned = cleanServicesList(
        merged,
        MAX_SERVICES_PER_COMMUNE,
        c.code
      );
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
                communeStrict: true,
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
  await enrichHealthContactDetails(communes);

  const epcis = {};
  for (const [epciKey, epciEntry] of epcisCatalog.entries()) {
    const code = epciEntry.code || epciKey;
    const combinedInterco = [
      ...(sinoeRes.intercommunauxByEpci.get(code) || []),
      ...(spRes.intercommunauxByEpci.get(code) || []),
      ...(osmRes.intercommunauxByEpci.get(code) || []),
    ].filter((s) => s.categorie !== "Mairie & démarches");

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

  await enrichDecheterieAddresses(communes, epcis);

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
      spRes.ok || posteRes.ok || sinoeRes.ok || santeRes.ok || osmRes.ok,
  });

  console.log(
    `Fichier généré (${outputPath}) : ${communes.length} communes enregistrées.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
