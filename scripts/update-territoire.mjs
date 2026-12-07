import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";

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

function extractEmail(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    try {
      return extractEmail(JSON.parse(trimmed));
    } catch {
      const match = trimmed.match(/[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}/i);
      return match ? match[0].toLowerCase() : "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const found = extractEmail(entry);
      if (found) return found;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "courriel", "email", "mail", "adresse"]) {
      if (typeof raw[key] === "string") {
        const found = extractEmail(raw[key]);
        if (found) return found;
      }
    }
  }
  return "";
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = cleanText(val).match(/^(\d{1,2})[:hH](\d{2})(?::\d{2})?$/);
  if (!m) return cleanText(val);
  return `${m[1].padStart(2, "0")}h${m[2]}`;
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
      const c = cleanText(entry);
      if (c) lines.push(c);
      return;
    }
    if (Array.isArray(entry)) {
      for (const sub of entry) pushEntry(sub);
      return;
    }
    if (typeof entry === "object") {
      const jourDebut = cleanText(
        entry.nom_jour_debut ??
          entry.jour_debut ??
          entry.nom_jour ??
          entry.jour ??
          ""
      );
      const jourFinStr = cleanText(entry.nom_jour_fin ?? entry.jour_fin ?? "");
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
      const heures =
        [plage1, plage2].filter(Boolean).join(" / ") ||
        cleanText(entry.heures ?? entry.horaires ?? "");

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

function isMairieOrAnnexRecord(record) {
  const nomNorm = normalizeKeyPart(record?.nom || "");
  let pivotNorm = "";
  try {
    const pivots =
      typeof record?.pivot === "string"
        ? JSON.parse(record.pivot)
        : record?.pivot;
    if (Array.isArray(pivots)) {
      pivotNorm = pivots
        .map((p) => normalizeKeyPart(p?.type_service_local || ""))
        .join(" ");
    } else if (pivots && typeof pivots === "object") {
      pivotNorm = normalizeKeyPart(pivots.type_service_local || "");
    }
  } catch {
    pivotNorm = "";
  }

  if (pivotNorm.includes("mairie")) return true;
  if (nomNorm.startsWith("mairie")) return true;
  if (
    /\bmairie\s+(de\s+secteur|annexe|de\s+quartier|deleguee)\b/.test(nomNorm)
  ) {
    return true;
  }
  return false;
}

function isSecondaryMairie(nom) {
  const n = normalizeKeyPart(nom);
  return (
    n.includes("secteur") ||
    n.includes("annexe") ||
    n.includes("quartier") ||
    n.includes("deleguee")
  );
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
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "ToutPresTerritoire/0.1",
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
        await sleep(1200 * attempt);
      }
    }
  }
  throw lastError;
}

