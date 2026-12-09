import Link from "next/link";
import { CalendarDays } from "lucide-react";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export default function AllEventsButton({
  className = "",
}: {
  className?: string;
}) {
  return (
    <Link
      href="/"
      className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface hover:bg-amber-tint text-ink border border-line text-small font-display font-bold transition shrink-0 ${focusClass} ${className}`}
    >
      <CalendarDays className="w-4 h-4 text-agenda shrink-0" aria-hidden />
      <span>Tous les événements</span>
    </Link>
  );
}
