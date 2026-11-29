import type { Metadata } from "next";
import Link from "next/link";
import { theme, themeCss } from "@/theme.config";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: theme.venueName, template: `%s · ${theme.shortName}` },
  description: theme.tagline,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {theme.fonts.importUrl && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
            {/* eslint-disable-next-line @next/next/no-page-custom-font */}
            <link rel="stylesheet" href={theme.fonts.importUrl} />
          </>
        )}
        <style dangerouslySetInnerHTML={{ __html: themeCss(theme) }} />
      </head>
      <body>
        <header className="site-header">
          <Link href="/" className="brand">
            <span className="marquee" aria-hidden>
              {theme.logoText}
            </span>
            <span className="brand-name">{theme.venueName}</span>
          </Link>
          <span className="tagline">{theme.tagline}</span>
        </header>
        <main>{children}</main>
        <footer className="site-footer">
          © {new Date().getFullYear()} {theme.venueName} · A fictional venue
        </footer>
      </body>
    </html>
  );
}
