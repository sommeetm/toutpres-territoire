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
    motifRattachement:
      "Commune officielle référencée dans l'API Géo",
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
  const outputPath = getOutputPath(deptCode);

  console.log(`Mise à jour territoriale (département ${deptCode})...`);
  const { deptInfo, communesBase, epcisCatalog } =
    await fetchTerritoireBase(deptCode);

  const previousByCollector = await loadPreviousByCollector(outputPath);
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

  const payload = {
    updatedAt: new Date().toISOString(),
    departement: {
      code: deptInfo.code || deptCode,
      nom: deptInfo.nom || `Département ${deptCode}`,
      totalCommunes: communes.length,
    },
    collecteurs: report,
    communes,
    epcis,
  };

  // Bloc de diagnostic : poids et répartition par catégorie (sur place vs proximité)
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

  await writeJsonAtomic(outputPath, payload);
  console.log(
    `Fichier généré (${outputPath}) : ${communes.length} communes, ${totalServices} services enregistrés.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
