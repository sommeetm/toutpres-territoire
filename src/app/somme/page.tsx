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
  LocateFixed,
  MapPin,
  Navigation,
  Phone,
  Search,
  X,
} from "lucide-react";

interface ServiceItem {
  categorie: string;
  nom: string;
  adresse: string;
  telephone?: string;
  siteWeb?: string;
  horaires?: string[];
}

interface CommuneTerritoire {
  id: string;
  insee: string;
  nom: string;
  codePostal: string;
  population: number;
  secteur: string;
  lat: number;
  lon: number;
  services: ServiceItem[];
}

interface MatchedServiceItem extends ServiceItem {
  communeId: string;
  communeNom: string;
  codePostal: string;
}

interface TerritoirePayload {
  updatedAt: string;
  departement: {
    code: string;
    nom: string;
    totalCommunes: number;
  };
  communes: CommuneTerritoire[];
}

const VILLES_REPERES = [
  "Amiens",
  "Abbeville",
  "Albert",
  "Péronne",
  "Doullens",
  "Montdidier",
  "Roye",
  "Ham",
  "Rue",
  "Saint-Valery-sur-Somme",
];

const SYNONYM_GROUPS: string[][] = [
  ["decheterie", "dechetter", "dechets", "dechet", "environnement", "ordures", "recyclage"],
  ["gendarmerie", "commissariat", "police", "securite", "brigade"],
  ["mairie", "demarches", "etat civil", "hotel de ville"],
  ["bibliotheque", "mediatheque", "culture", "livres"],
  ["poste", "courrier", "postal", "colis", "agence postale"],
  ["tourisme", "syndicat d'initiative", "accueil"],
  ["france services", "msap", "aide aux demarches"],
  ["sante", "urgences", "hopital", "clinique", "maison de sante", "medecin", "pharmacie"],
];

const SERVICE_KEYWORDS = [
  "dechet",
  "gendarmer",
  "police",
  "commissariat",
  "mairie",
  "poste",
  "postal",
  "bibli",
  "mediath",
  "france",
  "touris",
  "tribunal",
  "justice",
  "sante",
  "urgence",
  "hopital",
  "clinique",
  "pharmacie",
  "medecin",
];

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
  if (!normQuery) return false;
  if (includesTermAsWord(haystack, normQuery)) return true;

  const tokens = normQuery.split(" ").filter(Boolean);
  return tokens.every((tok) => {
    const variants = expandTokenWithSynonyms(tok);
    return variants.some((v) => includesTermAsWord(haystack, v));
  });
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

