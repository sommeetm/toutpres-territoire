import {
  CalendarDays,
  CloudSun,
  Footprints,
  Home,
  Settings,
  type LucideIcon,
} from "lucide-react";

type Univers = "accueil" | "services" | "balades" | "agenda" | "meteo";

const ITEMS: {
  key: Univers;
  label: string;
  href: string;
  icon: LucideIcon;
  actif: string;
}[] = [
  {
    key: "accueil",
    label: "Accueil",
    href: "https://toutpres.org/",
    icon: Home,
    actif: "bg-primary text-white shadow-xs",
  },
  {
    key: "services",
    label: "Services",
    href: "https://territoire.toutpres.org/somme/",
    icon: Settings,
    actif: "bg-territoire text-white shadow-xs",
  },
  {
    key: "balades",
    label: "Balades",
    href: "https://balades.toutpres.org/somme/",
    icon: Footprints,
    actif: "bg-balades text-white shadow-xs",
  },
  {
    key: "agenda",
    label: "Agenda",
    href: "https://sortir.toutpres.org/somme/",
    icon: CalendarDays,
    actif: "bg-amber text-white shadow-xs",
  },
  {
    key: "meteo",
    label: "Météo",
    href: "https://meteo.toutpres.org/somme/",
    icon: CloudSun,
    actif: "bg-meteo text-white shadow-xs",
  },
];

// Barre d'onglets inter-sites : la même sur tout l'écosystème, zone du pouce.
// Mode "nuit" pour la météo : <BottomNav active="meteo" nuit />
export default function BottomNav({
  active,
  nuit = false,
}: {
  active: Univers;
  nuit?: boolean;
}) {
  return (
    <nav
      aria-label="Navigation Tout près"
      className={`fixed inset-x-0 bottom-0 z-50 flex justify-around rounded-t-card border-t px-1.5 pt-2 shadow-card pb-[max(0.5rem,env(safe-area-inset-bottom))] ${
        nuit ? "bg-nuit-surface border-white/15" : "bg-surface border-line"
      }`}
    >
      {ITEMS.map(({ key, label, href, icon: Icon, actif }) => {
        const on = key === active;
        const style = on
          ? nuit
            ? "bg-nuit-accent text-nuit"
            : actif
          : nuit
          ? "text-nuit-soft hover:bg-white/5"
          : "text-ink-soft hover:bg-sable";

        return (
          <a
            key={key}
            href={href}
            aria-current={on ? "page" : undefined}
            className={`flex min-h-14 min-w-[60px] flex-col items-center justify-center gap-0.5 rounded-[18px] px-1.5 text-small font-display font-bold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 sm:min-w-[76px] sm:px-2 ${
              nuit
                ? "focus-visible:outline-nuit-accent"
                : "focus-visible:outline-primary"
            } ${style}`}
          >
            <Icon size={22} aria-hidden />
            {label}
          </a>
        );
      })}
    </nav>
  );
}
