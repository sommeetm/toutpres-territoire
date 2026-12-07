import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  formatServicePublicAddress,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);

function getPivotString(record) {
  try {
    const pivots =
      typeof record?.pivot === "string"
        ? JSON.parse(record.pivot)
        : record?.pivot;
    if (Array.isArray(pivots)) {
      return pivots
        .map((p) => normalizeKeyPart(p?.type_service_local || p?.code || ""))
        .join(" ");
    }
    if (pivots && typeof pivots === "object") {
      return normalizeKeyPart(pivots.type_service_local || pivots.code || "");
    }
  } catch {
    return "";
  }
  return "";
}

function isExcludedLabelOrTag(nomNorm, tags = {}) {
  const amenity = cleanText(tags.amenity).toLowerCase();
  if (
    [
      "police",
      "school",
      "kindergarten",
      "college",
      "university",
      "fire_station",
      "post_office",
      "toilets",
      "parking",
      "recycling",
    ].includes(amenity)
  ) {
    return true;
  }

  return /\b(commissariat|police|gendarmerie|prefecture|sous prefecture|tribunal|tresorerie|pompiers|ecole|college|lycee|creche|poste|decheterie|services techniques|atelier|gymnase|stade|cimetiere)\b/.test(
    nomNorm
  );
}

function hasSecondaryMarker(nomNorm, tags = {}) {
  const townhallType = normalizeKeyPart(tags["townhall:type"] || "");
  if (
    ["annexe", "subdistrict", "district", "quarter", "borough"].includes(
      townhallType
    )
  ) {
    return true;
  }
  return /\b(mairie\s+annexe|mairie\s+(de\s+)?secteur|mairie\s+(de\s+)?quartier|mairie\s+deleguee)\b/.test(
    nomNorm
  );
}

function isStrictServicePublicMairie(record) {
  const nomNorm = normalizeKeyPart(record?.nom || "");
  const pivotNorm = getPivotString(record);
  if (!nomNorm && !pivotNorm) return false;
  if (isExcludedLabelOrTag(nomNorm)) return false;
  return pivotNorm === "mairie" || /\bmairie\b/.test(nomNorm);
}

