import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const RAW_GENDARMERIE_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "gendarmerie-somme-raw.json"
);

const MAX_NEARBY_RADIUS_KM = 30;
const MAX_NEARBY_UNITS_PER_COMMUNE = 4;

const JOURS_ORDER = [
  "Lundi",
  "Mardi",
  "Mercredi",
  "Jeudi",
  "Vendredi",
  "Samedi",
  "Dimanche",
];

function distanceKm(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Infinity;
  }
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatPlagesOuverture(plages) {
  if (!Array.isArray(plages) || plages.length === 0) return [];
  const lines = [];

  for (const p of plages) {
    if (!p || typeof p !== "object") continue;
    const jDebut = cleanText(p.nom_jour_debut || "");
    const jFin = cleanText(p.nom_jour_fin || "");
    const h1d = cleanText(p.valeur_heure_debut_1 || "").slice(0, 5);
    const h1f = cleanText(p.valeur_heure_fin_1 || "").slice(0, 5);
    const h2d = cleanText(p.valeur_heure_debut_2 || "").slice(0, 5);
    const h2f = cleanText(p.valeur_heure_fin_2 || "").slice(0, 5);

    const creneaux = [];
    if (h1d && h1f) creneaux.push(`${h1d} - ${h1f}`);
    if (h2d && h2f) creneaux.push(`${h2d} - ${h2f}`);
    if (!jDebut || creneaux.length === 0) continue;

    const jourLabel = jFin && jFin !== jDebut ? `${jDebut} au ${jFin}` : jDebut;
    lines.push(`${jourLabel} : ${creneaux.join(" / ")}`);
  }

  return lines.sort((a, b) => {
    const idxA = JOURS_ORDER.findIndex((j) => a.startsWith(j));
    const idxB = JOURS_ORDER.findIndex((j) => b.startsWith(j));
    return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
  });
}

async function readPreExtractedGendarmerie() {
  try {
    const raw = await fs.readFile(RAW_GENDARMERIE_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.gendarmerie) ? parsed.gendarmerie : [];
  } catch {
    return [];
  }
}

