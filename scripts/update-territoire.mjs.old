import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";
const MAX_SERVICES_PER_COMMUNE = Number(
  process.env.MAX_SERVICES_PER_COMMUNE || 80
);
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
    p.includes("pharmacie")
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
    p.includes("culture")
  ) {
    return "Bibliothèque & culture";
  }
  return "Service public";
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = cleanText(val).match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return cleanText(val);
  const hh = m[1].padStart(2, "0");
  const mm = m[2];
  return mm === "00" ? `${hh}h00` : `${hh}h${mm}`;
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

/**
 * 1. Référentiel Géo de l'État
 */
async function fetchDepartementInfo(deptCode) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(
    deptCode
  )}?fields=nom,code`;
  try {
    const res = await fetchWithRetry(url, {
      label: `API Géo (dept ${deptCode})`,
    });
    return res.json();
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
    throw new Error(`API Géo : aucune commune reçue pour le département ${deptCode}`);
  }
  return data;
}

/**
 * 2. Référentiel Collectivités (BANATIC / DGCL)
 */
async function fetchGroupementsEtCompetences(deptCode) {
  const groupementsByInsee = new Map();
  const groupementsCatalog = new Map();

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

      if (id || nom) {
        groupementsCatalog.set(id || normalizeKeyPart(nom), {
          id,
          nom,
          nature,
          competences: competences.filter(Boolean),
        });
      }

      for (const m of membres) {
        const insee =
          typeof m === "string"
            ? cleanText(m)
            : cleanText(m.code_insee ?? m.insee ?? m.code ?? "");
        if (!insee) continue;
        if (!groupementsByInsee.has(insee)) groupementsByInsee.set(insee, []);
        groupementsByInsee.get(insee).push({
          id,
          nom,
          nature,
          competences: competences.filter(Boolean),
        });
      }
    }
  } catch (err) {
    console.warn(`Référentiel Collectivités (${deptCode}) : ${err.message}`);
  }

  return { groupementsByInsee, groupementsCatalog };
}

/**
 * 3. API Annuaire Service-Public + compétence géographique des services locaux
 */
function extractInseeCompetenceFromServicePublic(record, validDeptCodes) {
  const inseeSet = new Set();

  if (record.code_insee_commune) {
    inseeSet.add(cleanText(record.code_insee_commune));
  }

  const rawZone =
    record.zone_competence ??
    record.communes_competence ??
    record.perimetre_geographique ??
    record.competence_geographique;

  if (rawZone) {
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
            item.code_insee ?? item.code_insee_commune ?? item.insee ?? item.code ?? ""
          );
          if (/^\d{5}$/.test(code)) inseeSet.add(code);
        }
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
      a.voie ?? a.nom_voie ?? [a.type_voie, a.libelle_voie].filter(Boolean).join(" ")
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

async function fetchServicesPublicsAvecCompetenceGeo(deptCode, communesBase) {
  const byInsee = new Map();
  const validDeptCodes = new Set(communesBase.map((c) => c.code));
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
    let json;
    try {
      const res = await fetchWithRetry(url, {
        label: `Annuaire service-public (${deptCode}, offset=${offset})`,
      });
      json = await res.json();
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
      const adresseTexte = formatServicePublicAddress(r.adresse);
      const communeImplantationInsee = cleanText(r.code_insee_commune);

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

      const targetInsees = extractInseeCompetenceFromServicePublic(
        r,
        validDeptCodes
      );
      const categorie = normalizeServiceCategory(pivotType, r.nom);
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const nomService = cleanText(r.nom) || "Service public";

      for (const targetInsee of targetInsees) {
        const isLocal = targetInsee === communeImplantationInsee;
        const item = {
          categorie,
          nom: nomService,
          adresse: adresseTexte,
          telephone: formatPhoneFr(telephone),
          siteWeb: extractSiteWeb(r.site_internet),
          ...(horaires.length > 0 ? { horaires } : {}),
          rattachement: "confirme",
          motifRattachement: isLocal
            ? "Établissement implanté sur la commune (Annuaire Service-Public)"
            : "Compétence géographique territoriale confirmée (Annuaire Service-Public)",
          source: "Annuaire Service-Public",
        };

        if (!byInsee.has(targetInsee)) byInsee.set(targetInsee, []);
        byInsee.get(targetInsee).push(item);
      }
    }

    offset += limit;
  }

  return byInsee;
}

/**
 * 4. Découverte dynamique des jeux ADEME / SINOE et extraction des déchèteries
 */
async function discoverAdemeDecheterieDatasets() {
  const candidates = new Set([
    "sinoe-(r)-annuaire-des-decheteries-dma",
    "sinoe-annuaire-des-decheteries",
  ]);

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
        candidates.add(id);
      }
    }
  } catch {
    // ignore catalog discovery error
  }

  return Array.from(candidates);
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

    if (!out.dept && (k.includes("dept") || k.includes("departement")))
      out.dept = s;
    if (!out.cp && (k.includes("postal") || k === "cp")) out.cp = s;
    if (!out.insee && k.includes("insee")) out.insee = s;
    if (!out.commune && (k.includes("commune") || k.includes("ville")))
      out.commune = s;
    if (
      !out.nom &&
      (k.includes("service") ||
        k.includes("inst") ||
        k.includes("nom") ||
        k.includes("libelle"))
    ) {
      out.nom = s;
    }
    if (!out.adresse && k.includes("adress")) out.adresse = s;
    if (!out.maitreOuvrage && (k.includes("moa") || k.includes("maitre")))
      out.maitreOuvrage = s;
    if (!out.gestionnaire && (k.includes("gest") || k.includes("exploit")))
      out.gestionnaire = s;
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

async function fetchSinoeDecheteries(
  deptCode,
  communesBase,
  groupementsByInsee
) {
  const byInsee = new Map();
  const datasets = await discoverAdemeDecheterieDatasets();

  let allLines = [];
  for (const datasetId of datasets) {
    try {
      const pageSize = 500;
      const collected = [];
      for (let page = 1; page <= 40; page++) {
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
        console.log(
          `ADEME SINOE : jeu '${datasetId}' chargé (${allLines.length} lignes).`
        );
        break;
      }
    } catch (err) {
      console.warn(`Dataset ADEME ${datasetId} inaccessible : ${err.message}`);
    }
  }

  if (allLines.length === 0) {
    console.warn(`ADEME SINOE (${deptCode}) : aucune donnée récupérable.`);
    return byInsee;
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
    const normMoa = normalizeKeyPart(f.maitreOuvrage);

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

    const explicitDesserteInsee = new Set();
    if (f.communesDesservies) {
      const normDesserte = normalizeKeyPart(f.communesDesservies);
      for (const c of communesBase) {
        if (
          normDesserte.includes(c.code) ||
          (c.nom.length >= 4 &&
            normDesserte.includes(normalizeKeyPart(c.nom)))
        ) {
          explicitDesserteInsee.add(c.code);
        }
      }
    }

    for (const c of communesBase) {
      const isImplantation = communeImpl && communeImpl.code === c.code;
      const isExplicitlyServed = explicitDesserteInsee.has(c.code);

      const communeGroupements = groupementsByInsee.get(c.code) || [];
      const matchingGroupement =
        normMoa &&
        communeGroupements.find(
          (g) =>
            normalizeKeyPart(g.nom) === normMoa ||
            normalizeKeyPart(g.nom).includes(normMoa) ||
            normMoa.includes(normalizeKeyPart(g.nom))
        );

      if (!isImplantation && !isExplicitlyServed && !matchingGroupement) {
        continue;
      }

      const statut =
        isImplantation || isExplicitlyServed ? "confirme" : "non_confirme";
      const motif = isImplantation
        ? "Établissement implanté sur la commune (ADEME SINOE)"
        : isExplicitlyServed
        ? "Périmètre de desserte confirmé (ADEME SINOE)"
        : `Organisme maître d'ouvrage correspondant au groupement (${
            matchingGroupement?.nom || f.maitreOuvrage
          }), périmètre exact de desserte par commune non détaillé dans SINOE`;

      const item = {
        categorie: "Déchèterie",
        nom: nomInstallation,
        adresse: adresseComplete,
        telephone: formatPhoneFr(f.telephone),
        siteWeb: extractSiteWeb(f.siteWeb),
        collectiviteCompetente:
          matchingGroupement?.nom || f.maitreOuvrage || c.epciNom || "",
        gestionnaire: f.gestionnaire || f.maitreOuvrage || "",
        rattachement: statut,
        motifRattachement: motif,
        source: "ADEME SINOE",
      };

      if (!byInsee.has(c.code)) byInsee.set(c.code, []);
      byInsee.get(c.code).push(item);
    }
  }

  return byInsee;
}

/**
 * 5. Complément INSEE Base permanente des équipements (BPE) via data.gouv.fr
 */
async function fetchInseeBpeEquipements(deptCode, communesBase) {
  const byInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));

  try {
    const searchRes = await fetchWithRetry(
      "https://www.data.gouv.fr/api/1/datasets/?q=base+permanente+des+equipements+bpe&page_size=5",
      {
        retries: 2,
        timeoutMs: 12000,
        label: "data.gouv.fr (recherche BPE)",
      }
    );
    const searchJson = await searchRes.json();
    const dataset = (searchJson.data || []).find((d) =>
      normalizeKeyPart(d.title || "").includes("equipements")
    );

    const tabularResource = dataset?.resources?.find(
      (r) =>
        r.format &&
        ["csv", "parquet", "json"].includes(normalizeKeyPart(r.format))
    );

    if (!tabularResource?.id) {
      return byInsee;
    }

    const pageSize = 500;
    for (let page = 1; page <= 25; page++) {
      const url = `https://tabular-api.data.gouv.fr/api/resources/${encodeURIComponent(
        tabularResource.id
      )}/data/?DEP__exact=${encodeURIComponent(
        deptCode
      )}&page_size=${pageSize}&page=${page}`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 15000,
        label: `INSEE BPE (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const rows = json.data || [];
      if (rows.length === 0) break;

      for (const row of rows) {
        const insee = cleanText(row.DEPCOM || row.CODGEO || row.COM || "");
        const commune = communesByCode.get(insee);
        if (!commune) continue;

        const typeEq = cleanText(
          row.TYPEQU || row.LIB_TYPEQU || row.LIBELLE || ""
        );
        const nomEq =
          cleanText(row.NOM || row.LIBELLE || typeEq || "") ||
          "Équipement public";
        const cat = normalizeServiceCategory(typeEq, nomEq);

        if (cat === "Service public") continue;

        const item = {
          categorie: cat,
          nom: nomEq,
          adresse: `${commune.codePostal} ${commune.nom}`,
          telephone: "",
          siteWeb: "",
          rattachement: "confirme",
          motifRattachement: "Équipement référencé sur la commune (INSEE BPE)",
          source: "INSEE BPE",
        };

        if (!byInsee.has(insee)) byInsee.set(insee, []);
        byInsee.get(insee).push(item);
      }

      if (rows.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`INSEE BPE (${deptCode}) : ${err.message}`);
  }

  return byInsee;
}

