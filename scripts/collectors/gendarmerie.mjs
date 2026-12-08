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

    const nom = cleanText(raw.nom || "") || `Brigade de gendarmerie - ${communeSite.nom}`;
    const normNom = normalizeKeyPart(nom);
    const isAdminOnly =
      normNom.includes("groupement de gendarmerie") ||
      normNom.includes("compagnie de gendarmerie") ||
      normNom.includes("escadron");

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

    normalizedUnits.push({
      spId: cleanText(raw.id || ""),
      nom,
      isAdminOnly,
      communeSite,
      epciCode,
      epciNom,
      codePostal: cp,
      adresse: adresseFinale,
      telephone: formatPhoneFr(raw.telephone || "") || null,
      siteWeb: cleanText(raw.url_service_public || raw.site_web || "") || null,
      horaires,
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
    });
  }

  const brigades = normalizedUnits.filter((u) => !u.isAdminOnly);
  const byInsee = new Map();
  let totalFiches = 0;

  for (const commune of communesBase) {
    const epciCode = commune.epciCode || commune.epci?.code || null;

    // 1. Unités implantées directement sur la commune
    const onCommune = normalizedUnits.filter(
      (u) => u.communeSite.code === commune.code
    );

    let selected = [...onCommune];

    // 2. Si pas de brigade locale, rattacher les brigades les plus proches (EPCI ou < 20 km)
    if (selected.filter((u) => !u.isAdminOnly).length === 0 && brigades.length > 0) {
      const ranked = brigades
        .map((u) => ({
          unit: u,
          sameEpci: Boolean(epciCode && u.epciCode === epciCode),
          dist: distanceKm(commune.lat, commune.lon, u.latitude, u.longitude),
        }))
        .filter((x) => x.sameEpci || x.dist <= 20)
        .sort((a, b) => {
          if (Math.abs(a.dist - b.dist) > 1.5) return a.dist - b.dist;
          if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
          return a.dist - b.dist;
        });

      const nearest = ranked.slice(0, 2).map((x) => x.unit);
      for (const u of nearest) {
        if (!selected.includes(u)) selected.push(u);
      }
    }

    if (selected.length === 0) continue;

    selected.sort(
      (a, b) =>
        distanceKm(commune.lat, commune.lon, a.latitude, a.longitude) -
        distanceKm(commune.lat, commune.lon, b.latitude, b.longitude)
    );

    const fichesCommune = selected.map((unit) => {
      const id = unit.spId
        ? `sp-gendarmerie-${unit.spId}-${commune.code}`
        : `sp-gendarmerie-${slugify(unit.nom)}-${commune.code}`;
      const isLocal = unit.communeSite.code === commune.code;

      return {
        id,
        idService: unit.spId ? `sp:${unit.spId}` : id,
        categorie: "Gendarmerie & police",
        categorieAffichage: "Gendarmerie & police",
        type: "gendarmerie",
        nom: unit.nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: unit.codePostal,
        adresse: unit.adresse,
        implantationCommuneInsee: unit.communeSite.code,
        implantationCommuneNom: unit.communeSite.nom,
        communeStrict: isLocal,
        gestionnaire: "Gendarmerie nationale",
        telephone: unit.telephone,
        email: null,
        siteWeb: unit.siteWeb,
        horaires: unit.horaires,
        latitude: unit.latitude,
        longitude: unit.longitude,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: isLocal ? "confirme" : "epci",
        motifRattachement: isLocal
          ? `Brigade implantée sur ${commune.nom} (Annuaire Service Public)`
          : `Brigade de proximité implantée à ${unit.communeSite.nom}`,
        source: {
          type: "service_public",
          url:
            unit.siteWeb ||
            "https://lannuaire.service-public.fr/",
        },
        sources: [
          {
            type: "service_public",
            url:
              unit.siteWeb ||
              "https://lannuaire.service-public.fr/",
            ...(unit.spId ? { id: unit.spId } : {}),
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire officiel du Service Public (DILA)",
          `Commune d'implantation : ${unit.communeSite.nom} (${unit.communeSite.code})`,
        ],
      };
    });

    byInsee.set(commune.code, fichesCommune);
    totalFiches += fichesCommune.length;
  }

  console.log(
    `[Gendarmerie] ${normalizedUnits.length} unités dans le ${deptCode}, ${totalFiches} rattachements publiés sur ${byInsee.size} communes.`
  );

  return byInsee;
}
