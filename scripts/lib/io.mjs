import fs from "node:fs/promises";
import path from "node:path";
import { cleanText, normalizeKeyPart } from "./formatters.mjs";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(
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

export async function fetchTerritoireBase(deptCode) {
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        deptCode
      )}?fields=nom,code`,
      { label: `API Géo (dept ${deptCode})` }
    )
      .then((r) => r.json())
      .catch(() => ({ code: deptCode, nom: `Département ${deptCode}` })),
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        deptCode
      )}/communes?fields=nom,code,codesPostaux,population,centre,epci&format=json`,
      { label: `API Géo (communes ${deptCode})` }
    ).then((r) => r.json()),
  ]);

  if (!Array.isArray(rawCommunes) || rawCommunes.length === 0) {
    throw new Error(
      `API Géo : aucune commune reçue pour le département ${deptCode}`
    );
  }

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
      codesPostaux,
      epciCode,
      epciNom,
      groupements: groupementsByInsee.get(c.code) || [],
      population: c.population || 0,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
    };
  });

  return { deptInfo, communesBase, epcisCatalog };
}

export async function writeJsonAtomic(targetPath, payload) {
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
