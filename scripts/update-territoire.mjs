import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";
const PROXIMITY_FALLBACK_KM = Number(process.env.PROXIMITY_FALLBACK_KM || 10);
const MAX_SERVICES_PER_COMMUNE = Number(process.env.MAX_SERVICES_PER_COMMUNE || 40);

// Surcharges génériques optionnelles :
// Clé = code INSEE de la commune cible
// addNames : sous-chaînes de noms de services/équipements à rattacher
// removeNames : sous-chaînes de noms à exclure
const OVERRIDES_SERVICES = {
  // Exemple :
  // "80134": { addNames: [], removeNames: [] },
};

function getOutputPath(deptCode) {
  return path.join(process.cwd(), "public", "data", `territoire-${deptCode}.json`);
}

function slugify(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeKeyPart(val) {
  return String(val || "")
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
  return String(raw).replace(/\s+/g, " ").trim();
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getSecteurFromCoords(lat, lon, deptCode) {
  if (deptCode === "80") {
    if (lon < 1.75 && lat > 50.08) return "Baie de Somme & Marquenterre";
    if (lon < 1.78 && lat <= 50.08) return "Vimeu & Côte Picarde";
    if (lon < 2.08 && lat >= 49.98) return "Ponthieu – Abbevillois";
    if (lat >= 50.08 && lon >= 2.08 && lon < 2.55) return "Doullennais & Val de Nièvre";
    if (lat >= 49.93 && lon >= 2.52 && lon < 2.82) return "Pays du Coquelicot (Albert)";
    if (lon >= 2.82 && lat >= 49.82) return "Haute Somme (Péronne – Ham)";
    if (lon >= 2.42 && lat < 49.82) return "Santerre (Roye – Montdidier)";
    return "Amiénois & Vallée de la Somme";
  }
  return `Territoire ${deptCode}`;
}

function normalizeServiceCategory(pivot, nom = "") {
  const p = `${pivot || ""} ${nom || ""}`.toLowerCase();
  if (p.includes("decheter") || p.includes("déchèter") || p.includes("recycl")) {
    return "Déchèterie";
  }
  if (p.includes("mairie")) return "Mairie & démarches";
  if (p.includes("france_services") || p.includes("france services") || p.includes("msap")) {
    return "France Services";
  }
  if (p.includes("gendarmerie") || p.includes("commissariat") || p.includes("police")) {
    return "Gendarmerie & police";
  }
  if (p.includes("poste") || p.includes("courrier")) return "La Poste";
  if (
    p.includes("hopital") ||
    p.includes("hôpital") ||
    p.includes("clinique") ||
    p.includes("sante") ||
    p.includes("santé") ||
    p.includes("urgence") ||
    p.includes("medical") ||
    p.includes("médical") ||
    p.includes("pharmacie")
  ) {
    return "Santé & urgences";
  }
  if (p.includes("office_tourisme") || p.includes("syndicat_initiative") || p.includes("tourisme")) {
    return "Tourisme & accueil";
  }
  if (p.includes("bibliotheque") || p.includes("mediatheque") || p.includes("culture")) {
    return "Bibliothèque & culture";
  }
  return "Service public";
}

function formatHeureCourte(val) {
  if (!val) return "";
  const m = String(val).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(val).trim();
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
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
    }
  }

  const lines = [];

  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const clean = entry.replace(/\s+/g, " ").trim();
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
        ? jourDebutRaw.join(", ")
        : String(jourDebutRaw || "").trim();

      const jourFinStr = Array.isArray(jourFinRaw)
        ? jourFinRaw.join(", ")
        : String(jourFinRaw || "").trim();

      const jourFin = jourFinStr && jourFinStr !== jourDebut ? `au ${jourFinStr}` : "";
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
        (typeof entry.heures === "string" ? entry.heures.trim() : "") ||
        (typeof entry.horaires === "string" ? entry.horaires.trim() : "");

      const txt = [jour, heures].filter(Boolean).join(" : ").replace(/\s+/g, " ").trim();
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      pushEntry(item);
    }
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 12);
}

function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    try {
      const parsed = JSON.parse(trimmed);
      return extractSiteWeb(parsed);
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
  if (typeof raw === "object" && typeof raw.valeur === "string") {
    const val = raw.valeur.trim();
    return val.startsWith("http://") || val.startsWith("https://") ? val : "";
  }
  return "";
}

