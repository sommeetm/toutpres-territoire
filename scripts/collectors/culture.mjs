// collectors/culture.mjs : Basilic + Annuaire Service-Public + OpenStreetMap + Wikidata + Enrichissement BAN & SIRENE
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  cleanText, extractEmail, extractHoraires, extractSiteWeb,
  formatPhoneFr, formatServicePublicAddress, slugify,
} from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const LABEL = "Culture";
const TODAY = new Date().toISOString().slice(0, 10);
const CACHE_DIR = path.resolve("scripts/.cache/culture");
const UA = "ToutPres-territoire/1.0 (+https://territoire.toutpres.org)";
const MIN_DIRECT = 40;
const MAX_KM = 35;

const QUOTAS = {
  lecture: 3,
  cinema: 3,
  musique: 3,
  spectacle: 2,
  musee: 2,
  culturel: 1,
};

export const norm = (s) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const GENERIC_NAMES = new Set([
  "conservatoire",
  "bibliotheque",
  "mediatheque",
  "ludotheque",
  "cinema",
  "theatre",
  "musee",
  "centre culturel",
  "espace culturel",
  "ecole de musique",
]);

function isGenericName(name) {
  return GENERIC_NAMES.has(norm(name));
}

function canonicalName(s) {
  return norm(s)
    .replace(/^\d+\s+/, "")
    .replace(/\b(de la somme|du departement de la somme|de somme|somme)\b/g, " ")
    .replace(/\b(a rayonnement regional|a rayonnement departemental|a rayonnement communal|a rayonnement intercommunal)\b/g, " ")
    .replace(/\b(de|du|des|la|le|les|l|d|et|a|au|aux)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalStreet(addr) {
  return norm(addr)
    .replace(/\b\d{5}\b/g, " ")
    .replace(/\b(r|rue|chem|chemin|av|avenue|bd|boulevard|pl|place|all|allee|imp|impasse|rte|route|fg|faubourg|bis|ter)\b/g, " ")
    .replace(/^\d+\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function expandStreetAbbreviations(addr) {
  if (!addr) return "";
  return cleanText(addr)
    .replace(/\b(\d+)\s*,\s*/g, "$1 ")
    .replace(/\br\.\s*/gi, "Rue ")
    .replace(/\bav\.\s*/gi, "Avenue ")
    .replace(/\bbd\.\s*/gi, "Boulevard ")
    .replace(/\bpl\.\s*/gi, "Place ")
    .replace(/\bchem\.\s*/gi, "Chemin ")
    .replace(/\ball\.\s*/gi, "Allée ")
    .replace(/\bimp\.\s*/gi, "Impasse ")
    .replace(/\brte\.\s*/gi, "Route ")
    .replace(/\bfg\.\s*/gi, "Faubourg ");
}

function formatFullAddress(rawAddr, codePostal, communeNom) {
  const expanded = expandStreetAbbreviations(rawAddr);
  const cp = cleanText(codePostal || "");
  const city = cleanText(communeNom || "");
  if (!expanded) {
    return [cp, city].filter(Boolean).join(" ") || null;
  }
  const hasCp = cp && expanded.includes(cp);
  const hasCity = city && norm(expanded).includes(norm(city));
  if (hasCp && hasCity) return expanded;
  const suffix = [hasCp ? "" : cp, hasCity ? "" : city].filter(Boolean).join(" ");
  return suffix ? `${expanded}, ${suffix}` : expanded;
}

function completenessScore(item) {
  let score = 0;
  if (Array.isArray(item.horaires) && item.horaires.length > 0) score += 5;
  if (item.telephone) score += 4;
  if (item.siteWeb) score += 3;
  if (item.email) score += 2;
  if (!isGenericName(item.nom)) score += 4;
  if ((item.nom || "").length > 16) score += 1;
  if (item.adresse && /\b\d{5}\b/.test(item.adresse) && !/\br\.\s/i.test(item.adresse)) score += 3;
  else if (item.adresse) score += 1;
  if (item.source?.type === "service_public") score += 2;
  if (item.statutVerification === "confirme") score += 1;
  if (!/^\d+\s*-/.test(item.nom || "")) score += 1;
  return score;
}

function pickBestName(primaryName, secondaryName) {
  const pClean = cleanText(primaryName || "");
  const sClean = cleanText(secondaryName || "");
  if (!pClean) return sClean;
  if (!sClean) return pClean;
  const pGen = isGenericName(pClean);
  const sGen = isGenericName(sClean);
  if (pGen && !sGen) return sClean;
  if (!pGen && sGen) return pClean;
  if (/^\d+\s*-/.test(pClean) && !/^\d+\s*-/.test(sClean)) return sClean;
  if (!/^\d+\s*-/.test(pClean) && /^\d+\s*-/.test(sClean)) return pClean;
  return sClean.length > pClean.length + 4 ? sClean : pClean;
}

const EXCLUDED = /\b(dreal|udap|caue|drac|ddt|ddtm|direction (regionale|departementale)|unite departementale|conseil d architecture|librairie|mairie|office de tourisme|salle des fetes|salle polyvalente|salle communale|foyer rural|maison des associations)\b/;

const TYPES = [
  [/\b(bibliobus|mediabus|bibliotheque departementale|mediatheque departementale)\b/, "bibliotheque_itinerante", "lecture"],
  [/\bmediatheque\b/, "mediatheque", "lecture"],
  [/\bludotheque\b/, "ludotheque", "lecture"],
  [/\b(bibliotheque|point lecture|relais lecture|centre de documentation)\b/, "bibliotheque", "lecture"],
  [/\barchives departementales\b/, "archives", "culturel"],
  [/\b(cinema|cine)\b/, "cinema", "cinema"],
  [/\b(conservatoire|ecole (intercommunale |municipale )?de musique|ecole de musique|studios? de repetition|creation musicale|harmonie|orchestre)\b/, "musique", "musique"],
  [/\b(theatre|opera|salle de spectacles?|scene)\b/, "spectacle", "spectacle"],
  [/\bmusee\b/, "musee", "musee"],
  [/\b(centre culturel|espace culturel|maison de la culture|centre d art|ateliers? (culturels?|d art))\b/, "lieu_culturel", "culturel"],
];

function classify(text) {
  const t = norm(text);
  if (!t || EXCLUDED.test(t)) return null;
  const hit = TYPES.find(([re]) => re.test(t));
  return hit ? { type: hit[1], famille: hit[2] } : null;
}

export function km(aLat, aLon, bLat, bLon) {
  if (![aLat, aLon, bLat, bLon].every(Number.isFinite)) return Infinity;
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 +
    Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const num = (v) => {
  const n = Number(String(v ?? "").trim().replace(",", "."));
  return String(v ?? "").trim() && Number.isFinite(n) ? n : null;
};

const DAYS_MAP = {
  mo: "Lundi",
  tu: "Mardi",
  we: "Mercredi",
  th: "Jeudi",
  fr: "Vendredi",
  sa: "Samedi",
  su: "Dimanche",
};
const DAY_ORDER = ["mo", "tu", "we", "th", "fr", "sa", "su"];

function fmtTime(hm) {
  const m = String(hm || "").trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return hm;
  const h = m[1].padStart(2, "0");
  const min = (m[2] || "00").padStart(2, "0");
  return `${h}h${min}`;
}

function parseOsmOpeningHours(raw) {
  if (!raw || typeof raw !== "string") return [];
  const clean = raw.trim();
  if (!clean || /^24\/7$/i.test(clean)) return [];

  const byDay = new Map();
  for (const part of clean.split(";")) {
    const rule = part.trim();
    if (!rule || /\boff\b|\bclosed\b/i.test(rule)) continue;

    const match = rule.match(
      /^(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?(?:\s*,\s*(Mo|Tu|We|Th|Fr|Sa|Su))*\s+(.+)$/i
    );
    if (!match) continue;

    const prefixDays = rule.slice(0, rule.indexOf(match[4])).trim();
    const rangesStr = match[4].trim();
    const formattedRanges = rangesStr
      .split(",")
      .map((r) => r.trim())
      .map((r) => {
        const tm = r.match(/^(\d{1,2}(?::\d{2})?)\s*-\s*(\d{1,2}(?::\d{2})?)$/);
        return tm ? `${fmtTime(tm[1])} - ${fmtTime(tm[2])}` : null;
      })
      .filter(Boolean)
      .join(" / ");

    if (!formattedRanges) continue;

    const daysToAdd = [];
    for (const token of prefixDays.split(",").map((s) => s.trim().toLowerCase())) {
      const span = token.match(/^(mo|tu|we|th|fr|sa|su)-(mo|tu|we|th|fr|sa|su)$/);
      if (span) {
        const i1 = DAY_ORDER.indexOf(span[1]);
        const i2 = DAY_ORDER.indexOf(span[2]);
        if (i1 !== -1 && i2 !== -1) {
          for (let idx = i1; idx <= i2; idx++) daysToAdd.push(DAY_ORDER[idx]);
        }
      } else if (DAY_ORDER.includes(token)) {
        daysToAdd.push(token);
      }
    }

    for (const d of daysToAdd) {
      const prev = byDay.get(d);
      byDay.set(d, prev ? `${prev}, ${formattedRanges}` : formattedRanges);
    }
  }

  return DAY_ORDER
    .filter((d) => byDay.has(d))
    .map((d) => `${DAYS_MAP[d]} : ${byDay.get(d)}`);
}

export async function getText(url, { body, timeoutMs = 60000, retries = 2, validate } = {}) {
  const file = path.join(CACHE_DIR, createHash("sha1").update(url + (body || "")).digest("hex"));
  const cached = () => readFile(file, "utf8");
  try {
    if (Date.now() - (await stat(file)).mtimeMs < 24 * 3600e3) return await cached();
  } catch {}

  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        method: body ? "POST" : "GET",
        body,
        headers: {
          "User-Agent": UA,
          ...(body && { "Content-Type": "application/x-www-form-urlencoded" }),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (/^\s*<(!doctype|html|\?xml)/i.test(text)) throw new Error("réponse HTML/XML inattendue");
      validate?.(text);
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
      return text;
    } catch (err) {
      last = err;
      if (i < retries) await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
  try {
    const old = await cached();
    console.warn(`[${LABEL}] cache ancien utilisé (${last.message}) : ${url}`);
    return old;
  } catch {
    throw last;
  }
}

export const getJson = async (url, opts = {}) =>
  JSON.parse(await getText(url, { ...opts, validate: JSON.parse }));

export function parseCsv(text) {
  const src = text.replace(/^\uFEFF/, "");
  const head = src.slice(0, src.indexOf("\n"));
  const sep = head.split(";").length > head.split(",").length ? ";" : ",";
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const keys = (rows.shift() || []).map((k) => norm(k).replace(/ /g, "_"));
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

// Source 1 : Basilic (data.gouv.fr)
async function fromBasilic(dept) {
  let url = "https://www.data.gouv.fr/api/1/datasets/r/dced78ee-0823-4b61-86e6-57717308d4e4";
  try {
    const meta = await getJson("https://www.data.gouv.fr/api/1/datasets/base-des-lieux-et-equipements-culturels-basilic/");
    url = meta.resources?.find((r) => norm(r.format) === "csv" && /lieux/.test(norm(r.title)))?.url || url;
  } catch {}
  const rows = parseCsv(await getText(url, { timeoutMs: 180000 }));
  if (!rows.length || !("code_insee" in rows[0]) || !("nom" in rows[0])) {
    throw new Error(`colonnes inattendues : ${Object.keys(rows[0] || {}).join(", ")}`);
  }
  return rows
    .filter((r) => r.code_insee.padStart(5, "0").startsWith(dept))
    .map((r) => {
      const nomPrincipal = cleanText(r.nom);
      const nomSecondaire = cleanText(r.nom_complementaire || r.enseigne || r.sous_nom || "");
      const nomComplet =
        nomSecondaire && !norm(nomPrincipal).includes(norm(nomSecondaire))
          ? `${nomPrincipal} — ${nomSecondaire}`
          : nomPrincipal;

      return {
        nom: nomComplet,
        typeBrut: cleanText(
          [r.type_equipement_ou_lieu, r.domaine, r.sous_domaine, r.categorie]
            .filter(Boolean)
            .join(" ")
        ),
        insee: r.code_insee.padStart(5, "0"),
        adresse: cleanText(r.adresse),
        codePostal: cleanText(r.code_postal),
        telephone: formatPhoneFr(r.telephone || r.tel || "") || null,
        email: extractEmail(r.email || r.courriel || "") || null,
        siteWeb: extractSiteWeb(r.site_internet || r.site_web || r.url || "") || null,
        horaires: extractHoraires(r.horaires || r.ouverture || ""),
        latitude: num(r.latitude),
        longitude: num(r.longitude),
        source: "ministere_culture",
        url: "https://www.data.gouv.fr/datasets/base-des-lieux-et-equipements-culturels-basilic",
      };
    });
}

function phone(raw) {
  let v = raw;
  try { v = JSON.parse(raw); } catch {}
  const first = Array.isArray(v) ? v[0] : v;
  return formatPhoneFr(first?.valeur ?? first ?? "") || null;
}

// Source 2 : Annuaire Service-Public
async function fromServicePublic(dept) {
  const out = [];
  const where = encodeURIComponent(`startswith(code_insee_commune, "${dept}")`);
  for (let offset = 0, total = 1; offset < total && offset < 10000; offset += 100) {
    const json = await getJson(
      `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=100&offset=${offset}`
    );
    total = json.total_count ?? 0;
    for (const r of json.results || []) {
      const labelCandidate = `${r.nom || ""} ${r.type_organisme || ""}`;
      if (!classify(labelCandidate)) continue;
      out.push({
        nom: cleanText(r.nom),
        typeBrut: cleanText(r.type_organisme || ""),
        insee: String(r.code_insee_commune || "").match(/\d{5}/)?.[0],
        adresse: formatServicePublicAddress(r.adresse),
        telephone: phone(r.telephone),
        email: extractEmail(r.adresse_courriel) || null,
        siteWeb: extractSiteWeb(r.site_internet) || null,
        horaires: extractHoraires(r.plage_ouverture),
        source: "service_public",
        url: "https://api-lannuaire.service-public.fr/",
      });
    }
  }
  return out;
}

// Source 3 : OpenStreetMap
const OSM_TYPES = {
  library: "Bibliothèque",
  toy_library: "Ludothèque",
  cinema: "Cinéma",
  theatre: "Théâtre",
  arts_centre: "Centre culturel",
  music_school: "École de musique",
  museum: "Musée",
};

async function fromOsm(dept) {
  const query = `[out:json][timeout:90];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${dept}"]->.d;(nwr["amenity"~"^(library|toy_library|cinema|theatre|arts_centre|music_school|studio|community_centre)$"](area.d);nwr["tourism"="museum"](area.d);nwr["building"="cinema"](area.d);nwr["name"~"cin[ée]ma|conservatoire|[ée]cole de musique|m[ée]diath[èe]que|biblioth[èe]que|mus[ée]e",i](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();
  let json, last;
  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ]) {
    try {
      json = await getJson(url, { body, retries: 1, timeoutMs: 100000 });
      break;
    } catch (err) { last = err; }
  }
  if (!json) throw last;

  const out = [];
  for (const el of json.elements || []) {
    const t = el.tags || {};
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const kind = OSM_TYPES[t.tourism === "museum" ? "museum" : t.amenity];
    const rawName = cleanText(t.official_name || t.name || "");
    if (!rawName || ["private", "no"].includes(t.access) || (!kind && !classify(rawName))) continue;
    if (EXCLUDED.test(norm(rawName))) continue;
    let insee;
    try {
      const found = await getJson(`https://geo.api.gouv.fr/communes?lat=${lat}&lon=${lon}&fields=code`);
      insee = found[0]?.code;
    } catch { continue; }
    out.push({
      nom: rawName,
      typeBrut: kind,
      insee,
      adresse: cleanText([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
      codePostal: cleanText(t["addr:postcode"] || ""),
      telephone: formatPhoneFr(t.phone || t["contact:phone"] || "") || null,
      email: extractEmail(t.email || t["contact:email"] || "") || null,
      siteWeb: extractSiteWeb(t.website || t["contact:website"] || "") || null,
      horaires: parseOsmOpeningHours(t.opening_hours),
      latitude: lat,
      longitude: lon,
      osmId: `${el.type}/${el.id}`,
      source: "openstreetmap",
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    });
  }
  return out;
}

// Enrichissement ciblé via Wikidata (téléphone P1329, horaires P3025, site officiel P856)
async function enrichFromWikidata(item) {
  if (item.telephone && Array.isArray(item.horaires) && item.horaires.length > 0) {
    return item;
  }
  const cleanNom = cleanText(item.nom || "");
  const cleanCommune = cleanText(item.commune || "");
  if (!cleanNom || isGenericName(cleanNom)) return item;

  try {
    const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      `${cleanNom} ${cleanCommune}`
    )}&language=fr&limit=3&format=json`;
    const searchJson = await getJson(searchUrl, { retries: 0, timeoutMs: 8000 });
    const candidates = Array.isArray(searchJson?.search) ? searchJson.search : [];
    const targetCanon = canonicalName(cleanNom);

    const best = candidates.find((c) => {
      const cCanon = canonicalName(c.label || "");
      const descNorm = norm(c.description || "");
      const sameCommune = cleanCommune && descNorm.includes(norm(cleanCommune));
      const sameName =
        targetCanon.length >= 4 &&
        cCanon.length >= 4 &&
        (cCanon.includes(targetCanon) || targetCanon.includes(cCanon));
      return sameName && (sameCommune || !cleanCommune);
    });

    if (!best?.id) return item;

    const entityUrl = `https://www.wikidata.org/wiki/Special:EntityData/${encodeURIComponent(best.id)}.json`;
    const entityJson = await getJson(entityUrl, { retries: 0, timeoutMs: 8000 });
    const claims = entityJson?.entities?.[best.id]?.claims || {};

    let telephone = item.telephone || null;
    if (!telephone && Array.isArray(claims.P1329)) {
      for (const claim of claims.P1329) {
        const rawTel = claim?.mainsnak?.datavalue?.value;
        const formatted = formatPhoneFr(rawTel || "");
        if (formatted) {
          telephone = formatted;
          break;
        }
      }
    }

    let siteWeb = item.siteWeb || null;
    if (!siteWeb && Array.isArray(claims.P856)) {
      for (const claim of claims.P856) {
        const rawUrl = claim?.mainsnak?.datavalue?.value;
        const formattedUrl = extractSiteWeb(rawUrl || "");
        if (formattedUrl) {
          siteWeb = formattedUrl;
          break;
        }
      }
    }

    let horaires = Array.isArray(item.horaires) ? item.horaires : [];
    if (horaires.length === 0 && Array.isArray(claims.P3025)) {
      for (const claim of claims.P3025) {
        const rawOh = claim?.mainsnak?.datavalue?.value?.text;
        const parsedOh = parseOsmOpeningHours(rawOh || "");
        if (parsedOh.length > 0) {
          horaires = parsedOh;
          break;
        }
      }
    }

    if (!telephone && !siteWeb && horaires.length === 0) return item;

    return {
      ...item,
      telephone,
      siteWeb,
      horaires,
    };
  } catch {
    return item;
  }
}

// Enrichissement des noms incomplets (ex. "Conservatoire") via l'API Recherche d'Entreprises (SIRENE)
async function enrichOfficialDetails(item) {
  if (!isGenericName(item.nom) && item.siret) return item;
  try {
    const q = encodeURIComponent(`${item.nom} ${item.commune}`);
    const url = `https://recherche-entreprises.api.gouv.fr/search?q=${q}&code_commune=${item.codeInsee}&per_page=5`;
    const json = await getJson(url, { retries: 0, timeoutMs: 10000 });
    const results = Array.isArray(json.results) ? json.results : [];
    const itemStreet = canonicalStreet(item.adresse);

    const match = results.find((r) => {
      const fullName = cleanText(r.nom_complet || r.nom_raison_sociale || "");
      if (!fullName || EXCLUDED.test(norm(fullName))) return false;
      const siegeAddr = r.siege?.adresse || "";
      const sameStreet = itemStreet && itemStreet.length >= 5 && canonicalStreet(siegeAddr).includes(itemStreet);
      const sameFamily = classify(fullName)?.famille === item.famille;
      return sameStreet || sameFamily;
    });

    if (match) {
      const officialName = cleanText(match.nom_complet || match.nom_raison_sociale || "");
      const betterName = pickBestName(item.nom, officialName);
      const siegeAddr = cleanText(match.siege?.adresse || "");
      return {
        ...item,
        nom: betterName,
        siret: item.siret || match.siege?.siret || null,
        adresse:
          siegeAddr && /\b\d{5}\b/.test(siegeAddr) && (!item.adresse || !/\b\d{5}\b/.test(item.adresse))
            ? siegeAddr
            : item.adresse,
      };
    }
  } catch {}
  return item;
}

export async function collectCulture(deptCode, communesBase) {
  const dept = cleanText(deptCode);
  const communes = new Map(communesBase.map((c) => [c.code, c]));
  if (!communesBase.some((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon))) {
    throw new Error(`[${LABEL}] communesBase sans lat/lon : proximité impossible`);
  }

  const raw = [];
  for (const [name, fn] of [["Service-Public", fromServicePublic], ["Basilic", fromBasilic], ["OpenStreetMap", fromOsm]]) {
    try {
      const rows = await fn(dept);
      console.log(`[${LABEL}] ${name} : ${rows.length} lignes`);
      raw.push(...rows);
    } catch (err) {
      console.warn(`[${LABEL}] ${name} indisponible : ${err.message}`);
    }
  }

  const direct = [];
  for (const r of raw) {
    const commune = communes.get(r.insee);
    const kind = classify(`${r.nom} ${r.typeBrut || ""}`);
    if (!commune || !kind || !r.nom || EXCLUDED.test(norm(r.nom))) continue;
    if (/archives/.test(norm(`${r.nom} ${r.typeBrut || ""}`)) && !/archives departementales/.test(norm(r.nom))) continue;

    let { adresse, codePostal, latitude, longitude } = r;
    const expandedInput = expandStreetAbbreviations(adresse);

    try {
      const ban = await geocodeAndVerifyCommune({
        adresse: expandedInput || commune.nom,
        codeInsee: commune.code,
        codePostalFallback: codePostal || commune.codePostal,
      });
      if (ban.adresseNormalisee) adresse = ban.adresseNormalisee;
      if (ban.codePostal) codePostal = ban.codePostal;
      if (!Number.isFinite(latitude) && Number.isFinite(ban.latitude)) latitude = ban.latitude;
      if (!Number.isFinite(longitude) && Number.isFinite(ban.longitude)) longitude = ban.longitude;
    } catch {}

    latitude = Number.isFinite(latitude) ? latitude : commune.lat;
    longitude = Number.isFinite(longitude) ? longitude : commune.lon;

    const fullAdresse = formatFullAddress(
      adresse || expandedInput,
      codePostal || commune.codePostal,
      commune.nom
    );

    const src = { type: r.source, url: r.url, dateCollecte: TODAY };
    const id = `culture-${commune.code}-${slugify(r.nom)}-${direct.length}`;

    const candidate = {
      id, idService: id,
      categorie: LABEL, categorieAffichage: LABEL,
      type: kind.type, famille: kind.famille,
      nom: r.nom,
      commune: commune.nom, codeInsee: commune.code,
      codePostal: codePostal || commune.codePostal || null,
      adresse: fullAdresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true, distanceKm: 0,
      gestionnaire: null,
      telephone: r.telephone || null, email: r.email || null,
      siteWeb: r.siteWeb || null, horaires: r.horaires || [],
      latitude, longitude,
      siret: null, osmId: r.osmId || null,
      statutVerification: r.source === "openstreetmap" ? "a_verifier" : "confirme",
      rattachement: "confirme",
      motifRattachement: "Lieu culturel implanté dans la commune",
      source: { type: r.source, url: r.url },
      sources: [src],
      dateCollecte: TODAY,
      preuves: [`Code INSEE : ${commune.code}`],
    };

    const candCanon = canonicalName(candidate.nom);
    const candStreet = canonicalStreet(candidate.adresse);

    const twinIndex = direct.findIndex((d) => {
      if (d.codeInsee !== commune.code || d.famille !== candidate.famille) return false;
      const dCanon = canonicalName(d.nom);
      const dStreet = canonicalStreet(d.adresse);
      const sameCanon = Boolean(candCanon) && candCanon === dCanon;
      const sameStreet = Boolean(candStreet) && candStreet.length >= 5 && candStreet === dStreet;
      const closeEnough = km(d.latitude, d.longitude, candidate.latitude, candidate.longitude) < 0.35;
      return sameCanon || sameStreet || closeEnough;
    });

    if (twinIndex !== -1) {
      const existing = direct[twinIndex];
      const keepCandidate = completenessScore(candidate) > completenessScore(existing);
      const primary = keepCandidate ? candidate : existing;
      const secondary = keepCandidate ? existing : candidate;

      const mergedSources = [...primary.sources];
      for (const s of secondary.sources) {
        if (!mergedSources.some((m) => m.type === s.type)) mergedSources.push(s);
      }

      const bestNom = pickBestName(primary.nom, secondary.nom);
      const bestAdresse =
        primary.adresse && /\b\d{5}\b/.test(primary.adresse)
          ? primary.adresse
          : secondary.adresse || primary.adresse;

      direct[twinIndex] = {
        ...primary,
        id: existing.id,
        idService: existing.idService,
        nom: bestNom,
        adresse: bestAdresse,
        telephone: primary.telephone || secondary.telephone || null,
        email: primary.email || secondary.email || null,
        siteWeb: primary.siteWeb || secondary.siteWeb || null,
        osmId: primary.osmId || secondary.osmId || null,
        horaires: primary.horaires.length > 0 ? primary.horaires : secondary.horaires,
        statutVerification:
          primary.statutVerification === "confirme" || secondary.statutVerification === "confirme"
            ? "confirme"
            : primary.statutVerification,
        sources: mergedSources,
      };
      continue;
    }

    direct.push(candidate);
  }

  // Enrichissement des fiches au nom générique via SIRENE + téléphone/horaires via Wikidata
  for (let i = 0; i < direct.length; i++) {
    if (isGenericName(direct[i].nom)) {
      direct[i] = await enrichOfficialDetails(direct[i]);
    }
    if (!direct[i].telephone || !direct[i].horaires?.length) {
      direct[i] = await enrichFromWikidata(direct[i]);
    }
  }

  if (direct.length < MIN_DIRECT) {
    throw new Error(`[${LABEL}] collecte dégradée : ${direct.length} lieux directs (< ${MIN_DIRECT})`);
  }

  const byInsee = new Map();
  for (const commune of communesBase) {
    const local = direct
      .filter((d) => d.codeInsee === commune.code)
      .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
    const count = {};
    for (const d of local) count[d.famille] = (count[d.famille] || 0) + 1;

    const nearby = direct
      .filter((d) => d.codeInsee !== commune.code)
      .map((d) => ({
        d,
        dist: km(commune.lat, commune.lon, d.latitude, d.longitude),
        epci: Boolean(commune.epciCode) && commune.epciCode === d.epciCode,
      }))
      .filter((x) => x.dist <= MAX_KM || (x.epci && x.dist <= 45))
      .sort((a, b) => a.dist - b.dist);

    const attached = [];
    for (const { d, dist, epci } of nearby) {
      const quota = QUOTAS[d.famille] ?? 1;
      if ((count[d.famille] || 0) >= quota) continue;
      count[d.famille] = (count[d.famille] || 0) + 1;
      const distanceKm = Math.round(dist * 10) / 10;
      const id = `culture-prox-${commune.code}-${d.id.slice(8)}`;
      const motif = `${epci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`;
      attached.push({
        ...d, id, idService: id,
        commune: commune.nom, codeInsee: commune.code,
        communeStrict: false, distanceKm,
        rattachement: epci ? "epci" : "proximite",
        motifRattachement: motif,
        preuves: [motif],
      });
    }

    attached.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    const list = [...local, ...attached];
    if (list.length) byInsee.set(commune.code, list);
  }

  const parFamille = direct.reduce((a, d) => ({ ...a, [d.famille]: (a[d.famille] || 0) + 1 }), {});
  console.log(`[${LABEL}] ${direct.length} lieux directs, ${byInsee.size} communes couvertes`, parFamille);
  return byInsee;
}