async function fetchDepartementInfo(deptCode) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(
    deptCode
  )}?fields=nom,code`;
  try {
    const res = await fetchWithRetry(url, {
      label: `API Géo (dept ${deptCode})`,
    });
    return await res.json();
  } catch {
    return { code: deptCode, nom: `Département ${deptCode}` };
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

async function fetchMairiesServicePublic(deptCode, communesBase) {
  const byInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;
  let totalMairiesCount = 0;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
    const res = await fetchWithRetry(url, {
      label: `Mairies Service-Public (${deptCode}, offset=${offset})`,
    });
    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      if (!isMairieOrAnnexRecord(r)) continue;
      const insee = cleanText(r.code_insee_commune);
      const commune = communesByCode.get(insee);
      if (!commune) continue;

      let telephone = "";
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = tels[0].valeur;
        }
      } catch {
        telephone = "";
      }

      const email = extractEmail(
        r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail
      );
      const siteWeb = extractSiteWeb(r.site_internet);
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const adresse =
        formatServicePublicAddress(r.adresse) ||
        `${commune.codePostal} ${commune.nom}`;
      const nom = cleanText(r.nom) || `Mairie - ${commune.nom}`;
      const secondary = isSecondaryMairie(nom);
      const dedupeKey = secondary
        ? `mairie-annexe-${insee}-${slugify(nom)}`
        : `mairie-principale-${insee}`;

      const item = {
        idService: dedupeKey,
        categorie: "Mairie & démarches",
        nom,
        adresse,
        implantationCommuneInsee: insee,
        implantationCommuneNom: commune.nom,
        communeStrict: true,
        telephone: formatPhoneFr(telephone),
        email,
        siteWeb,
        ...(horaires.length > 0 ? { horaires } : {}),
        rattachement: "confirme",
        motifRattachement: secondary
          ? "Mairie annexe / de secteur implantée sur la commune (Annuaire Service-Public)"
          : "Mairie officielle implantée sur la commune (Annuaire Service-Public)",
        source: "Annuaire Service-Public",
        preuves: [
          "Source : Annuaire Service-Public",
          `Code INSEE : ${insee}`,
          ...(email ? [`Courriel : ${email}`] : []),
        ],
      };

      const existingList = byInsee.get(insee) || [];
      if (!existingList.some((e) => e.idService === item.idService)) {
        existingList.push(item);
        byInsee.set(insee, existingList);
        totalMairiesCount += 1;
      }
    }

    offset += limit;
  }

  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const aSec = isSecondaryMairie(a.nom) ? 1 : 0;
      const bSec = isSecondaryMairie(b.nom) ? 1 : 0;
      if (aSec !== bSec) return aSec - bSec;
      return a.nom.localeCompare(b.nom, "fr");
    });
  }

  console.log(
    `Mairies & mairies de secteur alimentées : ${totalMairiesCount} fiches sur ${byInsee.size} communes.`
  );
  return byInsee;
}

async function writeJsonAtomic(targetPath, payload) {
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await fs.writeFile(tempPath, serialized, "utf-8");
    const tmpContent = await fs.readFile(tempPath, "utf-8");
    const tmpParsed = JSON.parse(tmpContent);
    if (
      !Array.isArray(tmpParsed.communes) ||
      tmpParsed.communes.length !== payload.communes.length
    ) {
      throw new Error(
        "Échec de vérification d'intégrité sur le fichier temporaire."
      );
    }
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

async function main() {
  const deptCode = cleanText(DEFAULT_DEPT_CODE);
  const outputPath = getOutputPath(deptCode);

  console.log(
    `Mise à jour catégorie Mairie & démarches (département ${deptCode})...`
  );
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode),
  ]);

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

    if (epciCode) {
      const existingGroupements = groupementsByInsee.get(c.code) || [];
      if (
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

      if (!epcisCatalog.has(epciCode)) {
        epcisCatalog.set(epciCode, {
          code: epciCode,
          nom: epciNom,
          nature: "EPCI",
          communesMembresInsee: [c.code],
          competences: [],
          servicesIntercommunaux: [],
        });
      } else {
        const entry = epcisCatalog.get(epciCode);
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
      epciCode,
      epciNom,
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  const mairiesByInsee = await fetchMairiesServicePublic(
    deptCode,
    communesBase
  );

  const communes = communesBase
    .map((c) => {
      const mairies = mairiesByInsee.get(c.code) || [];
      const services =
        mairies.length > 0
          ? mairies
          : [
              {
                idService: `mairie-principale-${c.code}`,
                categorie: "Mairie & démarches",
                nom: `Mairie - ${c.nom}`,
                adresse: `${c.codePostal} ${c.nom}`,
                implantationCommuneInsee: c.code,
                implantationCommuneNom: c.nom,
                communeStrict: true,
                telephone: "",
                email: "",
                siteWeb: "",
                rattachement: "confirme",
                motifRattachement:
                  "Commune officielle référencée dans l'API Géo",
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

  const epcis = {};
  for (const [code, entry] of epcisCatalog.entries()) {
    epcis[code] = {
      ...entry,
      communesMembresInsee: entry.communesMembresInsee.sort(),
    };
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

  await writeJsonAtomic(outputPath, payload);
  console.log(
    `Fichier généré (${outputPath}) : ${communes.length} communes enregistrées.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
