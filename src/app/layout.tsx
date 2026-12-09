import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import "./globals.css";
import BottomNav from "@/components/BottomNav";

export const metadata: Metadata = {
  metadataBase: new URL("https://territoire.toutpres.org"),
  title: "Territoire & Vie pratique — Tout près !",
  description:
    "Communes, marchés hebdomadaires, services publics et repères de proximité.",
};

const fontVars = {
  "--font-nunito": '"Nunito", system-ui, sans-serif',
  "--font-inter": '"Inter", system-ui, sans-serif',
} as CSSProperties;

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="fr" style={fontVars}>
      <body className="min-h-screen flex flex-col bg-sable pb-24 font-sans text-body text-ink antialiased">
        <main className="flex-1">{children}</main>

        <footer className="bg-surface border-t border-line text-ink-soft py-8 px-4">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <p className="font-display font-bold text-ink text-body">
                Tout près !{" "}
                <span className="text-primary font-semibold">
                  • Territoire &amp; Vie pratique
                </span>
              </p>
              <p className="text-small text-ink-soft mt-1">
                Les services utiles de votre quotidien, au même endroit.
              </p>
            </div>
            <p className="text-small text-ink-soft">© 2026 Tout près !</p>
          </div>
        </footer>

        <BottomNav active="services" />
      </body>
    </html>
  );
}
