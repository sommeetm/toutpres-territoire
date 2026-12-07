"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ChevronDown,
  Clock,
  Compass,
  ExternalLink,
  Filter,
  LocateFixed,
  MapPin,
  Navigation,
  Phone,
  Search,
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  X,
} from "lucide-react";

type RattachementStatut = "confirme" | "non_confirme" | "inconnu";

interface ServiceItem {
  idService?: string;
  categorie: string;
  nom: string;
  adresse: string;
  implantationCommuneInsee?: string;
  implantationCommuneNom?: string;
  communeStrict?: boolean;
  perimetreDesserte?: string;
  telephone?: string;
  siteWeb?: string;
  horaires?: string[];
  collectiviteCompetente?: string;
  gestionnaire?: string;
  rattachement?: RattachementStatut;
  motifRattachement?: string;
  source?: string;
  urlSource?: string;
  dateVerification?: string;
  fiabilite?: string;
  preuves?: string[];
}

interface DisplayServiceItem extends ServiceItem {
  communeOrigineNom: string;
  communeOrigineCp: string;
  communeOrigineInsee: string;
  niveauAffichage: 1 | 2 | 3;
  isIntercommunalManaged?: boolean;
  distanceDepuisSelectionKm?: number;
}

interface GroupementTerritoire {
  id?: string;
  nom: string;
  nature?: string;
  competences?: string[];
}

interface CommuneTerritoire {
  id: string;
  insee: string;
  nom: string;
  codePostal: string;
  epciCode?: string;
  epciNom?: string;
  groupements?: GroupementTerritoire[];
  population: number;
  secteur: string;
  lat: number;
  lon: number;
  services: ServiceItem[];
}

interface EpciTerritoire {
  code: string;
  nom: string;
  nature?: string;
  communesMembresInsee?: string[];
  competences?: string[];
  servicesIntercommunaux?: ServiceItem[];
}

interface TerritoirePayload {
  updatedAt: string;
  departement: {
    code: string;
    nom: string;
    totalCommunes: number;
  };
  communes: CommuneTerritoire[];
  epcis?: Record<string, EpciTerritoire>;
}

const QUICK_CATEGORIES = [
  { id: "ALL", label: "Tous les services" },
  { id: "Mairie & démarches", label: "Mairie & quartiers" },
  { id: "Déchèterie", label: "Déchèterie" },
  { id: "France Services", label: "France Services" },
  { id: "Gendarmerie & police", label: "Gendarmerie" },
  { id: "La Poste", label: "La Poste" },
  { id: "Santé & urgences", label: "Santé" },
  { id: "Tourisme & accueil", label: "Tourisme" },
  { id: "Bibliothèque & culture", label: "Bibliothèque & culture" },
  { id: "Service public", label: "Service public" },
];

const SYNONYM_GROUPS: string[][] = [
  ["decheterie", "dechetter", "dechets", "dechet", "environnement", "ordures", "recyclage"],
  ["gendarmerie", "commissariat", "police", "securite", "brigade"],
  ["mairie", "quartier", "annexe", "antenne", "demarches", "etat civil", "hotel de ville"],
  ["bibliotheque", "mediatheque", "culture", "livres"],
  ["poste", "courrier", "postal", "colis", "agence postale"],
  ["tourisme", "syndicat d'initiative", "accueil"],
  ["france services", "msap", "aide aux demarches"],
  ["sante", "urgences", "hopital", "clinique", "maison de sante", "medecin", "pharmacie"],
];

