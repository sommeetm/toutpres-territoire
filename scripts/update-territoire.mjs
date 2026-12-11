import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanText, slugify } from "./lib/formatters.mjs";
import { fetchTerritoireBase, writeJsonAtomic } from "./lib/io.mjs";
import {
  dedupeAndSortServices,
  loadPreviousByCollector,
  runCollectors,
} from "./lib/runner.mjs";
import { collectMairies } from "./collectors/mairies.mjs";
import { collectSante } from "./collectors/sante.mjs";
import { collectDecheteries } from "./collectors/decheteries.mjs";
import { collectGendarmerie } from "./collectors/gendarmerie.mjs";
import { collectLaPoste } from "./collectors/laposte.mjs";
import { collectFranceServices } from "./collectors/france-services.mjs";
import { collectServicePublic } from "./collectors/service-public.mjs";
import { collectCulture } from "./collectors/culture.mjs";
import { collectTourisme } from "./collectors/tourisme.mjs";

const DEFAULT_DEPT_CODE =
  process.argv[2] || process.env.TERRITOIRE_DEPT || "80";
const COLLECT_DATE = new Date().toISOString().slice(0, 10);

const COLLECTORS = [
  { name: "mairies", run: collectMairies, critical: true, timeoutMs: 300_000 },
  { name: "sante", run: collectSante, critical: false, timeoutMs: 600_000 },
  {
    name: "decheteries",
    run: collectDecheteries,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "gendarmerie",
    run: collectGendarmerie,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "laposte",
    run: collectLaPoste,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "france-services",
    run: collectFranceServices,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "service-public",
    run: collectServicePublic,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "culture",
    run: collectCulture,
    critical: false,
    timeoutMs: 300_000,
  },
  {
    name: "tourisme",
    run: collectTourisme,
    critical: false,
    timeoutMs: 300_000,
  },
];

function getFullCachePath(deptCode) {
  return path.join(
    process.cwd(),
    "data",
    "cache",
    `territoire-${deptCode}.json`
  );
}

function getPublicDir(deptCode) {
  const folder = deptCode === "80" ? "somme" : deptCode;
  return path.join(process.cwd(), "public", "data", folder);
}

