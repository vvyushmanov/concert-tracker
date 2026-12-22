import type { Metadata, Viewport } from "next";
import { Inter, Roboto_Condensed } from "next/font/google";
import "./globals.css";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { auth } from "@/auth";
import AppShell from "./components/AppShell";
import SessionProvider from "./components/SessionProvider";
import { KEEP_EARLY_CLICK } from "@/lib/earlyClick";

// Downloaded at build time and served by the app. `subsets` is only what is preloaded:
// the Latin Extended and Cyrillic files are there too, fetched when a page has such letters.
const sans = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const head = Roboto_Condensed({ subsets: ["latin"], variable: "--font-head", display: "swap" });

export const metadata: Metadata = {
  title: "Concert Tracker",
  description: "Track metal concerts from your favorite artists",
};

export const viewport: Viewport = {
  // Lets the bottom bar reach the screen's edge, under the phone's home indicator.
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await auth();

  return (
    <html lang="en" className={`${sans.variable} ${head.variable}`} suppressHydrationWarning>
      <body className="antialiased" id="app-body">
        <script dangerouslySetInnerHTML={{ __html: KEEP_EARLY_CLICK }} />
        <SessionProvider session={session}>
          <AppShell>{children}</AppShell>
        </SessionProvider>
      </body>
    </html>
  );
}