function distanceKm(
  lat1?: number,
  lon1?: number,
  lat2?: number,
  lon2?: number
): number {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeSearch(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/dechetterr+/g, "decheter")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCategoryKey(cat: string): string {
  const norm = normalizeSearch(cat);
  if (!norm) return "";
  if (norm.includes("decheter") || norm.includes("recycl")) {
    return "decheterie";
  }
  return norm.replace(/s\b/g, "");
}

function getServiceCanonicalKey(srv: ServiceItem, fallbackIndex = 0): string {
  if (srv.idService && srv.idService.trim()) {
    return srv.idService.trim();
  }
  const catKey = normalizeCategoryKey(srv.categorie) || "service-public";
  const nomKey = normalizeSearch(srv.nom) || "service";
  const addrKey = normalizeSearch(srv.adresse);
  const inseeKey = (srv.implantationCommuneInsee || "").trim() || "sans-insee";
  if (addrKey) {
    return `${catKey}|${nomKey}|${addrKey}|${inseeKey}`;
  }
  return `${catKey}|${nomKey}|${inseeKey}|${normalizeSearch(srv.telephone || "")}|${normalizeSearch(srv.siteWeb || "")}|${fallbackIndex}`;
}

function expandTokenWithSynonyms(token: string): string[] {
  const clean = normalizeSearch(token);
  if (!clean) return [];
  const expanded = new Set<string>([clean]);

  for (const group of SYNONYM_GROUPS) {
    const normalizedGroup = group.map((g) => normalizeSearch(g));
    if (normalizedGroup.some((g) => g.startsWith(clean))) {
      for (const g of normalizedGroup) {
        expanded.add(g);
      }
    }
  }

  return Array.from(expanded);
}

function includesTermAsWord(haystack: string, term: string): boolean {
  const cleanTerm = normalizeSearch(term);
  if (!cleanTerm) return false;

  const words = haystack.split(/[\s-]+/).filter(Boolean);

  if (/^\d+$/.test(cleanTerm)) {
    return words.some((w) => /^\d+$/.test(w) && w.startsWith(cleanTerm));
  }

  const termWords = cleanTerm.split(" ").filter(Boolean);
  return termWords.every((tw) => words.some((w) => w.startsWith(tw)));
}

function matchesQueryTokens(haystack: string, rawQuery: string): boolean {
  const normQuery = normalizeSearch(rawQuery);
  if (!normQuery) return true;
  if (includesTermAsWord(haystack, normQuery)) return true;

  const tokens = normQuery.split(" ").filter(Boolean);
  return tokens.every((tok) => {
    const variants = expandTokenWithSynonyms(tok);
    return variants.some((v) => includesTermAsWord(haystack, v));
  });
}

function dedupeDisplayServices(items: DisplayServiceItem[]): DisplayServiceItem[] {
  const seen = new Set<string>();
  const out: DisplayServiceItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = getServiceCanonicalKey(item, i);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }

  return out;
}

function normalizeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const val = Array.isArray(parsed) ? parsed[0]?.valeur : parsed?.valeur;
    if (typeof val === "string" && (val.startsWith("http://") || val.startsWith("https://"))) {
      return val;
    }
  } catch {
    // ignore
  }
  return null;
}

