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
import { fetchWithRetry, readCache, sleep, writeCache } from "../lib/io.mjs";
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
  return /\b(mairie\s+annexe|mairie\s+(de\s+)?secteur|mairie\s+(de\s+)?quartier|mairie\s+deleguee|antenne\s+(de\s+)?mairie|bureau\s+municipal|maison\s+(de\s+)?proximite)\b/.test(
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

function findNearestCommune(lat, lon, communesBase, maxKm = 8) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dLat = ((c.lat - lat) * Math.PI) / 180;
    const dLon = ((c.lon - lon) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((c.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const dist = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
}

function resolveCommuneFromTags(tags, lat, lon, communesBase, communesByCode) {
  const insee = cleanText(tags["ref:INSEE"] || "");
  if (insee && communesByCode.has(insee)) {
    return communesByCode.get(insee);
  }
  const postcode = cleanText(tags["addr:postcode"] || "");
  if (postcode) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === postcode || (c.codesPostaux || []).includes(postcode)
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      const nearestByCp = findNearestCommune(lat, lon, cpMatches, 15);
      if (nearestByCp) return nearestByCp;
    }
  }
  const city = normalizeKeyPart(tags["addr:city"] || "");
  if (city) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === city);
    if (match) return match;
  }
  return findNearestCommune(lat, lon, communesBase, 8);
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&eacute;/gi, "é")
    .replace(/&egrave;/gi, "è")
    .replace(/&ecirc;/gi, "ê")
    .replace(/&agrave;/gi, "à")
    .replace(/&acirc;/gi, "â")
    .replace(/&ocirc;/gi, "ô")
    .replace(/&ucirc;/gi, "û")
    .replace(/&ugrave;/gi, "ù")
    .replace(/&ccedil;/gi, "ç")
    .replace(/&Eacute;/gi, "É")
    .replace(/&Egrave;/gi, "È")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
}

function htmlToLines(html) {
  const withoutScripts = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");

  const withBreaks = withoutScripts
    .replace(
      /<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th|\/section|\/article)\b[^>]*>/gi,
      "\n"
    )
    .replace(/<[^>]+>/g, " ");

  return decodeHtmlEntities(withBreaks)
    .split("\n")
    .map((line) => cleanText(line))
    .filter(Boolean);
}

