import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "ShipCheck",
  description: "AI document checks for cross-border shipments",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            ShipCheck
          </Link>
          <span className="muted">Shipment document checks</span>
          <nav className="nav">
            <Link href="/">Shipments</Link>
            <Link href="/review">Review queue</Link>
            <Link href="/evals">Evals</Link>
          </nav>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