export async function collectGendarmerie(deptCode, communesBase) {
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const rawUnits = await readPreExtractedGendarmerie();
  const normalizedUnits = [];

  for (const raw of rawUnits) {
    const inseeSite = cleanText(raw.code_insee || "");
    const communeSite =
      communesByCode.get(inseeSite) ||
      communesBase.find(
        (c) => normalizeKeyPart(c.nom) === normalizeKeyPart(raw.commune || "")
      );
    if (!communeSite) continue;

    const nom =
      cleanText(raw.nom || "") || `Brigade de gendarmerie - ${communeSite.nom}`;
    const normNom = normalizeKeyPart(nom);
    const unitType =
      cleanText(raw.type_unite || "") ||
      (normNom.includes("police municipale")
        ? "police_municipale"
        : normNom.includes("commissariat") || normNom.includes("police")
          ? "police_nationale"
          : "gendarmerie");

    const isPoliceMunicipale = unitType === "police_municipale";
    const isAdminOnly =
      !isPoliceMunicipale &&
      (normNom.includes("groupement de gendarmerie") ||
        normNom.includes("compagnie de gendarmerie") ||
        normNom.includes("escadron") ||
        normNom.includes("direction departementale"));

    const cp = cleanText(raw.code_postal || "") || communeSite.codePostal;
    const voie = cleanText(raw.voie || "");
    const adresseInitiale = cleanText(
      [voie, cp, communeSite.nom].filter(Boolean).join(", ")
    );

    let lat = typeof raw.latitude === "number" ? raw.latitude : null;
    let lon = typeof raw.longitude === "number" ? raw.longitude : null;
    let adresseFinale = adresseInitiale || `${cp} ${communeSite.nom}`;

    if (voie) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: adresseFinale,
          codeInsee: communeSite.code,
          codePostalFallback: cp,
        });
        if (
          banCheck.adresseNormalisee &&
          (!banCheck.codeInsee || banCheck.codeInsee === communeSite.code)
        ) {
          adresseFinale = banCheck.adresseNormalisee;
        }
        if (lat === null && typeof banCheck.latitude === "number") {
          lat = banCheck.latitude;
        }
        if (lon === null && typeof banCheck.longitude === "number") {
          lon = banCheck.longitude;
        }
      } catch {
        // Conserver adresse et coordonnées Service-Public
      }
    }

    const horaires = formatPlagesOuverture(raw.plages_ouverture);
    const epciCode = communeSite.epciCode || communeSite.epci?.code || null;
    const epciNom = communeSite.epciNom || communeSite.epci?.nom || null;

    const gestionnaire = isPoliceMunicipale
      ? `Commune de ${communeSite.nom}`
      : unitType === "police_nationale"
        ? "Police nationale"
        : "Gendarmerie nationale";

    normalizedUnits.push({
      spId: cleanText(raw.id || ""),
      unitType,
      nom,
      isPoliceMunicipale,
      isAdminOnly,
      communeSite,
      epciCode,
      epciNom,
      codePostal: cp,
      adresse: adresseFinale,
      telephone: formatPhoneFr(raw.telephone || "") || null,
      siteWeb: cleanText(raw.url_service_public || raw.site_web || "") || null,
      horaires,
      gestionnaire,
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
    });
  }

  // Unités territoriales pouvant desservir les communes voisines (hors police municipale et états-majors)
  const territorialUnits = normalizedUnits.filter(
    (u) => !u.isAdminOnly && !u.isPoliceMunicipale
  );

  const byInsee = new Map();
  let totalFiches = 0;

  for (const commune of communesBase) {
    const epciCode = commune.epciCode || commune.epci?.code || null;

    // 1. Toutes les unités implantées directement sur la commune (gendarmerie, police nationale, police municipale)
    const onCommune = normalizedUnits
      .filter((u) => u.communeSite.code === commune.code)
      .map((unit) => ({
        unit,
        dist: 0,
        isLocal: true,
      }));

    const selected = [...onCommune];
    const selectedKeys = new Set(
      onCommune.map((x) => `${x.unit.spId || slugify(x.unit.nom)}|${x.unit.communeSite.code}`)
    );

    // 2. Rattacher les unités territoriales voisines dans un rayon de 30 km (ou même EPCI)
    if (territorialUnits.length > 0) {
      const ranked = territorialUnits
        .filter((u) => u.communeSite.code !== commune.code)
        .map((u) => ({
          unit: u,
          sameEpci: Boolean(epciCode && u.epciCode === epciCode),
          dist: distanceKm(commune.lat, commune.lon, u.latitude, u.longitude),
        }))
        .filter(
          (x) =>
            Number.isFinite(x.dist) &&
            (x.dist <= MAX_NEARBY_RADIUS_KM || x.sameEpci)
        )
        .sort((a, b) => {
          if (Math.abs(a.dist - b.dist) > 1.5) return a.dist - b.dist;
          if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
          return a.dist - b.dist;
        })
        .slice(0, MAX_NEARBY_UNITS_PER_COMMUNE);

      for (const entry of ranked) {
        const key = `${entry.unit.spId || slugify(entry.unit.nom)}|${entry.unit.communeSite.code}`;
        if (!selectedKeys.has(key)) {
          selectedKeys.add(key);
          selected.push({
            unit: entry.unit,
            dist: entry.dist,
            isLocal: false,
          });
        }
      }
    }

    if (selected.length === 0) continue;

    selected.sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.dist - b.dist;
    });

    const fichesCommune = selected.map(({ unit, dist, isLocal }) => {
      const slug = unit.spId || slugify(unit.nom);
      const roundedDist = isLocal ? 0 : Math.round(dist * 10) / 10;
      const id = isLocal
        ? `sp-securite-${slug}-${commune.code}`
        : `sp-securite-prox-${commune.code}-${slug}-${unit.communeSite.code}`;
      const sameEpci =
        !isLocal && Boolean(epciCode && unit.epciCode === epciCode);

      return {
        id,
        idService: isLocal ? (unit.spId ? `sp:${unit.spId}` : id) : id,
        categorie: "Police & Gendarmerie",
        categorieAffichage: "Police & Gendarmerie",
        type: unit.unitType,
        nom: unit.nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: unit.codePostal,
        adresse: unit.adresse,
        implantationCommuneInsee: unit.communeSite.code,
        implantationCommuneNom: unit.communeSite.nom,
        communeStrict: isLocal || unit.isPoliceMunicipale,
        distanceKm: roundedDist,
        gestionnaire: unit.gestionnaire,
        telephone: unit.telephone,
        email: null,
        siteWeb: unit.siteWeb,
        horaires: unit.horaires,
        latitude: unit.latitude,
        longitude: unit.longitude,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: isLocal ? "confirme" : sameEpci ? "epci" : "proximite",
        motifRattachement: isLocal
          ? `Unité implantée sur ${commune.nom} (Annuaire Service Public)`
          : `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${unit.communeSite.nom} (${roundedDist} km)`,
        source: {
          type: "service_public",
          url: unit.siteWeb || "https://lannuaire.service-public.fr/",
        },
        sources: [
          {
            type: "service_public",
            url: unit.siteWeb || "https://lannuaire.service-public.fr/",
            ...(unit.spId ? { id: unit.spId } : {}),
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire officiel du Service Public (DILA)",
          `Commune d'implantation : ${unit.communeSite.nom} (${unit.communeSite.code})`,
          ...(isLocal
            ? []
            : [
                `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${unit.communeSite.nom} (${roundedDist} km)`,
              ]),
        ],
      };
    });

    byInsee.set(commune.code, fichesCommune);
    totalFiches += fichesCommune.length;
  }

  console.log(
    `[Police & Gendarmerie] ${normalizedUnits.length} unités dans le ${deptCode}, ${totalFiches} rattachements publiés sur ${byInsee.size} communes.`
  );

  return byInsee;
}