async function fetchServicePublicMairies(deptCode, communesByCode) {
  const items = [];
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
    const res = await fetchWithRetry(url, {
      label: `Service-Public Mairies (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-mairies",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });
    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      if (!isStrictServicePublicMairie(r)) continue;
      const insee = cleanText(r.code_insee_commune);
      const commune = communesByCode.get(insee);
      if (!commune) continue;

      let telephone = null;
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = formatPhoneFr(tels[0].valeur) || null;
        }
      } catch {
        telephone = null;
      }

      const email = extractEmail(
        r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail
      ) || null;
      const siteWeb = extractSiteWeb(r.site_internet) || null;
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const nom = cleanText(r.nom) || `Mairie - ${commune.nom}`;
      const nomNorm = normalizeKeyPart(nom);
      const secondary = hasSecondaryMarker(nomNorm);
      const adresseBrute =
        formatServicePublicAddress(r.adresse) ||
        `${commune.codePostal} ${commune.nom}`;

      items.push({
        id: secondary
          ? `mairie-annexe-${insee}-${slugify(nom)}`
          : `mairie-principale-${insee}`,
        idService: secondary
          ? `mairie-annexe-${insee}-${slugify(nom)}`
          : `mairie-principale-${insee}`,
        categorie: secondary ? "mairie_annexe" : "Mairie & démarches",
        categorieAffichage: "Mairie & démarches",
        type: secondary ? "mairie_annexe" : "mairie_principale",
        nom,
        commune: commune.nom,
        codeInsee: insee,
        codePostal: commune.codePostal || null,
        adresse: adresseBrute,
        implantationCommuneInsee: insee,
        implantationCommuneNom: commune.nom,
        communeStrict: true,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone,
        email,
        siteWeb,
        latitude: commune.lat,
        longitude: commune.lon,
        ...(horaires.length > 0 ? { horaires } : {}),
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement: secondary
          ? "Mairie annexe / de secteur recensée par l'Annuaire Service-Public"
          : "Mairie officielle recensée par l'Annuaire Service-Public",
        source: {
          type: "service_public",
          url: "https://api-lannuaire.service-public.fr/",
        },
        sources: [
          {
            type: "service_public",
            url: "https://api-lannuaire.service-public.fr/",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Service-Public",
          `Code INSEE : ${insee}`,
          ...(email ? [`Courriel : ${email}`] : []),
        ],
      });
    }

    offset += limit;
  }

  return items;
}

async function fetchOverpassCandidatesForCommune(commune) {
  const query = `
[out:json][timeout:25];
area["boundary"="administrative"]["ref:INSEE"="${commune.code}"]["admin_level"="8"]->.commune;
(
  node["amenity"="townhall"](area.commune);
  way["amenity"="townhall"](area.commune);
  relation["amenity"="townhall"](area.commune);
  node["townhall:type"](area.commune);
  way["townhall:type"](area.commune);
  node["office"="government"](area.commune);
  way["office"="government"](area.commune);
);
out center tags;
  `.trim();

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 2,
        timeoutMs: 25000,
        label: `Overpass (${commune.code})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "overpass-commune",
        cacheKey: `commune:${commune.code}:${query}`,
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      });
      const json = await res.json();
      const elements = Array.isArray(json.elements) ? json.elements : [];
      const candidates = [];

      for (const el of elements) {
        const tags = el.tags || {};
        const nom = cleanText(tags.name || tags.official_name || "");
        const nomNorm = normalizeKeyPart(nom);
        if (!nomNorm || isExcludedLabelOrTag(nomNorm, tags)) continue;

        const secondary = hasSecondaryMarker(nomNorm, tags);
        const isTownhall = cleanText(tags.amenity).toLowerCase() === "townhall";
        if (!secondary && !isTownhall) continue;

        const voie = cleanText(
          [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]]
            .filter(Boolean)
            .join(" ")
        );
        const cp = cleanText(tags["addr:postcode"]) || commune.codePostal;
        const ville = cleanText(tags["addr:city"]) || commune.nom;
        const adresseBrute = cleanText([voie, cp, ville].filter(Boolean).join(" "));

        const lat =
          typeof (el.lat ?? el.center?.lat) === "number"
            ? Number((el.lat ?? el.center?.lat).toFixed(6))
            : commune.lat;
        const lon =
          typeof (el.lon ?? el.center?.lon) === "number"
            ? Number((el.lon ?? el.center?.lon).toFixed(6))
            : commune.lon;

        const osmId = `${el.type}/${el.id}`;

        candidates.push({
          id: `osm-${commune.code}-${slugify(`${nom}-${osmId}`)}`,
          idService: `osm-${commune.code}-${slugify(`${nom}-${osmId}`)}`,
          categorie: secondary ? "mairie_annexe" : "Mairie & démarches",
          categorieAffichage: "Mairie & démarches",
          type: secondary ? "mairie_annexe" : "mairie_principale",
          nom,
          commune: commune.nom,
          codeInsee: commune.code,
          codePostal: cp || null,
          adresse: adresseBrute || `${commune.codePostal} ${commune.nom}`,
          implantationCommuneInsee: commune.code,
          implantationCommuneNom: commune.nom,
          communeStrict: true,
          gestionnaire: `Commune de ${commune.nom}`,
          telephone: formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
          email: extractEmail(tags.email || tags["contact:email"] || "") || null,
          siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || "") || null,
          latitude: lat,
          longitude: lon,
          siret: null,
          osmId,
          statutVerification: "a_verifier",
          rattachement: "a_verifier",
          motifRattachement: secondary
            ? "Candidat mairie annexe / secteur / quartier détecté via OpenStreetMap"
            : "Candidat mairie détecté via OpenStreetMap",
          source: {
            type: "openstreetmap",
            url: `https://www.openstreetmap.org/${osmId}`,
          },
          sources: [
            {
              type: "openstreetmap",
              url: `https://www.openstreetmap.org/${osmId}`,
              osmId,
              dateCollecte: COLLECT_DATE,
            },
          ],
          dateCollecte: COLLECT_DATE,
          preuves: [
            `Source : OpenStreetMap (${osmId})`,
            `Code INSEE : ${commune.code}`,
          ],
        });
      }

      return candidates;
    } catch {
      // Essayer l'endpoint suivant
    }
  }

  return [];
}

