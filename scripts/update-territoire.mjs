import fs from "node:fs/promises";
import path from "node:path";

const OUTPUT_PATH = path.join(process.cwd(), "public", "data", "territoire-somme.json");

// Déchetteries de référence dans la Somme (80) rattachées par code INSEE
// (les horaires ne sont ajoutés que s'ils proviennent d'une source renseignée)
const DECHETERIES_SOMME = [
  {
    insee: "80021",
    nom: "Déchèterie d'Amiens Nord",
    adresse: "Rue de l'Île Mystérieuse, 80000 Amiens",
    telephone: "",
    siteWeb: "https://www.amiens.fr",
  },
  {
    insee: "80021",
    nom: "Déchèterie d'Amiens Sud",
    adresse: "Chemin des Glaisières, 80090 Amiens",
    telephone: "",
    siteWeb: "https://www.amiens.fr",
  },
  {
    insee: "80021",
    nom: "Déchèterie d'Amiens Ouest",
    adresse: "Route de Rouen, 80000 Amiens",
    telephone: "",
    siteWeb: "https://www.amiens.fr",
  },
  {
    insee: "80165",
    nom: "Déchèterie d'Amiens Est (Camon)",
    adresse: "80450 Camon",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80001",
    nom: "Déchèterie d'Abbeville",
    adresse: "80100 Abbeville",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80016",
    nom: "Déchèterie d'Albert",
    adresse: "80300 Albert",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80620",
    nom: "Déchèterie de Péronne",
    adresse: "80200 Péronne",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80253",
    nom: "Déchèterie de Doullens",
    adresse: "80600 Doullens",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80561",
    nom: "Déchèterie de Montdidier",
    adresse: "80500 Montdidier",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80685",
    nom: "Déchèterie de Roye",
    adresse: "80700 Roye",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80410",
    nom: "Déchèterie de Ham",
    adresse: "Rue Rimbaud – ZI Saint-Sulpice, 80400 Ham",
    telephone: "",
    siteWeb: "https://estdelasomme.fr/les-decheteries/",
  },
  {
    insee: "80589",
    nom: "Déchèterie de Nesle",
    adresse: "ZAC du Pays Neslois, Route de Rouy-le-Petit, 80190 Nesle",
    telephone: "",
    siteWeb: "https://estdelasomme.fr/les-decheteries/",
  },
  {
    insee: "80211",
    nom: "Déchèterie de Corbie",
    adresse: "80800 Corbie",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80688",
    nom: "Déchèterie de Rue",
    adresse: "80120 Rue",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80721",
    nom: "Déchèterie de Saint-Valery-sur-Somme",
    adresse: "80230 Saint-Valery-sur-Somme",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80311",
    nom: "Déchèterie de Feuquières-en-Vimeu",
    adresse: "80210 Feuquières-en-Vimeu",
    telephone: "",
    siteWeb: "",
  },
  {
    insee: "80820",
    nom: "Déchèterie de Villers-Bretonneux",
    adresse: "80800 Villers-Bretonneux",
    telephone: "",
    siteWeb: "",
  },
];

