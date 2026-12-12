import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Compass, MapPin } from "lucide-react";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export default function TerritoireHomePage() {
  return (
    <div className="bg-sable text-ink font-sans">
      <header className="bg-gradient-to-br from-primary via-somme-lagoon to-meteo text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3.5 min-w-0">
              <a
                href="https://toutpres.org/"
                aria-label="Accueil Tout près ! dans la Somme"
                className={`min-h-11 min-w-11 shrink-0 rounded-full overflow-hidden flex items-center justify-center ${focusClass}`}
              >
                <img
                  src="/logo-toutpres.svg"
                  alt="Tout près ! dans la Somme"
                  className="w-11 h-11 rounded-full object-cover"
                />
              </a>
              <a
                href="https://toutpres.org/"
                className={`font-display text-xl sm:text-2xl font-extrabold leading-none tracking-tight text-white hover:text-amber-tint transition rounded-control py-1 ${focusClass}`}
              >
                Tout près ! dans la Somme
              </a>
            </div>

            <a
              href="https://toutpres.org/"
              className={`min-h-11 inline-flex items-center gap-1.5 px-4 py-2 rounded-control bg-surface/95 hover:bg-surface text-ink text-small font-display font-bold transition shrink-0 shadow-xs ${focusClass}`}
            >
              <ArrowLeft className="w-4 h-4 text-amber" aria-hidden />
              <span>Retour au portail</span>
            </a>
          </div>

          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface/15 text-white text-small font-display font-bold mb-2.5">
              <Compass className="w-4 h-4 text-amber-tint shrink-0" aria-hidden />
              <span>Territoire &amp; Vie pratique</span>
            </div>
            <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
              Communes &amp; services de proximité
            </h1>
            <p className="text-body text-white/90 mt-1.5 max-w-2xl leading-relaxed">
              Retrouvez les repères pratiques de votre commune : mairies, France
              Services, démarches et accueil local.
            </p>
          </div>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-somme-lagoon" />
      </header>

      <main className="max-w-6xl mx-auto px-4 py-6 sm:py-8">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Link
            href="/somme/"
            className={`group rounded-card bg-surface border border-line hover:border-territoire p-6 sm:p-7 shadow-card transition flex flex-col justify-between ${focusClass}`}
          >
            <div>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-territoire-tint text-territoire text-small font-display font-bold">
                  Actif • 771 communes
                </span>
                <span className="text-small font-display font-bold text-primary">
                  Département 80
                </span>
              </div>

              <h2 className="font-display text-h2 font-bold text-ink mt-4 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-territoire shrink-0" aria-hidden />
                <span>Somme (80)</span>
              </h2>
              <p className="text-body text-ink-soft mt-2">
                Recherche par commune ou géolocalisation autour de vous : mairies,
                services publics et démarches de proximité du département.
              </p>
            </div>

            <div className="mt-6 pt-4 border-t border-line flex items-center justify-between text-body font-display font-bold text-primary">
              <span>Explorer les communes de la Somme</span>
              <ArrowUpRight
                className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                aria-hidden
              />
            </div>
          </Link>

          <div className="rounded-card bg-surface border border-line p-6 sm:p-7 shadow-card flex flex-col justify-between opacity-90">
            <div>
              <span className="inline-flex items-center px-3 py-1 rounded-full bg-amber-tint text-amber-ink text-small font-display font-bold">
                Prochainement
              </span>
              <h2 className="font-display text-h2 font-bold text-ink mt-4">
                Départements voisins
              </h2>
              <p className="text-body text-ink-soft mt-2">
                Extension progressive prévue vers l&apos;Oise (60), l&apos;Aisne (02), le
                Pas-de-Calais (62) et la Seine-Maritime (76).
              </p>
            </div>
            <p className="mt-6 pt-4 border-t border-line text-small font-semibold text-ink-soft">
              Architecture multi-départements prête
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
