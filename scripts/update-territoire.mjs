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

  console.log(`Initialisation base propre (département ${deptCode})...`);
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchDepartementInfo(deptCode),
    fetchCommunesByDepartement(deptCode),
  ]);

  const epcisCatalog = new Map();
  const groupementsByInsee = new Map();

  const communes = rawCommunes
    .map((c) => {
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
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: cleanText(c.nom),
        codePostal: codesPostaux[0],
        epciCode,
        epciNom,
        groupements: groupementsByInsee.get(c.code) || [],
        population: c.population || 0,
        secteur: `Territoire ${deptCode}`,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        marches: [],
        services: [],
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
    `Base propre générée (${outputPath}) : ${communes.length} communes, ${
      Object.keys(epcis).length
    } EPCI.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