function buildDirectionsUrl(serviceName: string, address?: string): string | null {
  const cleanAddress = (address || "").trim();
  const query = cleanAddress ? `${serviceName}, ${cleanAddress}` : (serviceName || "").trim();
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function renderHoraireLigne(ligne: string) {
  const sepIndex = ligne.indexOf(" : ");
  if (sepIndex > 0) {
    const jour = ligne.slice(0, sepIndex).trim();
    const heures = ligne.slice(sepIndex + 3).trim();
    return (
      <>
        <span className="font-bold text-[#E8CE91]">{jour}</span>
        <span className="text-slate-400"> : </span>
        <span className="text-slate-100">{heures}</span>
      </>
    );
  }
  return <span className="text-slate-100">{ligne}</span>;
}

function HorairesAccordion({ horaires }: { horaires?: string[] }) {
  const [open, setOpen] = useState(false);

  if (!horaires || horaires.length === 0) return null;

  return (
    <div className="pt-1.5">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-bold text-slate-100 transition cursor-pointer"
      >
        <Clock className="w-3.5 h-3.5 text-[#E8CE91]" />
        <span>{open ? "Masquer les horaires" : "Horaires d'ouverture"}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <ul className="mt-2 rounded-xl bg-[#07111F]/80 border border-white/10 px-3 py-2 space-y-1 text-[11px] text-slate-200">
          {horaires.map((ligne, i) => (
            <li key={i} className="leading-snug">
              {renderHoraireLigne(ligne)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ServiceCard({ srv }: { srv: DisplayServiceItem }) {
  const cleanUrl = normalizeExternalUrl(srv.siteWeb);
  const directionsUrl = buildDirectionsUrl(srv.nom, srv.adresse);
  const statut = srv.rattachement || "inconnu";
  const communeImplantation =
    srv.implantationCommuneNom || srv.communeOrigineNom || "";

  return (
    <div className="rounded-2xl bg-[#091524]/60 border border-white/15 hover:border-[#31C6FF]/40 p-4 space-y-2 transition">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <span className="inline-block text-[11px] font-extrabold uppercase tracking-wider text-[#E8CE91]">
          {srv.categorie}
        </span>

        {srv.niveauAffichage === 3 ? (
          <span className="shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-300/40 text-amber-200">
            {communeImplantation
              ? `Géré par l'EPCI • Implanté à ${communeImplantation}`
              : "Géré par l'EPCI"}
          </span>
        ) : srv.niveauAffichage === 2 ? (
          <span className="shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-300/35 text-sky-200">
            Commune voisine • {communeImplantation}
          </span>
        ) : statut === "confirme" ? (
          <span className="inline-flex items-center gap-1 shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-300/35 text-emerald-200">
            <ShieldCheck className="w-3 h-3" /> Rattachement confirmé
          </span>
        ) : statut === "non_confirme" ? (
          <span className="inline-flex items-center gap-1 shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-300/40 text-amber-200">
            <AlertTriangle className="w-3 h-3" /> Desserte non confirmée
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-slate-500/20 border border-slate-300/30 text-slate-200">
            <AlertTriangle className="w-3 h-3" /> Rattachement inconnu
          </span>
        )}
      </div>

      <p className="text-sm font-black text-white leading-snug">{srv.nom}</p>
      {srv.adresse && <p className="text-xs text-slate-200/90">{srv.adresse}</p>}

      {(communeImplantation ||
        srv.perimetreDesserte ||
        srv.collectiviteCompetente ||
        srv.gestionnaire ||
        srv.motifRattachement ||
        srv.source ||
        (srv.preuves && srv.preuves.length > 0)) && (
        <div className="rounded-xl bg-[#07111F]/65 border border-white/10 px-3 py-2 text-[11px] text-slate-300 space-y-0.5">
          {communeImplantation && (
            <p>
              <span className="text-slate-400">Implantation :</span>{" "}
              <strong className="text-slate-100">
                {communeImplantation}
                {srv.implantationCommuneInsee ? ` (${srv.implantationCommuneInsee})` : ""}
              </strong>
            </p>
          )}
          {srv.perimetreDesserte && (
            <p>
              <span className="text-slate-400">Périmètre / desserte :</span>{" "}
              <strong className="text-slate-100">{srv.perimetreDesserte}</strong>
            </p>
          )}
          {srv.collectiviteCompetente && (
            <p>
              <span className="text-slate-400">Collectivité / organisme :</span>{" "}
              <strong className="text-slate-100">{srv.collectiviteCompetente}</strong>
            </p>
          )}
          {srv.gestionnaire && srv.gestionnaire !== srv.collectiviteCompetente && (
            <p>
              <span className="text-slate-400">Gestionnaire :</span>{" "}
              <strong className="text-slate-100">{srv.gestionnaire}</strong>
            </p>
          )}
          {srv.motifRattachement && (
            <p className="text-slate-300">{srv.motifRattachement}</p>
          )}
          {srv.source && (
            <p className="text-[10px] text-slate-400">Source : {srv.source}</p>
          )}
          {srv.preuves && srv.preuves.length > 0 && (
            <p className="text-[10px] text-slate-400">
              Justificatifs : {srv.preuves.join(" • ")}
            </p>
          )}
        </div>
      )}

      <HorairesAccordion horaires={srv.horaires} />

      <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-bold">
        {srv.telephone && (
          <a
            href={`tel:${srv.telephone.replace(/\s+/g, "")}`}
            className="inline-flex items-center gap-1 text-[#9BE3FF] hover:text-white"
          >
            <Phone className="w-3.5 h-3.5" /> {srv.telephone}
          </a>
        )}
        {cleanUrl && (
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[#31C6FF] hover:text-white"
          >
            Site officiel <ExternalLink className="w-3 h-3" />
          </a>
        )}
        {directionsUrl && (
          <a
            href={directionsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-emerald-200 hover:text-white"
          >
            <Navigation className="w-3.5 h-3.5" /> Itinéraire{" "}
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
    </div>
  );
}

export default function TerritoireSommePage() {
  const [data, setData] = useState<TerritoirePayload | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [communeQuery, setCommuneQuery] = useState<string>("");
  const [serviceQuery, setServiceQuery] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");

  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoInfo, setGeoInfo] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
    fetch(`${basePath}/data/territoire-somme.json`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error("Données territoriales indisponibles");
        return res.json();
      })
      .then((json: TerritoirePayload) => {
        setData(json);
      })
      .catch((e) => setError(e.message));
  }, []);

  const commune = useMemo(() => {
    if (!data || !selectedId) return null;
    return data.communes.find((c) => c.id === selectedId) ?? null;
  }, [data, selectedId]);

  const communeByInsee = useMemo(() => {
    const map = new Map<string, CommuneTerritoire>();
    for (const c of data?.communes || []) {
      map.set(c.insee, c);
    }
    return map;
  }, [data]);

  const activeEpci = useMemo(() => {
    if (!data || !commune?.epciCode) return null;
    return data.epcis?.[commune.epciCode] ?? null;
  }, [data, commune]);

  const communeSuggestions = useMemo(() => {
    if (!data) return [];
    const norm = normalizeSearch(communeQuery);
    if (norm.length < 2) return [];
    return data.communes
      .filter((c) => includesTermAsWord(normalizeSearch(`${c.nom} ${c.codePostal} ${c.insee}`), norm))
      .slice(0, 8);
  }, [data, communeQuery]);

  const matchesServiceFilters = (srv: ServiceItem) => {
    if (selectedCategory !== "ALL") {
      if (normalizeCategoryKey(srv.categorie) !== normalizeCategoryKey(selectedCategory)) {
        return false;
      }
    }
    if (serviceQuery.trim().length > 0) {
      const haystack = normalizeSearch(
        `${srv.categorie} ${srv.nom} ${srv.adresse} ${srv.implantationCommuneNom || ""} ${
          srv.perimetreDesserte || ""
        } ${srv.collectiviteCompetente || ""} ${srv.gestionnaire || ""}`
      );
      return matchesQueryTokens(haystack, serviceQuery);
    }
    return true;
  };

  const { communeServices, voisinesServices, intercommunalServices } = useMemo(() => {
    if (!data || !commune) {
      return {
        communeServices: [] as DisplayServiceItem[],
        voisinesServices: [] as DisplayServiceItem[],
        intercommunalServices: [] as DisplayServiceItem[],
      };
    }

    // Niveau 3 : services effectivement gérés ou organisés par l'intercommunalité
    const rawInterco = activeEpci?.servicesIntercommunaux || [];
    const intercoItems: DisplayServiceItem[] = [];
    const intercoKeys = new Set<string>();

    for (let i = 0; i < rawInterco.length; i++) {
      const srv = rawInterco[i];
      const key = getServiceCanonicalKey(srv, i);
      intercoKeys.add(key);

      if (!matchesServiceFilters(srv)) continue;
      const implInsee = srv.implantationCommuneInsee || "";
      const implCommune = implInsee ? communeByInsee.get(implInsee) : undefined;
      const distKm = implCommune
        ? distanceKm(commune.lat, commune.lon, implCommune.lat, implCommune.lon)
        : Number.POSITIVE_INFINITY;

      intercoItems.push({
        ...srv,
        implantationCommuneInsee: implInsee,
        implantationCommuneNom: srv.implantationCommuneNom || implCommune?.nom || "",
        communeOrigineNom: srv.implantationCommuneNom || implCommune?.nom || commune.nom,
        communeOrigineCp: implCommune?.codePostal || commune.codePostal,
        communeOrigineInsee: implInsee || commune.insee,
        niveauAffichage: 3,
        isIntercommunalManaged: true,
        distanceDepuisSelectionKm: distKm,
      });
    }

    intercoItems.sort((a, b) => {
      const dA = a.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      const dB = b.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      if (dA !== dB) return dA - dB;
      return a.nom.localeCompare(b.nom, "fr");
    });

    // Niveau 1 : services physiquement implantés dans la commune sélectionnée
    const directItems: DisplayServiceItem[] = [];
    for (let i = 0; i < (commune.services || []).length; i++) {
      const srv = commune.services[i];
      if (!matchesServiceFilters(srv)) continue;
      directItems.push({
        ...srv,
        implantationCommuneInsee: srv.implantationCommuneInsee || commune.insee,
        implantationCommuneNom: srv.implantationCommuneNom || commune.nom,
        communeOrigineNom: commune.nom,
        communeOrigineCp: commune.codePostal,
        communeOrigineInsee: commune.insee,
        niveauAffichage: 1,
        isIntercommunalManaged: intercoKeys.has(getServiceCanonicalKey(srv, i)),
        distanceDepuisSelectionKm: 0,
      });
    }

    // Niveau 2 : services physiquement implantés dans les autres communes du même EPCI
    // Les mairies des autres communes sont exclues : seule la mairie de la commune sélectionnée est affichée.
    const voisineItems: DisplayServiceItem[] = [];
    if (commune.epciCode) {
      const epciCommunes = data.communes
        .filter((c) => c.insee !== commune.insee && c.epciCode === commune.epciCode)
        .map((c) => ({
          commune: c,
          distKm: distanceKm(commune.lat, commune.lon, c.lat, c.lon),
        }))
        .sort((a, b) => {
          if (a.distKm !== b.distKm) return a.distKm - b.distKm;
          return a.commune.nom.localeCompare(b.commune.nom, "fr");
        });

      for (const { commune: otherCommune, distKm } of epciCommunes) {
        for (let i = 0; i < (otherCommune.services || []).length; i++) {
          const srv = otherCommune.services[i];
          const key = getServiceCanonicalKey(srv, i);
          if (intercoKeys.has(key)) continue;
          if (srv.communeStrict || normalizeCategoryKey(srv.categorie) === "mairie & demarche") {
            continue;
          }
          if (!matchesServiceFilters(srv)) continue;

          voisineItems.push({
            ...srv,
            implantationCommuneInsee: srv.implantationCommuneInsee || otherCommune.insee,
            implantationCommuneNom: srv.implantationCommuneNom || otherCommune.nom,
            communeOrigineNom: otherCommune.nom,
            communeOrigineCp: otherCommune.codePostal,
            communeOrigineInsee: otherCommune.insee,
            niveauAffichage: 2,
            isIntercommunalManaged: false,
            distanceDepuisSelectionKm: distKm,
          });
        }
      }
    }

    voisineItems.sort((a, b) => {
      const dA = a.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      const dB = b.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      if (dA !== dB) return dA - dB;
      const commCmp = a.communeOrigineNom.localeCompare(b.communeOrigineNom, "fr");
      if (commCmp !== 0) return commCmp;
      return a.nom.localeCompare(b.nom, "fr");
    });

    return {
      communeServices: dedupeDisplayServices(directItems),
      voisinesServices: dedupeDisplayServices(voisineItems),
      intercommunalServices: dedupeDisplayServices(intercoItems),
    };
  }, [data, commune, activeEpci, communeByInsee, selectedCategory, serviceQuery]);

  function handleSelectCommune(id: string) {
    setSelectedId(id);
    setCommuneQuery("");
    setServiceQuery("");
    setGeoInfo(null);
  }

  function handleResetAll() {
    setSelectedId("");
    setCommuneQuery("");
    setServiceQuery("");
    setSelectedCategory("ALL");
    setGeoInfo(null);
    setGeoError(null);
  }

  function selectCommuneByCoords(lat: number, lon: number) {
    if (!data) return;
    let nearest: CommuneTerritoire | null = null;
    let minDist = Infinity;

    for (const c of data.communes) {
      const d = distanceKm(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }

    if (nearest) {
      setSelectedId(nearest.id);
      setCommuneQuery("");
      setServiceQuery("");
      setGeoInfo(`Commune sélectionnée par position : ${nearest.nom} (${nearest.codePostal})`);
    }
  }

  async function fallbackIpGeolocation() {
    try {
      const res = await fetch("https://ipwho.is/");
      if (!res.ok) throw new Error("IP geoloc indisponible");
      const json = await res.json();
      if (json?.success && typeof json.latitude === "number" && typeof json.longitude === "number") {
        selectCommuneByCoords(json.latitude, json.longitude);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function handleLocateMe() {
    setGeoError(null);
    setGeoInfo(null);
    if (!data) return;

    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setGeoLoading(true);
      fallbackIpGeolocation().then((ok) => {
        setGeoLoading(false);
        if (!ok) {
          setGeoError("La géolocalisation n'est pas prise en charge par ce navigateur.");
        }
      });
      return;
    }

    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoLoading(false);
        selectCommuneByCoords(pos.coords.latitude, pos.coords.longitude);
      },
      async (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoLoading(false);
          setGeoError(
            "Accès à la position refusé. Autorisez la localisation ou saisissez votre commune ci-dessus."
          );
          return;
        }
        const ok = await fallbackIpGeolocation();
        setGeoLoading(false);
        if (!ok) {
          setGeoError(
            "Position GPS/Wi-Fi indisponible. Saisissez le nom de votre commune ci-dessus."
          );
        }
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 600000 }
    );
  }

  const hasActiveServiceFilter = selectedCategory !== "ALL" || serviceQuery.trim().length > 0;

  return (
    <div className="min-h-screen bg-gradient-to-b from-[#07111F] via-[#091424] to-[#0B1728] text-slate-100">
      <header className="bg-[#0B1728]/85 backdrop-blur-xl border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 py-7 sm:py-9 space-y-5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <a
              href="https://toutpres.org/"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1E4A5F]/65 hover:bg-[#1E4A5F] border border-[#31C6FF]/35 text-xs font-bold text-white transition"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#31C6FF]" /> Portail Tout près !
            </a>

            <a
              href="https://meteo.toutpres.org/somme/"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#15606B]/60 hover:bg-[#15606B] border border-teal-300/35 text-xs font-bold text-teal-100 transition"
            >
              Météo Somme <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </div>

          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#167D67]/35 border border-emerald-300/40 text-emerald-100 text-[11px] font-extrabold tracking-wide mb-3">
              <Compass className="w-3.5 h-3.5 text-emerald-300" /> Territoire &amp; Vie pratique • Somme (80)
            </div>
            <h1 className="text-2xl sm:text-4xl font-black tracking-tight text-white">
              Services rattachés à votre commune et à votre intercommunalité
            </h1>
            <p className="text-sm sm:text-base text-slate-200/90 mt-1.5 max-w-2xl leading-relaxed">
              Sélectionnez une commune parmi les {data?.departement.totalCommunes ?? 771} communes de la Somme pour consulter les services implantés sur la commune, ceux des communes voisines de l&apos;EPCI et ceux gérés par l&apos;intercommunalité.
            </p>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-7 sm:py-9 space-y-6">
        {error && (
          <div className="rounded-3xl bg-rose-950/80 border border-rose-500/50 p-6 text-sm text-rose-100 font-semibold">
            {error}
          </div>
        )}

        {!data && !error && (
          <div className="rounded-3xl bg-[#1E4A5F]/70 border border-white/15 p-8 text-sm font-semibold text-white">
            Chargement des communes de la Somme...
          </div>
        )}

        {data && (
          <>
            <section className="rounded-3xl bg-[#13273B] border border-white/15 ring-1 ring-white/10 p-4 sm:p-6 shadow-xl space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-[#091524]/70 border border-white/10 p-3.5 sm:p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#31C6FF] flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5" /> 1. Commune sélectionnée
                    </span>
                    {commune ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-[#E8CE91]">
                          {commune.nom} ({commune.codePostal} • INSEE {commune.insee})
                        </span>
                        <button
                          type="button"
                          onClick={handleResetAll}
                          className="text-[11px] font-bold text-slate-300 hover:text-white underline cursor-pointer"
                        >
                          Réinitialiser
                        </button>
                      </div>
                    ) : (
                      <span className="text-[11px] font-semibold text-slate-400">
                        Aucune commune choisie
                      </span>
                    )}
                  </div>

                  {commune?.epciNom && (
                    <p className="text-[11px] text-slate-300">
                      Communauté de communes / EPCI : <strong className="text-white">{commune.epciNom}</strong>
                    </p>
                  )}

                  {commune?.groupements && commune.groupements.length > 0 && (
                    <p className="text-[11px] text-slate-300">
                      Groupements / syndicats référencés :{" "}
                      <strong className="text-white">
                        {commune.groupements.map((g) => g.nom).filter(Boolean).join(" • ")}
                      </strong>
                    </p>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={communeQuery}
                        onChange={(e) => setCommuneQuery(e.target.value)}
                        placeholder="Commune, code postal ou code INSEE..."
                        className="w-full pl-9 pr-8 py-2.5 rounded-xl bg-[#13273B] border border-white/15 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#31C6FF]"
                      />
                      {communeQuery && (
                        <button
                          type="button"
                          onClick={() => setCommuneQuery("")}
                          aria-label="Effacer la commune"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleLocateMe}
                      disabled={geoLoading}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#167D67] hover:bg-[#1b967c] border border-emerald-300/40 text-xs font-extrabold text-white transition cursor-pointer shrink-0"
                    >
                      <LocateFixed className="w-4 h-4 text-emerald-100" />
                      {geoLoading ? "Recherche..." : "Me géolocaliser"}
                    </button>
                  </div>

                  {communeSuggestions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {communeSuggestions.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => handleSelectCommune(c.id)}
                          className="px-2.5 py-1 rounded-lg bg-[#1E4A5F] hover:bg-[#31C6FF] hover:text-[#07111F] text-xs font-bold text-white transition cursor-pointer"
                        >
                          {c.nom} ({c.codePostal})
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl bg-[#091524]/70 border border-white/10 p-3.5 sm:p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#E8CE91] flex items-center gap-1.5">
                      <Filter className="w-3.5 h-3.5" /> 2. Catégorie ou service
                    </span>
                    {hasActiveServiceFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory("ALL");
                          setServiceQuery("");
                        }}
                        className="text-[11px] font-bold text-[#9BE3FF] hover:text-white underline cursor-pointer"
                      >
                        Tout afficher
                      </button>
                    )}
                  </div>

                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={serviceQuery}
                      onChange={(e) => setServiceQuery(e.target.value)}
                      placeholder="Ex : déchèterie, mairie, gendarmerie, poste..."
                      className="w-full pl-9 pr-8 py-2.5 rounded-xl bg-[#13273B] border border-white/15 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#E8CE91]"
                    />
                    {serviceQuery && (
                      <button
                        type="button"
                        onClick={() => setServiceQuery("")}
                        aria-label="Effacer le service"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_CATEGORIES.map((cat) => {
                      const active =
                        normalizeCategoryKey(selectedCategory) === normalizeCategoryKey(cat.id);
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setSelectedCategory(cat.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                            active
                              ? "bg-[#E8CE91] text-[#07111F]"
                              : "bg-white/5 hover:bg-white/10 text-slate-200 border border-white/10"
                          }`}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {geoInfo && (
                <p className="text-xs font-bold text-emerald-100 bg-[#092B23]/80 border border-emerald-300/35 rounded-2xl px-3.5 py-2.5">
                  {geoInfo}
                </p>
              )}

              {geoError && (
                <p className="text-xs font-bold text-[#F3DFAD] bg-[#091524]/70 border border-[#C8A04A]/40 rounded-2xl px-3.5 py-2.5">
                  {geoError}
                </p>
              )}
            </section>

            {!commune && (
              <section className="rounded-3xl bg-[#13273B]/80 border border-white/15 p-6 sm:p-8 text-center space-y-2">
                <p className="text-base font-black text-white">
                  Sélectionnez une commune pour afficher les services de la commune et de son intercommunalité
                </p>
                <p className="text-xs sm:text-sm text-slate-300 max-w-xl mx-auto">
                  Vous verrez les services implantés sur la commune sélectionnée, ceux implantés dans les autres communes de l&apos;EPCI, puis ceux gérés ou organisés par l&apos;intercommunalité.
                </p>
              </section>
            )}

            {commune && (
              <section className="space-y-6">
                {/* Niveau 1 : Services physiquement implantés dans la commune sélectionnée */}
                <article className="rounded-3xl bg-gradient-to-br from-[#275E78] to-[#1E4A5F] border border-[#31C6FF]/40 ring-1 ring-white/15 p-5 sm:p-6 shadow-xl space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2.5 rounded-2xl bg-[#091524]/45 border border-white/15 text-[#9BE3FF]">
                        <Building2 className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#9BE3FF]">
                          Niveau 1 • Commune {commune.insee} • {commune.epciNom || "EPCI non précisé"}
                        </p>
                        <h2 className="text-xl font-black text-white">
                          Services implantés sur la commune de {commune.nom} ({commune.codePostal})
                        </h2>
                      </div>
                    </div>
                    <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-[#091524]/50 border border-white/15 text-slate-200">
                      {communeServices.length} {communeServices.length > 1 ? "résultats" : "résultat"}
                    </span>
                  </div>

                  {communeServices.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {communeServices.map((srv, idx) => (
                        <ServiceCard key={`niv1-${commune.insee}-${idx}`} srv={srv} />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-[#091524]/45 border border-white/10 p-4 text-xs text-slate-200/90">
                      Aucun service correspondant physiquement implanté sur {commune.nom}.
                    </div>
                  )}
                </article>

                {/* Niveau 2 : Services physiquement implantés dans les autres communes du même EPCI */}
                <article className="rounded-3xl bg-[#13273B] border border-white/15 ring-1 ring-white/10 p-5 sm:p-6 shadow-xl space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2.5 rounded-2xl bg-[#1E4A5F]/50 border border-sky-300/30 text-sky-200">
                        <MapPin className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-[11px] font-extrabold uppercase tracking-wider text-sky-200">
                          Niveau 2 • Autres communes de {commune.epciNom || "l'EPCI"}
                        </p>
                        <h2 className="text-lg sm:text-xl font-black text-white">
                          Services implantés dans les autres communes de l&apos;intercommunalité
                        </h2>
                      </div>
                    </div>
                    <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-[#091524]/70 border border-white/10 text-slate-300">
                      {voisinesServices.length} {voisinesServices.length > 1 ? "résultats" : "résultat"}
                    </span>
                  </div>

                  {voisinesServices.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {voisinesServices.map((srv, idx) => (
                        <ServiceCard
                          key={`niv2-${commune.insee}-${srv.communeOrigineInsee}-${idx}`}
                          srv={srv}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-[#091524]/45 border border-white/10 p-4 text-xs text-slate-200/90">
                      Aucun autre service communal correspondant trouvé dans les autres communes de {commune.epciNom || "l'EPCI"}.
                    </div>
                  )}
                </article>

                {/* Niveau 3 : Services effectivement gérés ou organisés par l'intercommunalité */}
                <article className="rounded-3xl bg-[#13273B] border border-white/15 ring-1 ring-white/10 p-5 sm:p-6 shadow-xl space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2.5 rounded-2xl bg-[#167D67]/30 border border-emerald-300/30 text-emerald-300">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-300">
                          Niveau 3 • Gestion / organisation • {commune.epciNom || "EPCI non précisé"}
                        </p>
                        <h2 className="text-lg sm:text-xl font-black text-white">
                          Services gérés ou organisés par l&apos;intercommunalité
                        </h2>
                      </div>
                    </div>
                    <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-[#091524]/70 border border-white/10 text-slate-300">
                      {intercommunalServices.length}{" "}
                      {intercommunalServices.length > 1 ? "résultats" : "résultat"}
                    </span>
                  </div>

                  {intercommunalServices.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {intercommunalServices.map((srv, idx) => (
                        <ServiceCard
                          key={`niv3-${commune.insee}-${idx}`}
                          srv={srv}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-[#091524]/45 border border-white/10 p-4 text-xs text-slate-200/90">
                      Aucun service ou équipement dont la gestion ou l&apos;organisation intercommunale est établie pour ce critère ({commune.epciNom || "EPCI non renseigné"}).
                    </div>
                  )}
                </article>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