export default function TerritoireSommePage() {
  const [data, setData] = useState<TerritoirePayload | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [query, setQuery] = useState<string>("");
  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoInfo, setGeoInfo] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/data/territoire-somme.json", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error("Données territoriales indisponibles");
        return res.json();
      })
      .then((json: TerritoirePayload) => {
        setData(json);
        const amiens = json.communes.find((c) => c.nom === "Amiens") ?? json.communes[0];
        if (amiens) setSelectedId(amiens.id);
      })
      .catch((e) => setError(e.message));
  }, []);

  const repereCommunes = useMemo(() => {
    if (!data) return [];
    return VILLES_REPERES.map((name) =>
      data.communes.find((c) => c.nom.toLowerCase() === name.toLowerCase())
    ).filter((c): c is CommuneTerritoire => Boolean(c));
  }, [data]);

  const normalizedQuery = useMemo(() => normalizeSearch(query), [query]);
  const hasActiveSearch = normalizedQuery.length >= 2;

  const filteredCommunes = useMemo(() => {
    if (!data || !hasActiveSearch) return [];
    const isServiceKeyword = SERVICE_KEYWORDS.some((k) => normalizedQuery.startsWith(k));
    if (isServiceKeyword) return [];

    return data.communes
      .filter((c) => {
        const communeHaystack = normalizeSearch(`${c.nom} ${c.codePostal}`);
        return includesTermAsWord(communeHaystack, normalizedQuery);
      })
      .slice(0, 10);
  }, [data, normalizedQuery, hasActiveSearch]);

  const filteredServices = useMemo<MatchedServiceItem[]>(() => {
    if (!data || !hasActiveSearch) return [];
    const results: MatchedServiceItem[] = [];

    for (const c of data.communes) {
      const communeOnlyHaystack = normalizeSearch(`${c.nom} ${c.codePostal}`);
      const isPureCommuneQuery =
        includesTermAsWord(communeOnlyHaystack, normalizedQuery) &&
        !SERVICE_KEYWORDS.some((k) => normalizedQuery.includes(k));

      for (const srv of c.services) {
        const serviceHaystack = normalizeSearch(`${srv.categorie} ${srv.nom} ${srv.adresse}`);
        const fullHaystack = normalizeSearch(
          `${srv.categorie} ${srv.nom} ${srv.adresse} ${c.nom} ${c.codePostal}`
        );

        const serviceDirectMatch = matchesQueryTokens(serviceHaystack, query);
        const combinedMatch = !isPureCommuneQuery && matchesQueryTokens(fullHaystack, query);

        if (serviceDirectMatch || combinedMatch) {
          results.push({
            ...srv,
            communeId: c.id,
            communeNom: c.nom,
            codePostal: c.codePostal,
          });
        }
      }
    }

    return results.slice(0, 20);
  }, [data, normalizedQuery, hasActiveSearch, query]);

  const noSearchResults =
    hasActiveSearch && filteredCommunes.length === 0 && filteredServices.length === 0;

  const commune = useMemo(() => {
    if (!data) return null;
    return data.communes.find((c) => c.id === selectedId) ?? data.communes[0] ?? null;
  }, [data, selectedId]);

  function selectNearestCommune(lat: number, lon: number, sourceLabel?: string) {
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
      setQuery("");
      setGeoInfo(
        sourceLabel
          ? `Commune détectée : ${nearest.nom} (${nearest.codePostal})`
          : `Position détectée : ${nearest.nom} (${nearest.codePostal})`
      );
    }
  }

  async function fallbackIpGeolocation() {
    try {
      const res = await fetch("https://ipwho.is/");
      if (!res.ok) throw new Error("IP geoloc indisponible");
      const json = await res.json();
      if (json?.success && typeof json.latitude === "number" && typeof json.longitude === "number") {
        selectNearestCommune(json.latitude, json.longitude, "ip");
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
        selectNearestCommune(pos.coords.latitude, pos.coords.longitude);
      },
      async (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoLoading(false);
          setGeoError(
            "Accès à la position refusé dans votre navigateur. Autorisez la localisation pour ce site ou tapez votre commune ci-dessus."
          );
          return;
        }
        const ok = await fallbackIpGeolocation();
        setGeoLoading(false);
        if (!ok) {
          setGeoError(
            "Position GPS/Wi-Fi indisponible pour le moment. Saisissez le nom de votre commune dans la barre de recherche."
          );
        }
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 600000 }
    );
  }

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
              Services utiles &amp; démarches par commune dans la Somme
            </h1>
            <p className="text-sm sm:text-base text-slate-200/90 mt-1.5 max-w-2xl leading-relaxed">
              Recherchez parmi les {data?.departement.totalCommunes ?? 771} communes ou
              trouvez directement un service (mairie, déchèterie, gendarmerie, La Poste, France Services, santé…).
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

        {data && commune && (
          <>
            {/* Barre de recherche + géolocalisation + villes repères */}
            <section className="rounded-3xl bg-[#13273B] border border-white/15 ring-1 ring-white/10 p-4 sm:p-5 shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-300 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Rechercher une commune, un code postal ou un service (ex : déchèterie, gendarmerie, poste, santé...)"
                    className="w-full pl-10 pr-9 py-2.5 rounded-2xl bg-[#091524]/75 border border-white/15 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#31C6FF]"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Effacer la recherche"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleLocateMe}
                  disabled={geoLoading}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-2xl bg-[#167D67]/60 hover:bg-[#167D67] border border-emerald-300/40 text-xs font-extrabold text-white transition cursor-pointer shrink-0"
                >
                  <LocateFixed className="w-4 h-4 text-emerald-200" />
                  {geoLoading ? "Localisation..." : "Me géolocaliser"}
                </button>
              </div>

              {/* Résultats de recherche : Communes */}
              {filteredCommunes.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-300">
                    Communes correspondantes ({filteredCommunes.length})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {filteredCommunes.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(c.id);
                          setQuery("");
                          setGeoInfo(null);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[#091524]/80 hover:bg-[#31C6FF] hover:text-[#07111F] border border-[#31C6FF]/35 text-xs font-bold text-slate-100 transition cursor-pointer"
                      >
                        {c.nom} ({c.codePostal})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Résultats de recherche : Services dans tout le département */}
              {filteredServices.length > 0 && (
                <div className="space-y-2.5 pt-2 border-t border-white/10">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#9BE3FF]">
                    Services correspondants dans la Somme ({filteredServices.length}
                    {filteredServices.length === 20 ? "+" : ""})
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {filteredServices.map((srv, idx) => {
                      const cleanUrl = normalizeExternalUrl(srv.siteWeb);
                      const directionsUrl = buildDirectionsUrl(srv.nom, srv.adresse);
                      return (
                        <div
                          key={`${srv.communeId}-${idx}`}
                          className="rounded-2xl bg-[#091524]/70 border border-[#31C6FF]/25 p-3.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#E8CE91]">
                              {srv.categorie}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedId(srv.communeId);
                                setQuery("");
                                setGeoInfo(null);
                              }}
                              className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-[#1E4A5F]/75 hover:bg-[#31C6FF] hover:text-[#07111F] text-[#9BE3FF] transition cursor-pointer"
                            >
                              {srv.communeNom} ({srv.codePostal})
                            </button>
                          </div>
                          <p className="text-sm font-black text-white">{srv.nom}</p>
                          {srv.adresse && (
                            <p className="text-xs text-slate-200/90">{srv.adresse}</p>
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
                    })}
                  </div>
                </div>
              )}

              {noSearchResults && (
                <div className="rounded-2xl bg-[#091524]/70 border border-white/10 p-3.5 flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-xs text-slate-200">
                    Aucune commune ni aucun service trouvé pour « {query} ».
                  </p>
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    className="text-xs font-extrabold text-[#9BE3FF] hover:text-white underline cursor-pointer"
                  >
                    Réinitialiser la recherche
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#31C6FF]" /> Accès rapide
                </span>
                <span className="text-xs font-bold text-[#E8CE91]">
                  {commune.nom} • {commune.secteur} ({commune.codePostal})
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {repereCommunes.map((c) => {
                  const active = c.id === commune.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(c.id);
                        setQuery("");
                        setGeoInfo(null);
                      }}
                      className={`px-3.5 py-2 rounded-2xl text-xs font-extrabold transition cursor-pointer ${
                        active
                          ? "bg-[#31C6FF] text-[#07111F] shadow-md shadow-[#31C6FF]/25 ring-2 ring-white/50"
                          : "bg-[#1E4A5F]/55 hover:bg-[#1E4A5F] text-slate-100 border border-white/15"
                      }`}
                    >
                      {c.nom}
                    </button>
                  );
                })}
              </div>

              {geoInfo && (
                <p className="text-xs font-bold text-emerald-100 bg-[#092B23]/75 border border-emerald-300/35 rounded-2xl px-3.5 py-2.5">
                  {geoInfo}
                </p>
              )}

              {geoError && (
                <p className="text-xs font-bold text-[#F3DFAD] bg-[#091524]/70 border border-[#C8A04A]/40 rounded-2xl px-3.5 py-2.5">
                  {geoError}
                </p>
              )}
            </section>

            {/* Vie quotidienne & démarches : Services utiles */}
            {!noSearchResults && (
              <section>
                <article className="rounded-3xl bg-gradient-to-br from-[#275E78] to-[#1E4A5F] border border-[#31C6FF]/40 ring-1 ring-white/15 p-6 shadow-xl space-y-5">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2.5 rounded-2xl bg-[#091524]/45 border border-white/15 text-[#9BE3FF]">
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#9BE3FF]">
                        Vie quotidienne &amp; démarches
                      </p>
                      <h2 className="text-xl font-black text-white">
                        Services utiles — {commune.nom}
                      </h2>
                    </div>
                  </div>

                  {commune.services.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {commune.services.map((srv, idx) => {
                        const cleanUrl = normalizeExternalUrl(srv.siteWeb);
                        const directionsUrl = buildDirectionsUrl(srv.nom, srv.adresse);
                        return (
                          <div
                            key={idx}
                            className="rounded-2xl bg-[#091524]/50 border border-white/15 p-4 space-y-1.5"
                          >
                            <span className="inline-block text-[11px] font-extrabold uppercase tracking-wider text-[#E8CE91]">
                              {srv.categorie}
                            </span>
                            <p className="text-sm font-black text-white">{srv.nom}</p>
                            {srv.adresse && (
                              <p className="text-xs text-slate-200/90">{srv.adresse}</p>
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
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-200/90">
                      Aucun point d&apos;accueil répertorié directement sur cette commune.
                    </p>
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
