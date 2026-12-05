"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Clock,
  Compass,
  ExternalLink,
  LocateFixed,
  MapPin,
  Phone,
  Search,
  ShoppingBag,
} from "lucide-react";

interface MarcheItem {
  nom: string;
  horaires: string;
  lieu: string;
}

interface DisplayMarcheItem extends MarcheItem {
  communeNom: string;
  distance: number;
}

interface ServiceItem {
  categorie: string;
  nom: string;
  adresse: string;
  telephone?: string;
  siteWeb?: string;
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
  marches: MarcheItem[];
  services: ServiceItem[];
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

const DAYS_FR: Record<string, string> = {
  mo: "Lundi",
  tu: "Mardi",
  we: "Mercredi",
  th: "Jeudi",
  fr: "Vendredi",
  sa: "Samedi",
  su: "Dimanche",
};

function formatOpeningHoursFr(raw?: string): string {
  if (!raw) return "Horaires à consulter sur place";

  const trimmed = raw.trim();
  if (trimmed === "24/7") return "Ouvert 24h/24 et 7j/7";
  if (
    /lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche/i.test(trimmed) &&
    !/\b(mo|tu|we|th|fr|sa|su)\b/i.test(trimmed)
  ) {
    return trimmed;
  }

  const parts = trimmed
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);

  const formattedParts = parts.map((part) => {
    let out = part;

    out = out.replace(
      /\b(mo|tu|we|th|fr|sa|su)\s*-\s*(mo|tu|we|th|fr|sa|su)\b/gi,
      (_, start, end) => {
        const d1 = DAYS_FR[start.toLowerCase()] || start;
        const d2 = DAYS_FR[end.toLowerCase()] || end;
        return `${d1} au ${d2}`;
      }
    );

    out = out.replace(/\b(mo|tu|we|th|fr|sa|su)\b/gi, (match) => {
      return DAYS_FR[match.toLowerCase()] || match;
    });

    out = out
      .replace(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g, "$1 – $2")
      .replace(/\boff\b/gi, "fermé")
      .replace(/\bclosed\b/gi, "fermé")
      .replace(/\bsunrise\b/gi, "lever du soleil")
      .replace(/\bsunset\b/gi, "coucher du soleil");

    return out.trim();
  });

