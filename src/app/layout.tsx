import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://territoire.toutpres.org"),
  title: "Territoire & Vie pratique — Tout près !",
  description:
    "Communes, marchés hebdomadaires, services publics et repères de proximité.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="fr" className="bg-[#07111F]">
      <body className="min-h-screen flex flex-col bg-gradient-to-b from-[#07111F] via-[#091424] to-[#0B1728] text-slate-100 antialiased selection:bg-[#31C6FF]/30 selection:text-white">
        <main className="flex-1">{children}</main>

        <footer className="bg-[#07111F] border-t border-white/10 text-slate-300 py-8 px-4">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <p className="font-bold text-white text-sm">
                Tout près !{" "}
                <span className="text-[#31C6FF] font-semibold">• Territoire &amp; Vie pratique</span>
              </p>
              <p className="text-xs text-slate-300/80 mt-1">
                Les services utiles de votre quotidien, au même endroit.
              </p>
            </div>
            <p className="text-xs text-slate-400">© 2026 Tout près !</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
