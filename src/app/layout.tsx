import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Nunito, Inter } from "next/font/google";
import "./globals.css";
import AppHeader from "@/components/AppHeader";
import BottomNav from "@/components/BottomNav";

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["700", "800"],
  variable: "--font-nunito",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://territoire.toutpres.org"),
  title: "Territoire & Vie pratique — Tout près ! dans la Somme",
  description:
    "Communes, marchés hebdomadaires, services publics et repères de proximité dans la Somme.",
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="fr" className={`${nunito.variable} ${inter.variable}`}>
      <body className="min-h-screen flex flex-col bg-sable pb-24 font-sans text-body text-ink antialiased">
        <AppHeader active="services" showBackToPortal={true} />

        <main className="flex-1">{children}</main>

        <footer className="bg-surface border-t border-line text-ink-soft py-8 px-4">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <p className="font-display font-bold text-ink text-body">
                Tout près ! dans la Somme{" "}
                <span className="text-primary font-semibold">
                  • Territoire &amp; Vie pratique
                </span>
              </p>
              <p className="text-small text-ink-soft mt-1">
                Les services utiles de votre quotidien dans la Somme, au même endroit.
              </p>
            </div>
            <p className="text-small text-ink-soft">© 2026 Tout près ! dans la Somme</p>
          </div>
        </footer>

        <BottomNav active="services" />
      </body>
    </html>
  );
}
