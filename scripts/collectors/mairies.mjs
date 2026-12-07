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

function isMairieOrAnnexRecord(record, communeNom = "") {
  const nomNorm = normalizeKeyPart(record?.nom || "");
  const pivotNorm = getPivotString(record);
  const commNorm = normalizeKeyPart(communeNom);

  if (!nomNorm && !pivotNorm) return false;

  // Exclure les équipements qui ne sont pas des lieux d'accueil/démarches de mairie
  if (
    /\b(stade|gymnase|piscine|cimetiere|decheterie|ecole|college|lycee|creche|bibliotheque|mediatheque|musee|theatre)\b/.test(
      nomNorm
    )
  ) {
    return false;
  }

  if (pivotNorm.includes("mairie")) return true;
  if (/\bmairie\b/.test(nomNorm)) return true;
  if (
    commNorm === "amiens" &&
    /\b(secteur|annexe|quartier|accueil municipal|etat civil)\b/.test(nomNorm)
  ) {
    return true;
  }

  return false;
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
      const insee = cleanText(r.code_insee_commune);
      const commune = communesByCode.get(insee);
      if (!commune) continue;
      if (!isMairieOrAnnexRecord(r, commune.nom)) continue;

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