function compactSource(src) {
  if (!src) return undefined;
  if (typeof src === "string") {
    return { type: src };
  }
  if (typeof src === "object") {
    const out = {};
    if (src.type) out.type = src.type;
    if (src.url) out.url = src.url;
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function compactServiceForPublic(srv) {
  const item = {};
  if (srv.idService) item.idService = srv.idService;
  if (srv.categorie) item.categorie = srv.categorie;
  if (srv.sousType) item.sousType = srv.sousType;
  if (srv.nom) item.nom = srv.nom;
  if (srv.adresse) item.adresse = srv.adresse;
  if (srv.implantationCommuneInsee) {
    item.implantationCommuneInsee = srv.implantationCommuneInsee;
  }
  if (srv.implantationCommuneNom) {
    item.implantationCommuneNom = srv.implantationCommuneNom;
  }
  if (srv.perimetreDesserte) item.perimetreDesserte = srv.perimetreDesserte;
  if (srv.telephone) item.telephone = srv.telephone;
  if (srv.siteWeb) item.siteWeb = srv.siteWeb;
  if (Array.isArray(srv.horaires) && srv.horaires.length > 0) {
    item.horaires = srv.horaires;
  }
  if (srv.horairesTexte) item.horairesTexte = srv.horairesTexte;
  if (srv.collectiviteCompetente) {
    item.collectiviteCompetente = srv.collectiviteCompetente;
  }
  if (srv.gestionnaire) item.gestionnaire = srv.gestionnaire;
  if (typeof srv.latitude === "number" && Number.isFinite(srv.latitude)) {
    item.latitude = srv.latitude;
  }
  if (typeof srv.longitude === "number" && Number.isFinite(srv.longitude)) {
    item.longitude = srv.longitude;
  }
  const src = compactSource(srv.source);
  if (src) item.source = src;
  return item;
}

function buildFallbackMairie(c) {
  return {
    id: `mairie-principale-${c.code}`,
    idService: `mairie-principale-${c.code}`,
    categorie: "Mairie & démarches",
    categorieAffichage: "Mairie & démarches",
    type: "mairie_principale",
    nom: `Mairie - ${c.nom}`,
    commune: c.nom,
    codeInsee: c.code,
    codePostal: c.codePostal || null,
    adresse: `${c.codePostal || ""} ${c.nom}`.trim(),
    implantationCommuneInsee: c.code,
    implantationCommuneNom: c.nom,
    communeStrict: true,
    gestionnaire: `Commune de ${c.nom}`,
    telephone: null,
    email: null,
    siteWeb: null,
    latitude: c.lat,
    longitude: c.lon,
    siret: null,
    osmId: null,
    statutVerification: "confirme",
    rattachement: "confirme",
    motifRattachement: "Commune officielle référencée dans l'API Géo",
    source: {
      type: "api_geo",
      url: "https://geo.api.gouv.fr/",
    },
    sources: [
      {
        type: "api_geo",
        url: "https://geo.api.gouv.fr/",
        dateCollecte: COLLECT_DATE,
      },
    ],
    dateCollecte: COLLECT_DATE,
    preuves: ["Source : API Géo", `Code INSEE : ${c.code}`],
  };
}

async function main() {
  const deptCode = cleanText(DEFAULT_DEPT_CODE);
  const fullCachePath = getFullCachePath(deptCode);
  const publicDir = getPublicDir(deptCode);
  const communesDir = path.join(publicDir, "communes");

  console.log(`Mise à jour territoriale (département ${deptCode})...`);
  const { deptInfo, communesBase, epcisCatalog } =
    await fetchTerritoireBase(deptCode);

  const previousByCollector = await loadPreviousByCollector(fullCachePath);
  const { results, report } = await runCollectors(
    COLLECTORS,
    deptCode,
    communesBase,
    previousByCollector
  );

  console.table(report);

  let totalServices = 0;

  const communes = communesBase
    .map((c) => {
      const mergedRaw = [];

      for (const [collectorName, byInsee] of results.entries()) {
        let items = byInsee.get(c.code) || [];
        if (collectorName === "mairies" && items.length === 0) {
          items = [buildFallbackMairie(c)];
        }
        for (const item of items) {
          mergedRaw.push({
            ...item,
            collecteur: item.collecteur || collectorName,
          });
        }
      }

      const services = dedupeAndSortServices(mergedRaw);
      totalServices += services.length;

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: c.codePostal,
        epciCode: c.epciCode,
        epciNom: c.epciNom,
        groupements: c.groupements,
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

  const updatedAt = new Date().toISOString();
  const departementMeta = {
    code: deptInfo.code || deptCode,
    nom: deptInfo.nom || `Département ${deptCode}`,
    totalCommunes: communes.length,
  };

  const fullPayload = {
    updatedAt,
    departement: departementMeta,
    collecteurs: report,
    communes,
    epcis,
  };

  // Diagnostic : poids et répartition par catégorie (sur place vs proximité)
  const catStats = new Map();
  let strictCount = 0;
  let proxCount = 0;

  for (const c of communes) {
    for (const s of c.services || []) {
      const cat = s.categorie || "Sans catégorie";
      const bytes = Buffer.byteLength(JSON.stringify(s), "utf8");
      const cur = catStats.get(cat) || {
        fiches: 0,
        bytes: 0,
        surPlace: 0,
        proximite: 0,
      };
      cur.fiches += 1;
      cur.bytes += bytes;
      if (
        s.communeStrict === false ||
        (typeof s.distanceKm === "number" && s.distanceKm > 0)
      ) {
        cur.proximite += 1;
        proxCount += 1;
      } else {
        cur.surPlace += 1;
        strictCount += 1;
      }
      catStats.set(cat, cur);
    }
  }

  console.log(
    `[Stats] Fiches sur place : ${strictCount} | Fiches proximité : ${proxCount}`
  );
  console.table(
    [...catStats.entries()]
      .map(([categorie, v]) => ({
        categorie,
        fiches: v.fiches,
        surPlace: v.surPlace,
        proximite: v.proximite,
        mo: Number((v.bytes / 1024 / 1024).toFixed(2)),
      }))
      .sort((a, b) => b.mo - a.mo)
  );

  // 1. Sauvegarde complète hors déploiement (pour repli par collecteur)
  await writeJsonAtomic(fullCachePath, fullPayload);

  // 2. Génération de l'index léger et d'un fichier compact par commune
  await mkdir(communesDir, { recursive: true });

  const indexPayload = {
    updatedAt,
    departement: departementMeta,
    communes: communes.map((c) => {
      const entry = {
        id: c.id,
        insee: c.insee,
        nom: c.nom,
        codePostal: c.codePostal,
        lat: c.lat,
        lon: c.lon,
      };
      if (c.epciCode) entry.epciCode = c.epciCode;
      if (c.epciNom) entry.epciNom = c.epciNom;
      if (Array.isArray(c.groupements) && c.groupements.length > 0) {
        entry.groupements = c.groupements;
      }
      return entry;
    }),
  };

  await writeFile(
    path.join(publicDir, "index.json"),
    JSON.stringify(indexPayload),
    "utf8"
  );

  for (const c of communes) {
    const communePayload = {
      insee: c.insee,
      nom: c.nom,
      codePostal: c.codePostal,
      epciCode: c.epciCode || null,
      epciNom: c.epciNom || null,
      lat: c.lat,
      lon: c.lon,
      services: (c.services || []).map(compactServiceForPublic),
    };
    await writeFile(
      path.join(communesDir, `${c.insee}.json`),
      JSON.stringify(communePayload),
      "utf8"
    );
  }

  console.log(
    `Fichiers générés (${publicDir}) : index + ${communes.length} communes, ${totalServices} services enregistrés.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