function cleanServicesList(services, maxItems = MAX_SERVICES_PER_COMMUNE) {
  const seenExact = new Set();
  const seenEquipmentName = new Set();
  const out = [];

  for (const s of services || []) {
    if (!s || typeof s !== "object") continue;
    const categorie = String(s.categorie || "Service public").replace(/\s+/g, " ").trim();
    const nom = String(s.nom || "Service public").replace(/\s+/g, " ").trim();
    const adresse = String(s.adresse || "").replace(/\s+/g, " ").trim();
    const telephone = formatPhoneFr(s.telephone);
    const siteWeb = String(s.siteWeb || "").trim();
    const horaires = Array.isArray(s.horaires)
      ? s.horaires.map((h) => String(h || "").replace(/\s+/g, " ").trim()).filter(Boolean)
      : [];

    const normCat = normalizeKeyPart(categorie);
    const normNom = normalizeKeyPart(nom);
    const normAddr = normalizeKeyPart(adresse);

    const exactKey = `${normCat}|${normNom}|${normAddr}`;
    if (seenExact.has(exactKey)) continue;

    if (normCat === "decheterie") {
      const equipKey = `${normCat}|${normNom}`;
      if (seenEquipmentName.has(equipKey)) continue;
      seenEquipmentName.add(equipKey);
    }

    seenExact.add(exactKey);

    const item = { categorie, nom, adresse, telephone, siteWeb };
    if (horaires.length > 0) {
      item.horaires = horaires;
    }
    out.push(item);
  }

  return out.slice(0, maxItems);
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, { retries = 4, timeoutMs = 25000, label = "API" } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        throw new Error(`${label} HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      lastError = err;
      console.warn(`${label} : tentative ${attempt}/${retries} échouée (${err.message})`);
      if (attempt < retries) {
        await sleep(1500 * attempt);
      }
    }
  }
  throw lastError;
}

async function readExistingServicesByInsee(outputPath) {
  const existing = new Map();
  try {
    const raw = await fs.readFile(outputPath, "utf-8");
    const json = JSON.parse(raw);
    for (const c of json.communes || []) {
      if (!c?.insee || !Array.isArray(c.services)) continue;
      existing.set(c.insee, c.services);
    }
  } catch {
    // Pas de fichier existant
  }
  return existing;
}

async function readExistingCommunesFallback(outputPath) {
  try {
    const raw = await fs.readFile(outputPath, "utf-8");
    const json = JSON.parse(raw);
    if (!Array.isArray(json.communes) || json.communes.length === 0) return null;
    return json.communes.map((c) => ({
      code: c.insee,
      nom: c.nom,
      codesPostaux: c.codePostal ? [c.codePostal] : [`${json.departement?.code || "00"}000`],
      population: c.population || 0,
      centre: { coordinates: [c.lon ?? 2.3, c.lat ?? 46.6] },
      epci: c.epciCode ? { code: c.epciCode, nom: c.epciNom || "" } : null,
    }));
  } catch {
    return null;
  }
}

async function fetchDepartementInfo(deptCode) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(deptCode)}?fields=nom,code`;
  try {
    const res = await fetchWithRetry(url, {
      retries: 3,
      timeoutMs: 20000,
      label: `geo.api.gouv.fr (dept ${deptCode})`,
    });
    return res.json();
  } catch {
    return { code: deptCode, nom: `Département ${deptCode}` };
  }
}

async function fetchCommunesByDepartement(deptCode, outputPath) {
  const url = `https://geo.api.gouv.fr/departements/${encodeURIComponent(
    deptCode
  )}/communes?fields=nom,code,codesPostaux,population,centre,epci&format=json`;
  try {
    const res = await fetchWithRetry(url, {
      retries: 4,
      timeoutMs: 25000,
      label: `geo.api.gouv.fr (communes ${deptCode})`,
    });
    return res.json();
  } catch (err) {
    const fallback = await readExistingCommunesFallback(outputPath);
    if (fallback) {
      console.warn(
        `geo.api.gouv.fr indisponible (${err.message}) : repli sur ${fallback.length} communes existantes.`
      );
      return fallback;
    }
    throw err;
  }
}

async function fetchServicesPublicsByDepartement(deptCode, communesBase = []) {
  const servicesByInsee = new Map();
  let servicesWithHoraires = 0;
  const limit = 100;
  let offset = 0;
  let total = Infinity;

  while (offset < total && offset < 5000) {
    const where = encodeURIComponent(`startswith(code_insee_commune, "${deptCode}")`);
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
    let json;
    try {
      const res = await fetchWithRetry(url, {
        retries: 3,
        timeoutMs: 25000,
        label: `Annuaire service-public (${deptCode}, offset=${offset})`,
      });
      json = await res.json();
    } catch (err) {
      console.warn(`Annuaire service-public arrêté à offset=${offset} : ${err.message}`);
      break;
    }

    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const insee = r.code_insee_commune;

      let adresseTexte = "";
      try {
        const adresses = typeof r.adresse === "string" ? JSON.parse(r.adresse) : r.adresse;
        const a = Array.isArray(adresses) ? adresses[0] : null;
        if (a) {
          adresseTexte = [a.numero_voie, a.complement1, a.code_postal, a.nom_commune]
            .filter(Boolean)
            .join(" ");
        }
      } catch {
        adresseTexte = "";
      }

      let targetInsee = insee;
      if (!targetInsee && adresseTexte) {
        const cpRegex = new RegExp(`\\b(${deptCode}\\d{3})\\b`);
        const cpMatch = adresseTexte.match(cpRegex);
        if (cpMatch) {
          const foundByCp = communesBase.find((c) =>
            (c.codesPostaux || [c.codePostal]).includes(cpMatch[1])
          );
          if (foundByCp) targetInsee = foundByCp.code;
        }
      }
      if (!targetInsee) continue;

      let telephone = "";
      try {
        const tels = typeof r.telephone === "string" ? JSON.parse(r.telephone) : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = tels[0].valeur;
        }
      } catch {
        telephone = "";
      }

      let pivotType = "";
      try {
        const pivots = typeof r.pivot === "string" ? JSON.parse(r.pivot) : r.pivot;
        if (Array.isArray(pivots) && pivots[0]?.type_service_local) {
          pivotType = pivots[0].type_service_local;
        } else if (pivots && typeof pivots === "object" && pivots.type_service_local) {
          pivotType = pivots.type_service_local;
        }
      } catch {
        pivotType = "";
      }

      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      if (horaires.length > 0) servicesWithHoraires++;

      const item = {
        categorie: normalizeServiceCategory(pivotType, r.nom),
        nom: r.nom || "Service public",
        adresse: adresseTexte,
        telephone,
        siteWeb: extractSiteWeb(r.site_internet),
        horaires,
      };

      if (!servicesByInsee.has(targetInsee)) servicesByInsee.set(targetInsee, []);
      servicesByInsee.get(targetInsee).push(item);
    }

    offset += limit;
  }

  console.log(
    `Annuaire service-public (${deptCode}) : ${servicesByInsee.size} communes (dont ${servicesWithHoraires} services avec horaires).`
  );
  return servicesByInsee;
}