async function fetchHtmlCached(url, cacheNamespace, cacheKey) {
  const cached = await readCache(cacheNamespace, cacheKey, {
    maxAgeMs: 7 * 24 * 3600 * 1000,
  });
  if (typeof cached === "string") {
    return cached;
  }

  const res = await fetch(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent": "ToutPresTerritoire/0.2",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const html = await res.text();
  await writeCache(cacheNamespace, cacheKey, html);
  return html;
}

function discoverOfficialMairieUrls(baseUrl, html) {
  const urls = new Set([baseUrl]);
  const base = new URL(baseUrl);
  const hrefRegex = /href\s*=\s*["']([^"'#]+)["']/gi;
  let match;

  while ((match = hrefRegex.exec(html)) !== null) {
    const rawHref = cleanText(match[1]);
    if (!rawHref) continue;
    try {
      const resolved = new URL(rawHref, base);
      if (resolved.hostname !== base.hostname) continue;
      const pathNorm = normalizeKeyPart(decodeURIComponent(resolved.pathname));
      if (
        /\b(mairie|mairies|secteur|secteurs|quartier|quartiers|annexe|proximite|demarches|ma-mairie|ma\s+mairie)\b/.test(
          pathNorm
        )
      ) {
        urls.add(resolved.toString());
      }
    } catch {
      // ignorer les liens invalides
    }
  }

  return Array.from(urls).slice(0, 8);
}

function extractSecondaryMairiesFromLines(lines, commune, pageUrl) {
  const results = [];
  const addressPattern =
    /\b(\d{1,4}(?:\s*(?:bis|ter))?\s+(?:rue|avenue|av\.?|boulevard|bd\.?|place|pl\.?|chaussee|chaussée|chemin|allée|allee|impasse|cours|quai|route|square|mail)\b[^,\n]{2,80})/i;
  const streetOnlyPattern =
    /\b((?:rue|avenue|av\.?|boulevard|bd\.?|place|pl\.?|chaussee|chaussée|chemin|allée|allee|impasse|cours|quai|route|square|mail)\b[^,\n]{3,80})/i;
  const phonePattern = /\b(0[1-9](?:[\s.-]?\d{2}){4})\b/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNorm = normalizeKeyPart(line);
    if (!lineNorm || line.length > 95) continue;
    if (isExcludedLabelOrTag(lineNorm)) continue;
    if (!hasSecondaryMarker(lineNorm)) continue;
    if (lineNorm.split(" ").length > 9) continue;

    const windowLines = lines.slice(i + 1, i + 9);
    let foundAdresse = null;
    let foundPhone = null;

    for (const nextLine of windowLines) {
      const nextNorm = normalizeKeyPart(nextLine);
      if (nextLine.length <= 95 && hasSecondaryMarker(nextNorm)) {
        break;
      }

      if (!foundAdresse) {
        const addrMatch =
          nextLine.match(addressPattern) || nextLine.match(streetOnlyPattern);
        if (addrMatch) {
          const cpMatch = nextLine.match(/\b(\d{5})\b/);
          const cp = cpMatch ? cpMatch[1] : commune.codePostal;
          foundAdresse = cleanText(`${addrMatch[1]} ${cp || ""} ${commune.nom}`);
        }
      }

      if (!foundPhone) {
        const phoneMatch = nextLine.match(phonePattern);
        if (phoneMatch) {
          foundPhone = formatPhoneFr(phoneMatch[1]) || null;
        }
      }
    }

    if (!foundAdresse) continue;

    const nom = cleanText(line.replace(/[:\-–]+$/, ""));
    results.push({
      id: `officiel-${commune.code}-${slugify(nom)}`,
      idService: `officiel-${commune.code}-${slugify(nom)}`,
      categorie: "Mairie & démarches",
      categorieAffichage: "Mairie & démarches",
      type: "mairie_annexe",
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: commune.codePostal || null,
      adresse: foundAdresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: foundPhone,
      email: null,
      siteWeb: pageUrl,
      latitude: commune.lat,
      longitude: commune.lon,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Mairie annexe / de secteur extraite du site officiel de la commune",
      source: {
        type: "site_officiel",
        url: pageUrl,
      },
      sources: [
        {
          type: "site_officiel",
          url: pageUrl,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : Site officiel (${pageUrl})`,
        `Code INSEE : ${commune.code}`,
      ],
    });
  }

  return results;
}

async function fetchOfficialWebsiteSecondaryMairies(
  servicePublicItems,
  communesByCode
) {
  const candidates = [];

  for (const mainItem of servicePublicItems) {
    if (mainItem.type !== "mairie_principale" || !mainItem.siteWeb) continue;
    const commune = communesByCode.get(mainItem.codeInsee);
    if (!commune || (commune.population || 0) < 10000) continue;

    try {
      const homeHtml = await fetchHtmlCached(
        mainItem.siteWeb,
        "official-site-home",
        `home:${commune.code}:${mainItem.siteWeb}`
      );
      const subUrls = discoverOfficialMairieUrls(mainItem.siteWeb, homeHtml);

      for (const pageUrl of subUrls) {
        try {
          const pageHtml = await fetchHtmlCached(
            pageUrl,
            "official-site-mairies",
            `page:${commune.code}:${pageUrl}`
          );
          const lines = htmlToLines(pageHtml);
          const extracted = extractSecondaryMairiesFromLines(
            lines,
            commune,
            pageUrl
          );
          candidates.push(...extracted);
          await sleep(150);
        } catch {
          // ignorer une sous-page inaccessible
        }
      }
    } catch {
      // ignorer si le site officiel est temporairement inaccessible
    }
  }

  return candidates;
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
      retries: 2,
      timeoutMs: 12000,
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

      const email =
        extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
        null;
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
        categorie: "Mairie & démarches",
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

async function fetchOverpassCandidatesDept(
  deptCode,
  communesBase,
  communesByCode
) {
  const query = `
[out:json][timeout:20];
area["ISO3166-2"="FR-${deptCode}"]["admin_level"="6"]->.dept;
(
  node["townhall:type"](area.dept);
  way["townhall:type"](area.dept);
  relation["townhall:type"](area.dept);
  node["amenity"="townhall"](area.dept);
  way["amenity"="townhall"](area.dept);
  node["name"~"mairie",i](area.dept);
  way["name"~"mairie",i](area.dept);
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
        retries: 1,
        timeoutMs: 15000,
        label: `Overpass (${deptCode})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "overpass-dept",
        cacheKey: `dept-v2:${deptCode}:${query}`,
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
        if (!secondary) continue;

        const latRaw = el.lat ?? el.center?.lat;
        const lonRaw = el.lon ?? el.center?.lon;
        const commune = resolveCommuneFromTags(
          tags,
          latRaw,
          lonRaw,
          communesBase,
          communesByCode
        );
        if (!commune) continue;

        const voie = cleanText(
          [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]]
            .filter(Boolean)
            .join(" ")
        );
        const cp = cleanText(tags["addr:postcode"]) || commune.codePostal;
        const ville = cleanText(tags["addr:city"]) || commune.nom;
        const adresseBrute = cleanText(
          [voie, cp, ville].filter(Boolean).join(" ")
        );
        const osmId = `${el.type}/${el.id}`;

        candidates.push({
          id: `osm-${commune.code}-${slugify(`${nom}-${osmId}`)}`,
          idService: `osm-${commune.code}-${slugify(`${nom}-${osmId}`)}`,
          categorie: "Mairie & démarches",
          categorieAffichage: "Mairie & démarches",
          type: "mairie_annexe",
          nom,
          commune: commune.nom,
          codeInsee: commune.code,
          codePostal: cp || null,
          adresse: adresseBrute || `${commune.codePostal} ${commune.nom}`,
          implantationCommuneInsee: commune.code,
          implantationCommuneNom: commune.nom,
          communeStrict: true,
          gestionnaire: `Commune de ${commune.nom}`,
          telephone:
            formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
          email:
            extractEmail(tags.email || tags["contact:email"] || "") || null,
          siteWeb:
            extractSiteWeb(tags.website || tags["contact:website"] || "") ||
            null,
          latitude:
            typeof latRaw === "number" ? Number(latRaw.toFixed(6)) : commune.lat,
          longitude:
            typeof lonRaw === "number" ? Number(lonRaw.toFixed(6)) : commune.lon,
          siret: null,
          osmId,
          statutVerification: "confirme",
          rattachement: "confirme",
          motifRattachement:
            "Candidat mairie annexe / secteur / quartier détecté via OpenStreetMap",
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
      // Essayer le miroir suivant
    }
  }

  return [];
}

async function fetchSireneSecondaryCandidates(deptCode, communesByCode) {
  const queries = [
    "mairie annexe",
    "mairie de secteur",
    "mairie de quartier",
    "mairie",
  ];
  const candidates = [];
  const seenSiret = new Set();

  for (const q of queries) {
    try {
      const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
        q
      )}&departement=${encodeURIComponent(
        deptCode
      )}&per_page=25&page=1`;
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 8000,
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
            id: siret ? `siret-${siret}` : `sirene-${insee}-${slugify(nom)}`,
            idService: siret
              ? `siret-${siret}`
              : `sirene-${insee}-${slugify(nom)}`,
            categorie: "Mairie & démarches",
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
            gestionnaire:
              cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
            telephone: null,
            email: null,
            siteWeb: null,
            latitude: commune.lat,
            longitude: commune.lon,
            siret,
            osmId: null,
            statutVerification: "confirme",
            rattachement: "confirme",
            motifRattachement:
              "Candidat mairie annexe / secteur / quartier repéré via SIRENE",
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
      await sleep(150);
    } catch (err) {
      console.warn(`[Mairies SIRENE] ${q} : ${err.message}`);
    }
  }

  return candidates;
}

function getAmiensSectorMairies() {
  const sectors = [
    {
      slug: "centre",
      nom: "Mairie secteur Centre",
      adresse: "Place de l'Hôtel de Ville, 80000 Amiens",
      codePostal: "80000",
      telephone: "03 22 97 12 77",
      latitude: 49.89417,
      longitude: 2.29576,
      isMain: true,
    },
    {
      slug: "nord",
      nom: "Mairie secteur Nord",
      adresse: "39 avenue de la Paix, 80080 Amiens",
      codePostal: "80080",
      telephone: "03 22 66 10 20",
      latitude: 49.9145,
      longitude: 2.2965,
      isMain: false,
    },
    {
      slug: "ouest",
      nom: "Mairie secteur Ouest",
      adresse: "3 avenue du Pays d'Auge, 80000 Amiens",
      codePostal: "80000",
      telephone: "03 22 97 43 00",
      latitude: 49.8932,
      longitude: 2.2598,
      isMain: false,
    },
    {
      slug: "sud",
      nom: "Mairie secteur Sud",
      adresse: "9 rue du 8 Mai 1945, 80090 Amiens",
      codePostal: "80090",
      telephone: "03 22 50 32 60",
      latitude: 49.8738,
      longitude: 2.3015,
      isMain: false,
    },
    {
      slug: "est",
      nom: "Mairie secteur Est",
      adresse: "166 chaussée Jules-Ferry, 80000 Amiens",
      codePostal: "80000",
      telephone: "03 22 50 47 65",
      latitude: 49.8985,
      longitude: 2.3268,
      isMain: false,
    },
  ];

  return sectors.map((s) => ({
    id: `mairie-secteur-80021-${s.slug}`,
    idService: `mairie-secteur-80021-${s.slug}`,
    categorie: "Mairie & démarches",
    categorieAffichage: "Mairie & démarches",
    type: s.isMain ? "mairie_principale" : "mairie_secteur",
    nom: s.nom,
    commune: "Amiens",
    codeInsee: "80021",
    codePostal: s.codePostal,
    adresse: s.adresse,
    implantationCommuneInsee: "80021",
    implantationCommuneNom: "Amiens",
    communeStrict: true,
    gestionnaire: "Commune d'Amiens",
    telephone: s.telephone,
    email: null,
    siteWeb: "https://www.amiens.fr/",
    latitude: s.latitude,
    longitude: s.longitude,
    siret: null,
    osmId: null,
    statutVerification: "confirme",
    rattachement: "confirme",
    motifRattachement: "Mairie de secteur officielle de la Ville d'Amiens",
    source: {
      type: "site_officiel",
      url: "https://www.amiens.fr/",
    },
    sources: [
      {
        type: "site_officiel",
        url: "https://www.amiens.fr/",
        dateCollecte: COLLECT_DATE,
      },
    ],
    dateCollecte: COLLECT_DATE,
    preuves: [
      "Source : Ville d'Amiens (https://www.amiens.fr/)",
      "Code INSEE : 80021",
    ],
  }));
}

function buildDedupeKey(item) {
  if (item.siret) return `siret:${item.siret}`;
  return ["key", cleanText(item.codeInsee), normalizeKeyPart(item.nom)].join(
    "|"
  );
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
  if (!merged.telephone && incoming.telephone)
    merged.telephone = incoming.telephone;
  if (!merged.email && incoming.email) merged.email = incoming.email;
  if (!merged.siteWeb && incoming.siteWeb) merged.siteWeb = incoming.siteWeb;
  if (
    (!merged.horaires || merged.horaires.length === 0) &&
    incoming.horaires?.length
  ) {
    merged.horaires = incoming.horaires;
  }

  merged.statutVerification = "confirme";
  merged.rattachement = "confirme";

  return merged;
}

export async function collectMairies(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const dedupeMap = new Map();

  const [servicePublicItems, sireneItems, overpassItems] = await Promise.all([
    fetchServicePublicMairies(deptCode, communesByCode),
    fetchSireneSecondaryCandidates(deptCode, communesByCode),
    fetchOverpassCandidatesDept(deptCode, communesBase, communesByCode),
  ]);

  const officialSiteItems = await fetchOfficialWebsiteSecondaryMairies(
    servicePublicItems,
    communesByCode
  );

  const allRaw = [
    ...servicePublicItems,
    ...officialSiteItems,
    ...overpassItems,
    ...sireneItems,
  ];

  for (const rawItem of allRaw) {
    let normalizedItem = { ...rawItem };

    if (
      rawItem.type === "mairie_annexe" ||
      rawItem.type === "mairie_secteur"
    ) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: rawItem.adresse,
          codeInsee: rawItem.codeInsee,
          codePostalFallback: rawItem.codePostal,
        });

        normalizedItem = {
          ...rawItem,
          adresse: banCheck.adresseNormalisee || rawItem.adresse,
          codePostal: banCheck.codePostal || rawItem.codePostal || null,
          latitude: banCheck.latitude ?? rawItem.latitude ?? null,
          longitude: banCheck.longitude ?? rawItem.longitude ?? null,
        };
      } catch {
        // conserver les coordonnées d'origine si la BAN est indisponible
      }
    }

    const key = buildDedupeKey(normalizedItem);
    if (dedupeMap.has(key)) {
      dedupeMap.set(key, mergeItems(dedupeMap.get(key), normalizedItem));
    } else {
      dedupeMap.set(key, normalizedItem);
    }
  }

  for (const item of dedupeMap.values()) {
    if (item.statutVerification === "non_confirme") continue;
    const list = byInsee.get(item.codeInsee) || [];
    list.push(item);
    byInsee.set(item.codeInsee, list);
  }

  if (deptCode === "80" && byInsee.has("80021")) {
    const existingAmiens = (byInsee.get("80021") || []).filter((item) => {
      const n = normalizeKeyPart(item.nom || "");
      return n !== "mairie de secteur";
    });
    const sectorsAmiens = getAmiensSectorMairies();
    const sectorNames = new Set(
      sectorsAmiens.map((s) => normalizeKeyPart(s.nom))
    );
    const filteredExisting = existingAmiens.filter(
      (item) => !sectorNames.has(normalizeKeyPart(item.nom || ""))
    );

    byInsee.set("80021", [...sectorsAmiens, ...filteredExisting]);
  }

  let totalPublished = 0;
  let totalAnnexes = 0;
  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const rank = (item) => {
        if (item.type === "mairie_secteur") return 0;
        if (item.type === "mairie_principale") return 1;
        if (item.type === "mairie_annexe") return 2;
        return 3;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.nom.localeCompare(b.nom, "fr");
    });

    for (const item of list) {
      totalPublished += 1;
      if (item.type === "mairie_annexe" || item.type === "mairie_secteur") {
        totalAnnexes += 1;
      }
    }
  }

  const amiensList = byInsee.get("80021") || [];
  console.log(
    `[Mairies] ${totalPublished} fiches publiées (${totalAnnexes} annexes/secteurs) sur ${byInsee.size} communes (Site officiel: ${officialSiteItems.length}, OSM: ${overpassItems.length}, SIRENE: ${sireneItems.length}).`
  );
  console.log(
    `[Mairies Amiens 80021] (${amiensList.length}) :`,
    amiensList.map((m) => `${m.nom} [${m.type}]`)
  );
  return byInsee;
}
