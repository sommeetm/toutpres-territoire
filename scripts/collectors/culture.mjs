// collectors/culture.mjs : Basilic (data.gouv.fr) + Annuaire Service-Public + OpenStreetMap
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  cleanText, extractEmail, extractHoraires, extractSiteWeb,
  formatPhoneFr, formatServicePublicAddress, slugify,
} from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const LABEL = "Bibliothèque & culture";
const TODAY = new Date().toISOString().slice(0, 10);
const CACHE_DIR = path.resolve("scripts/.cache/culture");
const UA = "ToutPres-territoire/1.0 (+https://territoire.toutpres.org)";
const MIN_DIRECT = 40; // en dessous : collecte jugée dégradée
const MAX_KM = 35;

// Nombre maximal de lieux rattachés par famille (triés du plus proche au plus éloigné)
const QUOTAS = {
  lecture: 3,
  cinema: 3,
  musique: 3,
  spectacle: 1,
  musee: 1,
  culturel: 1,
};

const norm = (s) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function canonicalName(s) {
  return norm(s)
    .replace(/^\d+\s+/, "")
    .replace(/\b(de la somme|du departement de la somme|de somme|somme)\b/g, " ")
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

function completenessScore(item) {
  let score = 0;
  if (Array.isArray(item.horaires) && item.horaires.length > 0) score += 4;
  if (item.telephone) score += 3;
  if (item.siteWeb) score += 3;
  if (item.email) score += 2;
  if (item.adresse && /\b\d{5}\b/.test(item.adresse)) score += 2;
  else if (item.adresse) score += 1;
  if (item.source?.type === "service_public") score += 2;
  if (item.statutVerification === "confirme") score += 1;
  if (!/^\d+\s*-/.test(item.nom || "")) score += 1;
  return score;
}

const EXCLUDED = /\b(dreal|udap|caue|drac|ddt|ddtm|direction (regionale|departementale)|unite departementale|conseil d architecture|librairie|mairie|office de tourisme|salle des fetes|salle polyvalente|salle communale|foyer rural|maison des associations)\b/;

// L'ordre compte : le premier motif reconnu l'emporte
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

function km(aLat, aLon, bLat, bLon) {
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

// Requête avec cache ; une page HTML n'est jamais acceptée ni mise en cache
async function getText(url, { body, timeoutMs = 60000, retries = 2, validate } = {}) {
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

const getJson = async (url, opts = {}) =>
  JSON.parse(await getText(url, { ...opts, validate: JSON.parse }));

function parseCsv(text) {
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

// Source 1 : Basilic, publié sur data.gouv.fr (data.culture.gouv.fr a fermé)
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
    .map((r) => ({
      nom: cleanText(r.nom),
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
    }));
}

function phone(raw) {
  let v = raw;
  try { v = JSON.parse(raw); } catch {}
  const first = Array.isArray(v) ? v[0] : v;
  return formatPhoneFr(first?.valeur ?? first ?? "") || null;
}

// Source 2 : Annuaire Service-Public (filtre sur le NOM seul, pas sur le texte des missions)
async function fromServicePublic(dept) {
  const out = [];
  const where = encodeURIComponent(`startswith(code_insee_commune, "${dept}")`);
  for (let offset = 0, total = 1; offset < total && offset < 10000; offset += 100) {
    const json = await getJson(
      `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=100&offset=${offset}`
    );
    total = json.total_count ?? 0;
    for (const r of json.results || []) {
      if (!classify(r.nom)) continue;
      out.push({
        nom: cleanText(r.nom),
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

// Source 3 : OpenStreetMap (complément ; commune déterminée par geo.api.gouv.fr)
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
  const query = `[out:json][timeout:90];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${dept}"]->.d;(nwr["amenity"~"^(library|toy_library|cinema|theatre|arts_centre|music_school|studio|community_centre)$"](area.d);nwr["tourism"="museum"](area.d);nwr["building"="cinema"](area.d);nwr["name"~"cin[ée]ma|conservatoire|[ée]cole de musique",i](area.d););out center tags;`;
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
    if (!t.name || ["private", "no"].includes(t.access) || (!kind && !classify(t.name))) continue;
    if (EXCLUDED.test(norm(t.name))) continue;
    let insee;
    try {
      const found = await getJson(`https://geo.api.gouv.fr/communes?lat=${lat}&lon=${lon}&fields=code`);
      insee = found[0]?.code;
    } catch { continue; }
    out.push({
      nom: cleanText(t.name),
      typeBrut: kind,
      insee,
      adresse: cleanText([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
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
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      try {
        const ban = await geocodeAndVerifyCommune({
          adresse: adresse || commune.nom,
          codeInsee: commune.code,
          codePostalFallback: commune.codePostal,
        });
        adresse = ban.adresseNormalisee || adresse;
        codePostal = ban.codePostal || codePostal;
        latitude = ban.latitude;
        longitude = ban.longitude;
      } catch {}
      latitude = Number.isFinite(latitude) ? latitude : commune.lat;
      longitude = Number.isFinite(longitude) ? longitude : commune.lon;
    }

    const fullAdresse = adresse || `${codePostal || commune.codePostal || ""} ${commune.nom}`.trim();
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

      direct[twinIndex] = {
        ...primary,
        id: existing.id,
        idService: existing.idService,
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