function findTargetCommune(row, communesBase, deptCode) {
  const communeNomRaw = String(
    row.L_COMMUNE ?? row.nom_commune ?? row.commune ?? ""
  ).trim();
  const cp = String(row.C_POSTAL ?? row.code_postal ?? "").trim();
  const nomInstallation = String(
    row.N_SERVICE ?? row.NOM_INST ?? row.nom_installation ?? row.nom ?? ""
  ).trim();

  const normCommune = normalizeKeyPart(communeNomRaw);
  const normInst = normalizeKeyPart(nomInstallation);

  if (normCommune) {
    const exact = communesBase.find((c) => normalizeKeyPart(c.nom) === normCommune);
    if (exact) return exact;

    const sameCpPartial = communesBase.find(
      (c) =>
        cp &&
        (c.codesPostaux || [c.codePostal]).includes(cp) &&
        (normalizeKeyPart(c.nom).includes(normCommune) ||
          normCommune.includes(normalizeKeyPart(c.nom)))
    );
    if (sameCpPartial) return sameCpPartial;
  }

  if (cp && cp.startsWith(deptCode)) {
    const byCp = communesBase.find((c) => (c.codesPostaux || [c.codePostal]).includes(cp));
    if (byCp) return byCp;
  }

  if (normInst) {
    const byNomInInst = communesBase.find((c) => {
      const n = normalizeKeyPart(c.nom);
      return n.length >= 4 && normInst.includes(n);
    });
    if (byNomInInst) return byNomInInst;
  }

  return null;
}

/**
 * Rattache les équipements partagés (ex. déchèteries) aux communes :
 * 1) Communes partageant le même epciCode que la commune d'implantation
 * 2) Proximité (<= PROXIMITY_FALLBACK_KM) uniquement pour les communes sans équipement dans leur EPCI
 * 3) Surcharges manuelles éventuelles (OVERRIDES_SERVICES)
 */
