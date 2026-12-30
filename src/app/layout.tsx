import type { Metadata } from "next";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Road Intelligence | Global infrastructure observatory",
  description: "Geospatial intelligence for road infrastructure and traffic events."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" charSet="utf-8">
      <body>{children}</body>
    </html>
  );
}
