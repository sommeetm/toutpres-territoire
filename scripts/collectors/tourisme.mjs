// collectors/tourisme.mjs : DATAtourisme + Atout France + OpenStreetMap
import { cleanText, extractEmail, extractSiteWeb, formatPhoneFr, slugify } from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";
import { norm, km, getText, getJson, parseCsv } from "./culture.mjs";

const LABEL = "Tourisme";
const TODAY = new Date().toISOString().slice(0, 10);
const MIN_DIRECT = 60;
// [nombre maximal par commune, rayon en km]
const QUOTAS = {
  office: [2, 45], maison_tourisme: [1, 45], nature: [2, 40],
  hebergement: [3, 25], camping: [2, 35],
};
const ATOUT = "https://data.classement.atout-france.fr/static/exportHebergementsClasses/hebergements_classes.csv";
const DT_PAGE = "https://www.data.gouv.fr/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques";

// classes = types DATAtourisme / OSM / Atout France ; le nom l'emporte pour les 3 premières familles
function famille(nom, classes = "") {
  const n = norm(nom);
  if (/\bmaison du tourisme\b/.test(n)) return "maison_tourisme";
  if (/\b(office (de |du )?tourisme|bureau d (information touristique|accueil touristique))\b/.test(n) ||
      /TouristInformationCenter|LocalTouristOffice/.test(classes)) return "office";
  if (/\b(maison de (la )?(nature|baie|reserve)|reserve naturelle|parc (naturel )?ornithologique|centre d interpretation.*(nature|baie|marais))\b/.test(n)) return "nature";
  if (/\b(Camping|CampingAndCaravanning|camp_site)\b|\bCAMPING\b/.test(classes)) return "camping";
  if (/\b(Guesthouse|SelfCateringAccommodation|RentalAccommodation|Hotel|guest_house|chalet|apartment|hotel)\b|HÔTEL/.test(classes)) return "hebergement";
  return null;
}

function detectSousType(nom, classes = "") {
  const combined = `${norm(nom)} ${norm(classes)}`;
  if (/\bmaison du tourisme\b/.test(combined)) return "Maison du tourisme";
  if (
    /\b(office (de |du )?tourisme|bureau d (information|accueil) touristique)\b/.test(combined) ||
    /touristinformationcenter|localtouristoffice/.test(norm(classes))
  ) {
    return "Office de tourisme";
  }
  if (
    /\b(maison de (la )?(nature|baie|reserve)|reserve naturelle|parc.*ornithologique)\b/.test(combined) ||
    /nature_reserve/.test(norm(classes))
  ) {
    return "Espace nature";
  }
  if (/\bcamping\b|camp_site/.test(combined)) return "Camping";
  if (/\b(chambres? d hotes?|guesthouse|guest_house)\b/.test(combined)) return "Chambres d'hôtes";
  if (/\b(gite|meuble|selfcatering|rentalaccommodation|chalet|apartment)\b/.test(combined)) {
    return "Gîte / Meublé";
  }
  if (/\b(hotel|hotellerie)\b/.test(combined)) return "Hôtel";
  return null;
}

const nomCommune = (s) =>
  norm(s).replace(/\bst\b/g, "saint").replace(/\bste\b/g, "sainte").replace(/ cedex.*$/, "");
const num = (v) => (String(v ?? "").trim() && Number.isFinite(Number(v)) ? Number(v) : null);