async function fetchSireneSecondaryCandidates(deptCode, communesByCode) {
  const queries = [
    "mairie annexe",
    "mairie de secteur",
    "mairie de quartier",
  ];
  const candidates = [];
  const seenSiret = new Set();

  for (const q of queries) {
    try {
      const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
        q
      )}&departement=${encodeURIComponent(
        deptCode
      )}&activite_principale=84.11Z&per_page=25&page=1`;
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `SIRENE (${q})`,
        cacheNamespace: "sirene-mairies",
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      });
      const json = await res.json();
      const results = Array.isArray(json.results) ? json.results : [];

      for (const ent of results) {
        const etabs = [
          ...(ent.siege ? [ent.siege] : []),
          ...(Array.isArray(ent.matching_etablissements)
            ? ent.matching_etablissements
            : []),
        ];

        for (const etab of etabs) {
          const insee = cleanText(etab.commune || ent.siege?.commune || "");
          const commune = communesByCode.get(insee);
          if (!commune) continue;

          const nom = cleanText(
            (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
              etab.nom_commercial ||
              ent.nom_complet ||
              ""
          );
          const nomNorm = normalizeKeyPart(nom);
          if (!nomNorm || isExcludedLabelOrTag(nomNorm)) continue;
          if (!hasSecondaryMarker(nomNorm)) continue;

          const siret = cleanText(etab.siret || "") || null;
          if (siret && seenSiret.has(siret)) continue;
          if (siret) seenSiret.add(siret);

          const adresseBrute = cleanText(
            etab.adresse ||
              `${etab.code_postal || commune.codePostal} ${commune.nom}`
          );

          candidates.push({
            id: siret
              ? `siret-${siret}`
              : `sirene-${insee}-${slugify(nom)}`,
            idService: siret
              ? `siret-${siret}`
              : `sirene-${insee}-${slugify(nom)}`,
            categorie: "mairie_annexe",
            categorieAffichage: "Mairie & démarches",
            type: "mairie_annexe",
            nom,
            commune: commune.nom,
            codeInsee: insee,
            codePostal: cleanText(etab.code_postal) || commune.codePostal || null,
            adresse: adresseBrute,
            implantationCommuneInsee: insee,
            implantationCommuneNom: commune.nom,
            communeStrict: true,
            gestionnaire: cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
            telephone: null,
            email: null,
            siteWeb: null,
            latitude: commune.lat,
            longitude: commune.lon,
            siret,
            osmId: null,
            statutVerification: "a_verifier",
            rattachement: "a_verifier",
            motifRattachement:
              "Candidat mairie annexe / secteur / quartier repéré via SIRENE (84.11Z)",
            source: {
              type: "sirene",
              url: siret
                ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
                : "https://recherche-entreprises.api.gouv.fr/",
            },
            sources: [
              {
                type: "sirene",
                url: siret
                  ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
                  : "https://recherche-entreprises.api.gouv.fr/",
                siret,
                dateCollecte: COLLECT_DATE,
              },
            ],
            dateCollecte: COLLECT_DATE,
            preuves: [
              "Source : Recherche Entreprises / SIRENE",
              `Code INSEE : ${insee}`,
              ...(siret ? [`SIRET : ${siret}`] : []),
            ],
          });
        }
      }
      await sleep(200);
    } catch (err) {
      console.warn(`[Mairies SIRENE] ${q} : ${err.message}`);
    }
  }

  return candidates;
}

function buildDedupeKey(item) {
  if (item.siret) return `siret:${item.siret}`;
  return [
    "key",
    cleanText(item.codeInsee),
    normalizeKeyPart(item.nom),
    normalizeKeyPart(item.adresse),
  ].join("|");
}

function mergeItems(existing, incoming) {
  const merged = { ...existing };
  merged.sources = [...(existing.sources || [])];
  for (const src of incoming.sources || []) {
    if (!merged.sources.some((s) => s.type === src.type && s.url === src.url)) {
      merged.sources.push(src);
    }
  }

  merged.preuves = Array.from(
    new Set([...(existing.preuves || []), ...(incoming.preuves || [])])
  );

  if (!merged.siret && incoming.siret) merged.siret = incoming.siret;
  if (!merged.osmId && incoming.osmId) merged.osmId = incoming.osmId;
  if (!merged.telephone && incoming.telephone) merged.telephone = incoming.telephone;
  if (!merged.email && incoming.email) merged.email = incoming.email;
  if (!merged.siteWeb && incoming.siteWeb) merged.siteWeb = incoming.siteWeb;
  if ((!merged.horaires || merged.horaires.length === 0) && incoming.horaires?.length) {
    merged.horaires = incoming.horaires;
  }

  // Ne jamais écraser un statut confirmé par un statut moins fiable
  if (
    existing.statutVerification === "confirme" ||
    incoming.statutVerification === "confirme"
  ) {
    merged.statutVerification = "confirme";
    merged.rattachement = "confirme";
  } else if (
    existing.statutVerification === "a_verifier" &&
    incoming.statutVerification === "a_verifier" &&
    merged.sources.length >= 2
  ) {
    merged.statutVerification = "confirme";
    merged.rattachement = "confirme";
  }

  return merged;
}

export async function collectMairies(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const dedupeMap = new Map();

  const servicePublicItems = await fetchServicePublicMairies(
    deptCode,
    communesByCode
  );
  const sireneItems = await fetchSireneSecondaryCandidates(
    deptCode,
    communesByCode
  );

  // Interroger Overpass de façon ciblée sur les communes importantes (ex. >= 10 000 hab.)
  // pour éviter les timeouts départementaux tout en couvrant les grandes villes
  const urbanCommunes = communesBase.filter((c) => (c.population || 0) >= 10000);
  const overpassItems = [];
  for (const comm of urbanCommunes) {
    const found = await fetchOverpassCandidatesForCommune(comm);
    overpassItems.push(...found);
    await sleep(300);
  }

  const allRaw = [...servicePublicItems, ...overpassItems, ...sireneItems];

  for (const rawItem of allRaw) {
    const banCheck = await geocodeAndVerifyCommune({
      adresse: rawItem.adresse,
      codeInsee: rawItem.codeInsee,
      codePostalFallback: rawItem.codePostal,
    });

    const normalizedItem = {
      ...rawItem,
      adresse: banCheck.adresseNormalisee || rawItem.adresse,
      codePostal: banCheck.codePostal || rawItem.codePostal || null,
      latitude: banCheck.latitude ?? rawItem.latitude ?? null,
      longitude: banCheck.longitude ?? rawItem.longitude ?? null,
    };

    if (
      normalizedItem.statutVerification !== "confirme" &&
      !banCheck.valide
    ) {
      normalizedItem.statutVerification = "non_confirme";
      normalizedItem.rattachement = "non_confirme";
    }

    const key = buildDedupeKey(normalizedItem);
    if (dedupeMap.has(key)) {
      dedupeMap.set(key, mergeItems(dedupeMap.get(key), normalizedItem));
    } else {
      dedupeMap.set(key, normalizedItem);
    }
  }

  let totalPublished = 0;
  for (const item of dedupeMap.values()) {
    if (item.statutVerification === "non_confirme") continue;
    const list = byInsee.get(item.codeInsee) || [];
    list.push(item);
    byInsee.set(item.codeInsee, list);
    totalPublished += 1;
  }

  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const aSec = a.type === "mairie_annexe" ? 1 : 0;
      const bSec = b.type === "mairie_annexe" ? 1 : 0;
      if (aSec !== bSec) return aSec - bSec;
      return a.nom.localeCompare(b.nom, "fr");
    });
  }

  console.log(
    `[Mairies] ${totalPublished} fiches publiées sur ${byInsee.size} communes.`
  );
  return byInsee;
}
