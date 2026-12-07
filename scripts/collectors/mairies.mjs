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
import { fetchWithRetry } from "../lib/io.mjs";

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

function isStrictMairieRecord(record) {
  const nomNorm = normalizeKeyPart(record?.nom || "");
  const pivotNorm = getPivotString(record);

  if (!nomNorm && !pivotNorm) return false;

  if (
    /\b(commissariat|police|gendarmerie|prefecture|sous prefecture|tribunal|tresorerie)\b/.test(
      nomNorm
    )
  ) {
    return false;
  }

  return pivotNorm === "mairie" || /\bmairie\b/.test(nomNorm);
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

function findNearestCommuneByCoords(lat, lon, communesBase, maxKm = 5) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let minDist = Infinity;

  for (const c of communesBase) {
    const dLat = ((c.lat - lat) * Math.PI) / 180;
    const dLon = ((c.lon - lon) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((c.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const dist = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    if (dist < minDist) {
      minDist = dist;
      best = c;
    }
  }

  return minDist <= maxKm ? best : null;
}

function resolveCommuneFromOsmTags(tags, lat, lon, communesBase, deptCode) {
  const insee = cleanText(tags["ref:INSEE"] || "");
  if (insee) {
    const byInsee = communesBase.find((c) => c.code === insee);
    if (byInsee) return byInsee;
  }

  const cp = cleanText(tags["addr:postcode"] || "");
  const city = normalizeKeyPart(tags["addr:city"] || "");
  if (city) {
    const exact = communesBase.find(
      (c) => normalizeKeyPart(c.nom) === city
    );
    if (exact) return exact;
  }

  if (cp && cp.startsWith(deptCode)) {
    const byCp = communesBase.filter((c) =>
      (c.codesPostaux || [c.codePostal]).includes(cp)
    );
    if (byCp.length === 1) return byCp[0];
  }

  return findNearestCommuneByCoords(lat, lon, communesBase, 5);
}

function isValidOsmMairieEntity(tags = {}) {
  const rawNom = cleanText(tags.name || tags.official_name || "");
  const nomNorm = normalizeKeyPart(rawNom);
  const amenity = cleanText(tags.amenity).toLowerCase();
  const office = cleanText(tags.office).toLowerCase();
  const building = cleanText(tags.building).toLowerCase();

  // Exclure la voirie, les arrêts de transport, le stationnement, etc.
  if (
    tags.highway ||
    tags.railway ||
    tags.public_transport ||
    tags.route ||
    tags.landuse ||
    tags.natural ||
    tags.waterway ||
    tags.leisure ||
    tags.shop ||
    tags.tourism ||
    ["parking", "bus_station", "bicycle_parking", "recycling", "school", "kindergarten", "place_of_worship", "post_office", "police", "toilets"].includes(amenity)
  ) {
    return false;
  }

  // Exclure les libellés qui ne sont pas un bâtiment/accueil de mairie
  if (
    /\b(place|rue|avenue|boulevard|impasse|parking|arret|gare|ecole|salle|gymnase|stade|cimetiere|eglise|monument|poste|commissariat|police|gendarmerie|prefecture|sous prefecture|tribunal|tresorerie)\b/.test(
      nomNorm
    )
  ) {
    return false;
  }

  if (amenity === "townhall") return true;

  // Sinon, exiger explicitement le mot "mairie" dans le nom
  if (!/\bmairie\b/.test(nomNorm)) return false;

  // Vérifier qu'il s'agit bien d'un lieu/bâtiment/bureau ou d'une mairie de secteur/annexe
  return (
    Boolean(office) ||
    Boolean(building) ||
    isSecondaryMairie(rawNom) ||
    nomNorm.startsWith("mairie")
  );
}

async function fetchOsmSecondaryMairies(deptCode, communesBase) {
  const query = `
[out:json][timeout:45];
area["ref:INSEE"="${deptCode}"]["admin_level"="6"]->.dept;
(
  node["amenity"="townhall"](area.dept);
  way["amenity"="townhall"](area.dept);
  relation["amenity"="townhall"](area.dept);
  node["name"~"mairie",i](area.dept);
  way["name"~"mairie",i](area.dept);
  relation["name"~"mairie",i](area.dept);
);
out center tags;
  `.trim();

  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ];

  let elements = [];
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "User-Agent": "ToutPresTerritoire/0.1",
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(35000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      elements = Array.isArray(json.elements) ? json.elements : [];
      if (elements.length > 0) break;
    } catch (err) {
      console.warn(`[Mairies OSM] ${endpoint} : ${err.message}`);
    }
  }

  const out = [];
  for (const el of elements) {
    const tags = el.tags || {};
    if (!isValidOsmMairieEntity(tags)) continue;

    const rawNom = cleanText(tags.name || tags.official_name || "");
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const commune = resolveCommuneFromOsmTags(
      tags,
      lat,
      lon,
      communesBase,
      deptCode
    );
    if (!commune) continue;

    const nom = rawNom || `Mairie - ${commune.nom}`;
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]]
        .filter(Boolean)
        .join(" ")
    );
    const adresse = cleanText(
      [
        rue,
        cleanText(tags["addr:postcode"]) || commune.codePostal,
        cleanText(tags["addr:city"]) || commune.nom,
      ]
        .filter(Boolean)
        .join(" ")
    );

    const secondary =
      isSecondaryMairie(nom) ||
      ["subdistrict", "district", "quarter", "borough"].includes(
        cleanText(tags["townhall:type"]).toLowerCase()
      );

    out.push({
      idService: secondary
        ? `mairie-annexe-${commune.code}-${slugify(nom)}`
        : `mairie-principale-${commune.code}`,
      categorie: "Mairie & démarches",
      nom,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      communeStrict: true,
      telephone: formatPhoneFr(tags.phone || tags["contact:phone"] || ""),
      email: extractEmail(tags.email || tags["contact:email"] || ""),
      siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || ""),
      rattachement: "confirme",
      motifRattachement: secondary
        ? "Mairie annexe / de secteur implantée sur la commune (OpenStreetMap)"
        : "Mairie implantée sur la commune (OpenStreetMap)",
      source: "OpenStreetMap",
      preuves: [
        `Source : OpenStreetMap (${el.type}/${el.id})`,
        `Code INSEE : ${commune.code}`,
      ],
      _secondary: secondary,
    });
  }

  return out;
}