function attachSharedEquipmentsToCommunes(sharedEntries, communesBase) {
  const byInsee = new Map();
  const addForCommune = (insee, item) => {
    if (!byInsee.has(insee)) byInsee.set(insee, []);
    byInsee.get(insee).push(item);
  };

  // 1. Rattachement intercommunal par EPCI
  const entriesByEpci = new Map();
  for (const entry of sharedEntries) {
    const epci = entry.communeImplantation.epciCode;
    if (!epci) continue;
    if (!entriesByEpci.has(epci)) entriesByEpci.set(epci, []);
    entriesByEpci.get(epci).push(entry);
  }

  for (const c of communesBase) {
    if (c.epciCode && entriesByEpci.has(c.epciCode)) {
      for (const entry of entriesByEpci.get(c.epciCode)) {
        addForCommune(c.code, entry.item);
      }
    }
  }

  // 2. Secours par proximité uniquement si la commune n'a aucun équipement dans son EPCI
  for (const c of communesBase) {
    const current = byInsee.get(c.code) || [];
    if (current.length > 0) continue;

    for (const entry of sharedEntries) {
      const dist = distanceKm(
        c.lat,
        c.lon,
        entry.communeImplantation.lat,
        entry.communeImplantation.lon
      );
      if (dist <= PROXIMITY_FALLBACK_KM) {
        addForCommune(c.code, entry.item);
      }
    }
  }

  // 3. Surcharges manuelles génériques
  for (const [insee, rule] of Object.entries(OVERRIDES_SERVICES)) {
    const removeSubs = (rule.removeNames || []).map((s) => normalizeKeyPart(s));
    const addSubs = (rule.addNames || []).map((s) => normalizeKeyPart(s));

    let list = byInsee.get(insee) || [];
    if (removeSubs.length > 0) {
      list = list.filter(
        (item) => !removeSubs.some((sub) => normalizeKeyPart(item.nom).includes(sub))
      );
    }
    if (addSubs.length > 0) {
      for (const entry of sharedEntries) {
        const normNom = normalizeKeyPart(entry.item.nom);
        if (addSubs.some((sub) => normNom.includes(sub))) {
          list.push(entry.item);
        }
      }
    }
    byInsee.set(insee, list);
  }

  return byInsee;
}

async function fetchSharedDecheteries(deptCode, communesBase = [], servicesByInsee = new Map()) {
  const sharedEntries = [];
  const unmatchedRows = [];

  try {
    const collectedRows = [];
    const pageSize = 200;
    for (let page = 1; page <= 5; page++) {
      const url = `https://data.ademe.fr/data-fair/api/v1/datasets/sinoe-(r)-annuaire-des-decheteries-dma/lines?size=${pageSize}&page=${page}&q=${encodeURIComponent(
        deptCode
      )}`;
      const res = await fetchWithRetry(url, {
        retries: 3,
        timeoutMs: 25000,
        label: `ADEME SINOE DMA (${deptCode}, page=${page})`,
      });
      const json = await res.json();
      const results = json.results || [];
      if (results.length === 0) break;
      collectedRows.push(...results);
      if (collectedRows.length >= (json.total ?? results.length)) break;
    }

    const cpPrefixRegex = new RegExp(`^${deptCode}\\d{3}$`);
    const lines = collectedRows.filter((row) => {
      const dept = String(row.C_DEPT ?? row.code_departement ?? row.dept ?? "").trim();
      const cp = String(row.C_POSTAL ?? row.code_postal ?? "").trim();
      const comm = normalizeKeyPart(row.L_COMMUNE ?? row.nom_commune ?? row.commune ?? "");
      const hasCommuneInDept = communesBase.some((c) => normalizeKeyPart(c.nom) === comm);
      return dept === deptCode || cpPrefixRegex.test(cp) || hasCommuneInDept;
    });

    for (const row of lines) {
      const nomInstallation = String(
        row.N_SERVICE ?? row.NOM_INST ?? row.nom_installation ?? row.nom ?? ""
      ).trim();
      const communeNomRaw = String(
        row.L_COMMUNE ?? row.nom_commune ?? row.commune ?? ""
      ).trim();
      const cp = String(row.C_POSTAL ?? row.code_postal ?? "").trim();
      const adresseVoie = String(row.L_ADRESSE ?? row.adresse ?? "").trim();
      const maitreOuvrage = String(row.N_MOA ?? row.maitre_ouvrage ?? "").trim();

      const targetCommune = findTargetCommune(row, communesBase, deptCode);
      if (!targetCommune) {
        unmatchedRows.push({
          nom: nomInstallation,
          commune: communeNomRaw,
          cp,
          moa: maitreOuvrage,
        });
        continue;
      }

      const labelNom = nomInstallation
        ? maitreOuvrage && !nomInstallation.toLowerCase().includes(maitreOuvrage.toLowerCase())
          ? `${nomInstallation} (${maitreOuvrage})`
          : nomInstallation
        : `Déchèterie de ${targetCommune.nom}${maitreOuvrage ? ` (${maitreOuvrage})` : ""}`;

      const adresseComplete = [adresseVoie, cp || targetCommune.codePostal, targetCommune.nom]
        .filter(Boolean)
        .join(" ");

      const item = {
        categorie: "Déchèterie",
        nom: labelNom,
        adresse: adresseComplete,
        telephone: formatPhoneFr(row.TEL ?? row.TELEPHONE ?? row.telephone ?? ""),
        siteWeb: extractSiteWeb(row.SITE_WEB ?? row.URL ?? row.site_internet ?? ""),
      };

      sharedEntries.push({
        communeImplantation: targetCommune,
        item,
      });
    }

    // Complément depuis les services publics déjà récupérés classés en "Déchèterie"
    for (const [insee, svcList] of servicesByInsee.entries()) {
      const comm = communesBase.find((c) => c.code === insee);
      if (!comm) continue;
      for (const s of svcList) {
        if (normalizeKeyPart(s.categorie) === "decheterie") {
          sharedEntries.push({
            communeImplantation: comm,
            item: {
              categorie: "Déchèterie",
              nom: s.nom,
              adresse: s.adresse,
              telephone: s.telephone || "",
              siteWeb: s.siteWeb || "",
              ...(Array.isArray(s.horaires) && s.horaires.length > 0 ? { horaires: s.horaires } : {}),
            },
          });
        }
      }
    }

    if (unmatchedRows.length > 0) {
      console.warn(
        `ADEME SINOE DMA (${deptCode}) : ${unmatchedRows.length} ligne(s) non rattachée(s) :`,
        JSON.stringify(unmatchedRows)
      );
    }

    const byInsee = attachSharedEquipmentsToCommunes(sharedEntries, communesBase);
    console.log(
      `Déchèteries (${deptCode}) : ${sharedEntries.length} entrée(s) rattachée(s) à ${byInsee.size} commune(s).`
    );
    return byInsee;
  } catch (err) {
    console.warn(`Erreur lors de la récupération des déchèteries (${deptCode}) :`, err.message);
    return new Map();
  }
}