async function fromDatatourisme(dept) {
  const meta = await getJson("https://www.data.gouv.fr/api/1/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques/");
  const url = meta.resources?.find((r) => r.title === "datatourisme-reg-hdf.csv")?.url;
  if (!url) throw new Error("fichier datatourisme-reg-hdf.csv introuvable");
  const rows = parseCsv(await getText(url, { timeoutMs: 240000 }));
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    nom: col(/^nom/), types: col(/categorie/), lat: col(/^latitude/), lon: col(/^longitude/),
    adresse: col(/^adresse/), lieu: col(/code_postal/), contacts: col(/contact/),
  };
  if (!c.nom || !c.types || !c.lieu) throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  return rows.flatMap((r) => {
    const [codePostal = "", ville = ""] = (r[c.lieu] || "").split("#");
    if (!codePostal.startsWith(dept)) return [];
    const contacts = r[c.contacts] || "";
    return [{
      nom: cleanText(r[c.nom]), classes: r[c.types], codePostal, ville,
      adresse: cleanText((r[c.adresse] || "").replace(/<>|\||#/g, " ")),
      latitude: num(r[c.lat]), longitude: num(r[c.lon]),
      telephone: contacts.match(/(\+33|\b0)[\d .]{8,}\d/)?.[0],
      email: contacts.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0],
      siteWeb: contacts.match(/https?:\/\/[^\s#|<>]+/)?.[0],
      source: "datatourisme", url: DT_PAGE,
    }];
  });
}

async function fromAtout(dept) {
  let text = await getText(ATOUT);
  if (text.includes("\uFFFD")) {
    const res = await fetch(ATOUT, { signal: AbortSignal.timeout(60000) });
    text = new TextDecoder("latin1").decode(await res.arrayBuffer());
  }
  const rows = parseCsv(text);
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    type: col(/typologie/), nom: col(/nom_commercial/), adresse: col(/^adresse/),
    cp: col(/code_postal/), ville: col(/^commune/), site: col(/site/),
  };
  if (!c.type || !c.nom || !c.cp) throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  return rows
    .filter((r) => r[c.cp].startsWith(dept) && /CAMPING|HÔTEL/.test(r[c.type]))
    .map((r) => ({
      nom: cleanText(r[c.nom]), classes: r[c.type], codePostal: r[c.cp], ville: r[c.ville],
      adresse: cleanText(r[c.adresse]), siteWeb: r[c.site] === "-" ? null : r[c.site],
      source: "atout_france", url: "https://www.data.gouv.fr/datasets/hebergements-touristiques-classes-en-france",
    }));
}

async function fromOsm(dept) {
  const query = `[out:json][timeout:90];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${dept}"]->.d;(nwr["tourism"="information"]["information"~"^(office|visitor_centre)$"](area.d);nwr["tourism"~"^(camp_site|hotel|guest_house|chalet|apartment)$"]["name"](area.d);nwr["leisure"="nature_reserve"]["name"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();
  let json, last;
  for (const url of ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]) {
    try { json = await getJson(url, { body, retries: 1, timeoutMs: 100000 }); break; }
    catch (err) { last = err; }
  }
  if (!json) throw last;
  return (json.elements || []).flatMap((el) => {
    const t = el.tags || {};
    if (!t.name || ["private", "no"].includes(t.access)) return [];
    return [{
      nom: cleanText(t.name),
      classes: t.information === "office" ? "TouristInformationCenter" : t.tourism || "",
      adresse: cleanText([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
      latitude: el.lat ?? el.center?.lat, longitude: el.lon ?? el.center?.lon,
      telephone: t.phone || t["contact:phone"],
      email: t.email || t["contact:email"],
      siteWeb: t.website || t["contact:website"],
      horairesTexte: t.opening_hours, osmId: `${el.type}/${el.id}`,
      source: "openstreetmap", url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    }];
  });
}

const coeur = (s) =>
  norm(s).replace(/\b(le|la|les|l|de|du|des|d|hotel|camping|gite|chambres?|hotes?)\b/g, " ").replace(/\s+/g, " ").trim();

export async function collectTourisme(deptCode, communesBase) {
  const dept = cleanText(deptCode);
  const parCode = new Map(communesBase.map((c) => [c.code, c]));
  const parNom = new Map(communesBase.map((c) => [nomCommune(c.nom), c]));

  const raw = [];
  for (const [name, fn] of [["DATAtourisme", fromDatatourisme], ["Atout France", fromAtout], ["OpenStreetMap", fromOsm]]) {
    try {
      const rows = (await fn(dept)).filter((r) => r.nom && famille(r.nom, r.classes));
      console.log(`[${LABEL}] ${name} : ${rows.length} lieux retenus`);
      raw.push(...rows);
    } catch (err) {
      console.warn(`[${LABEL}] ${name} indisponible : ${err.message}`);
    }
  }

  const direct = [];
  for (const r of raw) {
    const fam = famille(r.nom, r.classes);
    const sType = detectSousType(r.nom, r.classes);
    let commune = r.ville && parNom.get(nomCommune(r.ville));
    if (!commune && Number.isFinite(r.latitude)) {
      try {
        const found = await getJson(`https://geo.api.gouv.fr/communes?lat=${r.latitude}&lon=${r.longitude}&fields=code`);
        commune = parCode.get(found[0]?.code);
      } catch {}
    }
    if (!commune) continue;

    let { adresse, codePostal, latitude, longitude } = r;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      try {
        const ban = await geocodeAndVerifyCommune({
          adresse: adresse || commune.nom, codeInsee: commune.code,
          codePostalFallback: codePostal || commune.codePostal,
        });
        codePostal = ban.codePostal || codePostal;
        latitude = ban.latitude;
        longitude = ban.longitude;
      } catch {}
      latitude = Number.isFinite(latitude) ? latitude : commune.lat;
      longitude = Number.isFinite(longitude) ? longitude : commune.lon;
    }
    codePostal ||= commune.codePostal || "";
    const rue = cleanText((adresse || "").split(codePostal || "§")[0]).replace(/[ ,]+$/, "");
    const adresseComplete = [rue, `${codePostal} ${commune.nom}`.trim()].filter(Boolean).join(", ");

    const infos = {
      sousType: sType,
      telephone: formatPhoneFr(r.telephone || "") || null,
      email: extractEmail(r.email || "") || null,
      siteWeb: extractSiteWeb(r.siteWeb || "") || null,
      horairesTexte: r.horairesTexte || null,
      osmId: r.osmId || null,
    };
    const src = { type: r.source, url: r.url, dateCollecte: TODAY };
    const nom = coeur(r.nom);
    const twin = direct.find((d) => {
      if (d.famille !== fam || d.codeInsee !== commune.code) return false;
      const autre = coeur(d.nom);
      const proches = km(d.latitude, d.longitude, latitude, longitude) < 0.25;
      return (nom && nom === autre) ||
        (proches && (fam === "office" || (nom && autre && (nom.includes(autre) || autre.includes(nom)))));
    });
    if (twin) {
      if (r.nom.length > twin.nom.length) twin.nom = r.nom;
      for (const [k, v] of Object.entries(infos)) twin[k] ||= v;
      if (rue && twin.adresse.startsWith(twin.codePostal)) twin.adresse = adresseComplete;
      if (!twin.sources.some((s) => s.type === src.type)) twin.sources.push(src);
      continue;
    }

    const id = `tourisme-${commune.code}-${slugify(r.nom)}-${direct.length}`;
    direct.push({
      id, idService: id, categorie: LABEL, categorieAffichage: LABEL,
      type: fam, famille: fam, sousType: sType, nom: r.nom,
      commune: commune.nom, codeInsee: commune.code, codePostal, adresse: adresseComplete,
      implantationCommuneInsee: commune.code, implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true, distanceKm: 0, gestionnaire: null,
      ...infos, horaires: [], latitude, longitude, siret: null,
      statutVerification: r.source === "openstreetmap" ? "a_verifier" : "confirme",
      rattachement: "confirme", motifRattachement: "Lieu implanté dans la commune",
      source: { type: r.source, url: r.url }, sources: [src],
      dateCollecte: TODAY, preuves: [`Code INSEE : ${commune.code}`],
    });
  }

  if (direct.length < MIN_DIRECT) {
    throw new Error(`[${LABEL}] collecte dégradée : ${direct.length} lieux directs (< ${MIN_DIRECT})`);
  }

  const byInsee = new Map();
  for (const commune of communesBase) {
    const count = {};
    const list = direct
      .map((d) => ({ d, local: d.codeInsee === commune.code,
        dist: d.codeInsee === commune.code ? 0 : km(commune.lat, commune.lon, d.latitude, d.longitude) }))
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ d, dist, local }) => {
        const [max, rayon] = QUOTAS[d.famille];
        // Les lieux de la commune sont tous conservés
        if (!local && ((count[d.famille] || 0) >= max || dist > rayon)) return [];
        count[d.famille] = (count[d.famille] || 0) + 1;
        if (local) return [d];
        const epci = Boolean(commune.epciCode) && commune.epciCode === d.epciCode;
        const distanceKm = Math.round(dist * 10) / 10;
        const id = `tourisme-prox-${commune.code}-${d.id.slice(9)}`;
        const motif = `${epci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`;
        return [{ ...d, id, idService: id, commune: commune.nom, codeInsee: commune.code,
          communeStrict: false, distanceKm, rattachement: epci ? "epci" : "proximite",
          motifRattachement: motif, preuves: [motif] }];
      });
    if (list.length) byInsee.set(commune.code, list);
  }

  const parFamille = direct.reduce((a, d) => ({ ...a, [d.famille]: (a[d.famille] || 0) + 1 }), {});
  console.log(`[${LABEL}] ${direct.length} lieux directs, ${byInsee.size} communes couvertes`, parFamille);
  return byInsee;
}
