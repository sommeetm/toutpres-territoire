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

async function fetchSireneSecondaryMairies(deptCode, communesByCode) {
  const queries = [
    "mairie de secteur",
    "mairie secteur",
    "mairie annexe",
    "mairie de quartier",
    "mairie deleguee",
  ];
  const seenSiret = new Set();
  const out = [];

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
        label: `SIRENE Mairies secondaires (${q})`,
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

          const rawLabel = cleanText(
            (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
              etab.nom_commercial ||
              ent.nom_complet ||
              ""
          );
          if (!rawLabel || !isSecondaryMairie(rawLabel)) continue;

          const siret = cleanText(etab.siret || "");
          if (siret && seenSiret.has(siret)) continue;
          if (siret) seenSiret.add(siret);

          const adresse = cleanText(
            etab.adresse ||
              [
                etab.numero_voie,
                etab.type_voie,
                etab.libelle_voie,
                etab.code_postal || commune.codePostal,
                commune.nom,
              ]
                .filter(Boolean)
                .join(" ")
          );

          out.push({
            idService: `mairie-annexe-${insee}-${slugify(rawLabel)}`,
            categorie: "Mairie & démarches",
            nom: rawLabel,
            adresse: adresse || `${commune.codePostal} ${commune.nom}`,
            implantationCommuneInsee: insee,
            implantationCommuneNom: commune.nom,
            communeStrict: true,
            telephone: "",
            email: "",
            siteWeb: "",
            rattachement: "confirme",
            motifRattachement:
              "Mairie annexe / de secteur implantée sur la commune (Répertoire SIRENE)",
            source: "Recherche Entreprises (SIRENE)",
            preuves: [
              "Source : API Recherche Entreprises (SIRENE)",
              `Code INSEE : ${insee}`,
              ...(siret ? [`SIRET : ${siret}`] : []),
            ],
          });
        }
      }
      await sleep(400);
    } catch (err) {
      console.warn(`[Mairies SIRENE] ${q} : ${err.message}`);
    }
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

  const sireneSecondary = await fetchSireneSecondaryMairies(
    deptCode,
    communesByCode
  );
  for (const secItem of sireneSecondary) {
    const insee = secItem.implantationCommuneInsee;
    const existingList = byInsee.get(insee) || [];
    const mainMairie = existingList.find((e) => !isSecondaryMairie(e.nom));
    if (!secItem.siteWeb && mainMairie?.siteWeb) {
      secItem.siteWeb = mainMairie.siteWeb;
    }

    const normNew = normalizeKeyPart(secItem.nom);
    const alreadyExists = existingList.some(
      (e) =>
        e.idService === secItem.idService ||
        normalizeKeyPart(e.nom) === normNew
    );

    if (!alreadyExists) {
      existingList.push(secItem);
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