  return formattedParts.join(" • ");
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

export default function TerritoireSommePage() {
  const [data, setData] = useState<TerritoirePayload | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [query, setQuery] = useState<string>("");
  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoInfo, setGeoInfo] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [liveMarches, setLiveMarches] = useState<DisplayMarcheItem[]>([]);
  const [marchesLoading, setMarchesLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/data/territoire-somme.json")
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

  const filteredCommunes = useMemo(() => {
    if (!data || !query.trim()) return [];
    const q = query.trim().toLowerCase();
    return data.communes
      .filter(
        (c) =>
          c.nom.toLowerCase().includes(q) ||
          c.codePostal.startsWith(q) ||
          c.secteur.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [data, query]);

  const commune = useMemo(() => {
    if (!data) return null;
    return data.communes.find((c) => c.id === selectedId) ?? data.communes[0] ?? null;
  }, [data, selectedId]);

  const staticNearbyMarches = useMemo<DisplayMarcheItem[]>(() => {
    if (!data || !commune) return [];
    if (commune.marches.length > 0) {
      return commune.marches.map((m) => ({
        ...m,
        communeNom: commune.nom,
        distance: 0,
      }));
    }
    const list: DisplayMarcheItem[] = [];
    for (const c of data.communes) {
      if (c.marches.length === 0) continue;
      const d = distanceKm(commune.lat, commune.lon, c.lat, c.lon);
      if (d <= 20) {
        for (const m of c.marches) {
          list.push({ ...m, communeNom: c.nom, distance: Math.round(d) });
        }
      }
    }
    return list.sort((a, b) => a.distance - b.distance).slice(0, 6);
  }, [data, commune]);

  useEffect(() => {
    if (!commune || staticNearbyMarches.length > 0) {
      setLiveMarches([]);
      setMarchesLoading(false);
      return;
    }

    let cancelled = false;
    setMarchesLoading(true);

    const overpassQuery = `
      [out:json][timeout:15];
      (
        node["amenity"="marketplace"](around:20000,${commune.lat},${commune.lon});
        way["amenity"="marketplace"](around:20000,${commune.lat},${commune.lon});
      );
      out center tags;
    `;

    fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(overpassQuery)}`,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json?.elements) return;
        const parsed: DisplayMarcheItem[] = (json.elements as Array<{
          lat?: number;
          lon?: number;
          center?: { lat: number; lon: number };
          tags?: Record<string, string>;
        }>)
          .map((el) => {
            const lat = el.lat ?? el.center?.lat;
            const lon = el.lon ?? el.center?.lon;
            if (!lat || !lon) return null;
            const d = Math.round(distanceKm(commune.lat, commune.lon, lat, lon));
            return {
              nom: el.tags?.name || "Marché local",
              horaires: el.tags?.opening_hours || "Horaires à consulter sur place",
              lieu:
                el.tags?.["addr:street"] ||
                el.tags?.["addr:place"] ||
                el.tags?.["addr:city"] ||
                "Centre-bourg",
              communeNom: el.tags?.["addr:city"] || commune.nom,
              distance: d,
            };
          })
          .filter((x): x is DisplayMarcheItem => Boolean(x))
          .sort((a, b) => a.distance - b.distance)
          .slice(0, 6);

        setLiveMarches(parsed);
      })
      .catch(() => {
        if (!cancelled) setLiveMarches([]);
      })
      .finally(() => {
        if (!cancelled) setMarchesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [commune, staticNearbyMarches]);

  const displayedMarches =
    staticNearbyMarches.length > 0 ? staticNearbyMarches : liveMarches;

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
              Communes &amp; repères dans la Somme
            </h1>
            <p className="text-sm sm:text-base text-slate-200/90 mt-1.5 max-w-2xl leading-relaxed">
              Recherchez parmi les {data?.departement.totalCommunes ?? 771} communes du 80
              ou activez votre position pour afficher les services et marchés de proximité.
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
                    placeholder="Rechercher une commune ou un code postal (ex : Hangest-en-Santerre, 80134...)"
                    className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-[#091524]/75 border border-white/15 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#31C6FF]"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleLocateMe}
                  disabled={geoLoading}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-2xl bg-[#167D67]/60 hover:bg-[#167D67] border border-emerald-300/40 text-xs font-extrabold text-white transition cursor-pointer shrink-0"
                >
                  <LocateFixed className="w-4 h-4 text-emerald-200" />
                  {geoLoading ? "Localisation..." : "Ma commune actuelle"}
                </button>
              </div>

              {filteredCommunes.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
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

            {/* Grille principale : Services & Marchés */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Services publics */}
              <article className="rounded-3xl bg-gradient-to-br from-[#275E78] to-[#1E4A5F] border border-[#31C6FF]/40 ring-1 ring-white/15 p-6 shadow-xl space-y-4">
                <div className="flex items-center gap-2">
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
                  <div className="space-y-3">
                    {commune.services.map((srv, idx) => {
                      const cleanUrl = normalizeExternalUrl(srv.siteWeb);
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

              {/* Marchés */}
              <article className="rounded-3xl bg-gradient-to-br from-[#1C987D] to-[#167D67] border border-emerald-200/35 ring-1 ring-white/15 p-6 shadow-xl space-y-4">
                <div className="flex items-center gap-2">
                  <div className="p-2.5 rounded-2xl bg-[#092B23]/55 border border-white/15 text-emerald-200">
                    <ShoppingBag className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-100">
                      Approvisionnement local
                    </p>
                    <h2 className="text-xl font-black text-white">
                      {commune.marches.length > 0
                        ? `Marchés — ${commune.nom}`
                        : `Marchés à proximité de ${commune.nom}`}
                    </h2>
                  </div>
                </div>

                {marchesLoading ? (
                  <p className="text-xs text-emerald-50/90">
                    Recherche des marchés à proximité...
                  </p>
                ) : displayedMarches.length > 0 ? (
                  <div className="space-y-3">
                    {displayedMarches.map((m, idx) => (
                      <div
                        key={idx}
                        className="rounded-2xl bg-[#092B23]/55 border border-white/15 p-4 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-black text-white">{m.nom}</p>
                          {m.distance > 0 && (
                            <span className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-950/70 text-emerald-100 border border-emerald-200/30">
                              {m.communeNom} • {m.distance} km
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-bold text-emerald-100 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-emerald-200 shrink-0" />
                          <span>{formatOpeningHoursFr(m.horaires)}</span>
                        </p>
                        <p className="text-xs text-emerald-50/90 flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-emerald-200 shrink-0" />
                          <span>{m.lieu}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-emerald-50/90">
                    Aucun marché hebdomadaire recensé dans un rayon de 20 km.
                  </p>
                )}
              </article>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