export async function collectMairies(deptCode, communesBase) {
  const byInsee = new Map();
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;
  let count = 0;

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
      if (!isStrictMairieRecord(r)) continue;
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
      const idService = secondary
        ? `mairie-annexe-${insee}-${slugify(nom)}`
        : `mairie-principale-${insee}`;

      const item = {
        idService,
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
        count += 1;
      }
    }

    offset += limit;
  }

  const osmMairies = await fetchOsmSecondaryMairies(deptCode, communesBase);
  for (const osmItem of osmMairies) {
    const insee = osmItem.implantationCommuneInsee;
    const existingList = byInsee.get(insee) || [];
    const hasMainAlready = existingList.some((e) => !isSecondaryMairie(e.nom));

    if (!osmItem._secondary && hasMainAlready) {
      continue;
    }

    const normNew = normalizeKeyPart(osmItem.nom);
    const alreadyExists = existingList.some(
      (e) =>
        e.idService === osmItem.idService ||
        normalizeKeyPart(e.nom) === normNew
    );

    if (!alreadyExists) {
      const cleanItem = { ...osmItem };
      delete cleanItem._secondary;
      existingList.push(cleanItem);
      byInsee.set(insee, existingList);
      count += 1;
    }
  }

  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const aSec = isSecondaryMairie(a.nom) ? 1 : 0;
      const bSec = isSecondaryMairie(b.nom) ? 1 : 0;
      if (aSec !== bSec) return aSec - bSec;
      return a.nom.localeCompare(b.nom, "fr");
    });
  }

  const amiensCount = (byInsee.get("80021") || []).length;
  console.log(
    `[Mairies] ${count} fiches alimentées sur ${byInsee.size} communes (dont ${amiensCount} à Amiens).`
  );
  return byInsee;
}
