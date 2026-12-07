import path from "node:path";
import { cleanText, slugify } from "./lib/formatters.mjs";
import { fetchTerritoireBase, writeJsonAtomic } from "./lib/io.mjs";
import { collectMairies } from "./collectors/mairies.mjs";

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

async function main() {
  const deptCode = cleanText(DEFAULT_DEPT_CODE);
  const outputPath = getOutputPath(deptCode);

  console.log(`Mise à jour territoriale (département ${deptCode})...`);
  const { deptInfo, communesBase, epcisCatalog } =
    await fetchTerritoireBase(deptCode);

  const mairiesByInsee = await collectMairies(deptCode, communesBase);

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