async function main() {
  const deptCode = String(DEFAULT_DEPT_CODE).trim();
  const outputPath = getOutputPath(deptCode);

  console.log(`Mise à jour des données territoriales (département ${deptCode})...`);
  const [deptInfo, rawCommunes, existingByInsee] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode, outputPath),
    readExistingServicesByInsee(outputPath),
  ]);

  const communesBase = rawCommunes.map((c) => {
    const lon = c.centre?.coordinates?.[0] ?? 2.3;
    const lat = c.centre?.coordinates?.[1] ?? 46.6;
    const codesPostaux =
      Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0
        ? c.codesPostaux
        : [`${deptCode}000`];
    return {
      code: c.code,
      nom: c.nom,
      codePostal: codesPostaux[0],
      codesPostaux,
      epciCode: c.epci?.code || "",
      epciNom: c.epci?.nom || "",
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  const servicesByInsee = await fetchServicesPublicsByDepartement(deptCode, communesBase);
  const sharedByInsee = await fetchSharedDecheteries(deptCode, communesBase, servicesByInsee);

  const communes = communesBase
    .map((c) => {
      const prevServices = existingByInsee.get(c.code) || [];
      const mergedRaw = [
        ...(sharedByInsee.get(c.code) || []),
        ...(servicesByInsee.get(c.code) || []),
        ...prevServices,
      ];

      const cleanedServices = cleanServicesList(mergedRaw, MAX_SERVICES_PER_COMMUNE);

      const services =
        cleanedServices.length > 0
          ? cleanedServices
          : cleanServicesList([
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${c.codePostal} ${c.nom}`,
                telephone: "",
                siteWeb: "",
              },
            ]);

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: c.codePostal,
        epciCode: c.epciCode,
        epciNom: c.epciNom,
        population: c.population,
        secteur: getSecteurFromCoords(c.lat, c.lon, deptCode),
        lat: c.lat,
        lon: c.lon,
        marches: [],
        services,
      };
    })
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));

  const payload = {
    updatedAt: new Date().toISOString(),
    departement: {
      code: deptInfo.code || deptCode,
      nom: deptInfo.nom || `Département ${deptCode}`,
      totalCommunes: communes.length,
    },
    communes,
  };

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, JSON.stringify(payload, null, 2), "utf-8");
  console.log(`Fichier généré (${outputPath}) : ${communes.length} communes enregistrées.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
