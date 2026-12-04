// Root layout: fonts, global styles and page metadata.
import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "ANSL Ground Control · Mission Control",
  icons: { icon: "/icon.svg" },
  description:
    "A unified workspace for multi-robot operations. Monitor, plan and explore with ANSL Ground Control.",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
