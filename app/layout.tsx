import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "SOLARIS | Mission Control — NavIC Satellite Protection",
  description:
    "Simulation-Driven Satellite Protection for the Age of Solar Storms. Real-time NavIC constellation monitoring fused with NOAA space weather.",
  keywords: ["NavIC", "satellite", "space weather", "ISRO", "NOAA", "solar storm", "mission control"],
  metadataBase: new URL("https://solaris.vercel.app"),
  openGraph: {
    title: "SOLARIS | Mission Control",
    description: "Not a forecast. A decision.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "SOLARIS | Mission Control",
    description: "Not a forecast. A decision.",
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#020406",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