function slugify(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeKeyPart(val) {
  return String(val || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function formatPhoneFr(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  let national = digits;
  if (digits.startsWith("33") && digits.length === 11) {
    national = "0" + digits.slice(2);
  }
  if (national.length === 10) {
    return national.match(/.{1,2}/g).join(" ");
  }
  return String(raw).replace(/\s+/g, " ").trim();
}

function getSecteurFromCoords(lat, lon) {
  if (lon < 1.75 && lat > 50.08) return "Baie de Somme & Marquenterre";
  if (lon < 1.78 && lat <= 50.08) return "Vimeu & Côte Picarde";
  if (lon < 2.08 && lat >= 49.98) return "Ponthieu – Abbevillois";
  if (lat >= 50.08 && lon >= 2.08 && lon < 2.55) return "Doullennais & Val de Nièvre";
  if (lat >= 49.93 && lon >= 2.52 && lon < 2.82) return "Pays du Coquelicot (Albert)";
  if (lon >= 2.82 && lat >= 49.82) return "Haute Somme (Péronne – Ham)";
  if (lon >= 2.42 && lat < 49.82) return "Santerre (Roye – Montdidier)";
  return "Amiénois & Vallée de la Somme";
}

function normalizeServiceCategory(pivot, nom = "") {
  const p = `${pivot || ""} ${nom || ""}`.toLowerCase();
  if (p.includes("decheter") || p.includes("déchèter")) return "Déchèterie";
  if (p.includes("mairie")) return "Mairie & démarches";
  if (p.includes("france_services") || p.includes("france services") || p.includes("msap")) {
    return "France Services";
  }
  if (p.includes("gendarmerie") || p.includes("commissariat") || p.includes("police")) {
    return "Gendarmerie & police";
  }
  if (p.includes("poste") || p.includes("courrier")) return "La Poste";
  if (
    p.includes("hopital") ||
    p.includes("hôpital") ||
    p.includes("clinique") ||
    p.includes("sante") ||
    p.includes("santé") ||
    p.includes("urgence")
  ) {
    return "Santé & urgences";
  }
  if (p.includes("office_tourisme") || p.includes("syndicat_initiative")) {
    return "Tourisme & accueil";
  }
  if (p.includes("bibliotheque") || p.includes("mediatheque")) {
    return "Bibliothèque & culture";
  }
  return "Service public";
}

function extractHoraires(raw) {
  if (!raw) return [];

  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return trimmed
        .split(/\n|;|\|/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
    }
  }

  const lines = [];

  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const clean = entry.replace(/\s+/g, " ").trim();
      if (clean) lines.push(clean);
      return;
    }
    if (typeof entry === "object") {
      const jourDebut = entry.jour_debut || entry.nom_jour || entry.jour || entry.day || "";
      const jourFin = entry.jour_fin && entry.jour_fin !== jourDebut ? `au ${entry.jour_fin}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1 =
        entry.heures ||
        entry.horaires ||
        [
          entry.valeur_heure_debut_1 && entry.valeur_heure_fin_1
            ? `${entry.valeur_heure_debut_1} - ${entry.valeur_heure_fin_1}`
            : entry.debut_1 && entry.fin_1
              ? `${entry.debut_1} - ${entry.fin_1}`
              : "",
          entry.valeur_heure_debut_2 && entry.valeur_heure_fin_2
            ? `${entry.valeur_heure_debut_2} - ${entry.valeur_heure_fin_2}`
            : entry.debut_2 && entry.fin_2
              ? `${entry.debut_2} - ${entry.fin_2}`
              : "",
        ]
          .filter(Boolean)
          .join(" / ");

      const txt = [jour, h1].filter(Boolean).join(" : ").replace(/\s+/g, " ").trim();
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      pushEntry(item);
    }
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 10);
}

function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    try {
      const parsed = JSON.parse(trimmed);
      return extractSiteWeb(parsed);
    } catch {
      return "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const candidate = extractSiteWeb(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof raw === "object" && typeof raw.valeur === "string") {
    const val = raw.valeur.trim();
    return val.startsWith("http://") || val.startsWith("https://") ? val : "";
  }
  return "";
}

function cleanServicesList(services) {
  const seen = new Set();
  const out = [];

  for (const s of services || []) {
    if (!s || typeof s !== "object") continue;
    const categorie = String(s.categorie || "Service public").replace(/\s+/g, " ").trim();
    const nom = String(s.nom || "Service public").replace(/\s+/g, " ").trim();
    const adresse = String(s.adresse || "").replace(/\s+/g, " ").trim();
    const telephone = formatPhoneFr(s.telephone);
    const siteWeb = String(s.siteWeb || "").trim();
    const horaires = Array.isArray(s.horaires)
      ? s.horaires.map((h) => String(h || "").replace(/\s+/g, " ").trim()).filter(Boolean)
      : [];

    const key = `${normalizeKeyPart(categorie)}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const item = { categorie, nom, adresse, telephone, siteWeb };
    if (horaires.length > 0) {
      item.horaires = horaires;
    }
    out.push(item);
  }

  return out;
}

async function fetchCommunes80() {
  const url =
    "https://geo.api.gouv.fr/departements/80/communes?fields=nom,code,codesPostaux,population,centre&format=json";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Erreur geo.api.gouv.fr: ${res.status}`);
  return res.json();
}

async function fetchServicesPublics80() {
  const servicesByInsee = new Map();
  let servicesWithHoraires = 0;
  const limit = 100;
  let offset = 0;
  let total = Infinity;

  while (offset < total && offset < 4000) {
    const where = encodeURIComponent('startswith(code_insee_commune, "80")');
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`Annuaire service-public HTTP ${res.status} à offset=${offset}`);
      break;
    }
    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const insee = r.code_insee_commune;
      if (!insee) continue;

      let adresseTexte = "";
      try {
        const adresses = typeof r.adresse === "string" ? JSON.parse(r.adresse) : r.adresse;
        const a = Array.isArray(adresses) ? adresses[0] : null;
        if (a) {
          adresseTexte = [a.numero_voie, a.complement1, a.code_postal, a.nom_commune]
            .filter(Boolean)
            .join(" ");
        }
      } catch {
        adresseTexte = "";
      }

      let telephone = "";
      try {
        const tels = typeof r.telephone === "string" ? JSON.parse(r.telephone) : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = tels[0].valeur;
        }
      } catch {
        telephone = "";
      }

      let pivotType = "";
      try {
        const pivots = typeof r.pivot === "string" ? JSON.parse(r.pivot) : r.pivot;
        if (Array.isArray(pivots) && pivots[0]?.type_service_local) {
          pivotType = pivots[0].type_service_local;
        } else if (pivots && typeof pivots === "object" && pivots.type_service_local) {
          pivotType = pivots.type_service_local;
        }
      } catch {
        pivotType = "";
      }

      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      if (horaires.length > 0) servicesWithHoraires++;

      const item = {
        categorie: normalizeServiceCategory(pivotType, r.nom),
        nom: r.nom || "Service public",
        adresse: adresseTexte,
        telephone,
        siteWeb: extractSiteWeb(r.site_internet),
        horaires,
      };

      if (!servicesByInsee.has(insee)) servicesByInsee.set(insee, []);
      servicesByInsee.get(insee).push(item);
    }

    offset += limit;
  }

  console.log(
    `Services publics récupérés pour ${servicesByInsee.size} communes (dont ${servicesWithHoraires} avec horaires).`
  );
  return servicesByInsee;
}

function getDecheteriesByInsee() {
  const map = new Map();
  for (const d of DECHETERIES_SOMME) {
    if (!map.has(d.insee)) map.set(d.insee, []);
    map.get(d.insee).push({
      categorie: "Déchèterie",
      nom: d.nom,
      adresse: d.adresse,
      telephone: d.telephone || "",
      siteWeb: d.siteWeb || "",
      horaires: d.horaires || [],
    });
  }
  console.log(`Déchèteries ajoutées : ${DECHETERIES_SOMME.length} sur ${map.size} communes.`);
  return map;
}

async function main() {
  console.log("Mise à jour des données territoriales de la Somme (80)...");
  const [rawCommunes, servicesByInsee] = await Promise.all([
    fetchCommunes80(),
    fetchServicesPublics80(),
  ]);
  const decheteriesByInsee = getDecheteriesByInsee();

  const communes = rawCommunes
    .map((c) => {
      const lon = c.centre?.coordinates?.[0] ?? 2.3;
      const lat = c.centre?.coordinates?.[1] ?? 49.9;
      const cp = c.codesPostaux?.[0] || "80000";

      const mergedRaw = [
        ...(decheteriesByInsee.get(c.code) || []),
        ...(servicesByInsee.get(c.code) || []),
      ];

      // On place les déchèteries en tête pour qu'elles soient visibles sans être coupées par slice(0, 15)
      const cleanedServices = cleanServicesList(mergedRaw).slice(0, 15);

      const services =
        cleanedServices.length > 0
          ? cleanedServices
          : cleanServicesList([
              {
                categorie: "Mairie & démarches",
                nom: `Mairie de ${c.nom}`,
                adresse: `${cp} ${c.nom}`,
                telephone: "",
                siteWeb: `https://lannuaire.service-public.gouv.fr/hauts-de-france/somme/mairie-${c.code}-01`,
              },
            ]);

      return {
        id: `${slugify(c.nom)}-${c.code}`,
        insee: c.code,
        nom: c.nom,
        codePostal: cp,
        population: c.population || 0,
        secteur: getSecteurFromCoords(lat, lon),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        marches: [],
        services,
      };
    })
    .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));

  const payload = {
    updatedAt: new Date().toISOString(),
    departement: {
      code: "80",
      nom: "Somme",
      totalCommunes: communes.length,
    },
    communes,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf-8");
  console.log(`Fichier généré : ${communes.length} communes enregistrées.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