function cleanServicesList(services, maxItems = MAX_SERVICES_PER_COMMUNE) {
  const seen = new Set();
  const out = [];

  for (const s of services || []) {
    if (!s || typeof s !== "object") continue;
    const categorie = cleanText(s.categorie) || "Service public";
    const nom = cleanText(s.nom) || "Service public";
    const adresse = cleanText(s.adresse);
    const key = `${normalizeKeyPart(categorie)}|${normalizeKeyPart(
      nom
    )}|${normalizeKeyPart(adresse)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...s,
      categorie,
      nom,
      adresse,
    });
  }

  return out.slice(0, maxItems);
}

async function writeJsonAtomic(targetPath, payload) {
  const serialized = JSON.stringify(payload, null, 2) + "\n";

  // 1. Vérification en mémoire avant écriture
  const memCheck = JSON.parse(serialized);
  if (!Array.isArray(memCheck.communes) || memCheck.communes.length === 0) {
    throw new Error("Payload JSON invalide : tableau 'communes' vide.");
  }

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await fs.writeFile(tempPath, serialized, "utf-8");

    // 2. Relecture complète du fichier temporaire pour vérifier qu'il n'est pas coupé
    const tmpContent = await fs.readFile(tempPath, "utf-8");
    const tmpParsed = JSON.parse(tmpContent);
    if (
      !Array.isArray(tmpParsed.communes) ||
      tmpParsed.communes.length !== memCheck.communes.length
    ) {
      throw new Error("Échec de vérification d'intégrité sur le fichier temporaire.");
    }

    // 3. Remplacement atomique
    await fs.rename(tempPath, targetPath);

    // 4. Relecture finale sur le fichier cible
    const finalContent = await fs.readFile(targetPath, "utf-8");
    const finalParsed = JSON.parse(finalContent);
    const lastCommune = finalParsed.communes[finalParsed.communes.length - 1];
    console.log(
      `Validation OK : ${finalParsed.communes.length} communes, dernière commune = "${lastCommune.nom}" (${lastCommune.codePostal}).`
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
  const [deptInfo, rawCommunes, { groupementsByInsee }] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode),
    fetchGroupementsEtCompetences(deptCode),
  ]);

  const communesBase = rawCommunes.map((c) => {
    const lon = c.centre?.coordinates?.[0] ?? 2.3;
    const lat = c.centre?.coordinates?.[1] ?? 46.6;
    const codesPostaux =
      Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0
        ? c.codesPostaux
        : [`${deptCode}000`];

    const existingGroupements = groupementsByInsee.get(c.code) || [];
    if (
      c.epci?.code &&
      !existingGroupements.some(
        (g) =>
          g.id === c.epci.code ||
          normalizeKeyPart(g.nom) === normalizeKeyPart(c.epci.nom)
      )
    ) {
      existingGroupements.unshift({
        id: c.epci.code,
        nom: cleanText(c.epci.nom || ""),
        nature: "EPCI",
        competences: [],
      });
      groupementsByInsee.set(c.code, existingGroupements);
    }

    return {
      code: c.code,
      nom: cleanText(c.nom),
      codePostal: codesPostaux[0],
      codesPostaux,
      epciCode: cleanText(c.epci?.code || ""),
      epciNom: cleanText(c.epci?.nom || ""),
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  const [servicesPublicsByInsee, decheteriesByInsee, bpeByInsee] =
    await Promise.all([
      fetchServicesPublicsAvecCompetenceGeo(deptCode, communesBase),
      fetchSinoeDecheteries(deptCode, communesBase, groupementsByInsee),
      fetchInseeBpeEquipements(deptCode, communesBase),
    ]);

  const communes = communesBase
    .map((c) => {
      const merged = [
        ...(decheteriesByInsee.get(c.code) || []),
        ...(servicesPublicsByInsee.get(c.code) || []),
        ...(bpeByInsee.get(c.code) || []),
      ];

      const cleaned = cleanServicesList(merged, MAX_SERVICES_PER_COMMUNE);
      const services =
        cleaned.length > 0
          ? cleaned
          : [
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${c.codePostal} ${c.nom}`,
                telephone: "",
                siteWeb: "",
                rattachement: "confirme",
                motifRattachement: "Commune officielle (API Géo)",
                source: "API Géo",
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
