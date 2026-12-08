import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { pipelineMode, temporalAddress } from "@/lib/pipeline/dispatch";
import { isDemo } from "@/lib/demo";

export const metadata: Metadata = {
  title: "ShipCheck",
  description: "AI document checks for cross-border shipments",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            ShipCheck
          </Link>
          <span className="muted tagline">Shipment document checks</span>
          <nav className="nav">
            <Link href="/">Shipments</Link>
            <Link href="/review">Review queue</Link>
            <Link href="/evals">Evals</Link>
          </nav>
        </header>
        {isDemo() && (
          <div className="demo-banner">
            Read-only demo with real results from the pipeline: browse shipments, findings, HS suggestions and evals.
            Uploads and AI calls are off here.{" "}
            {process.env.NEXT_PUBLIC_REPO_URL && <a href={process.env.NEXT_PUBLIC_REPO_URL}>Code and setup on GitHub →</a>}
          </div>
        )}
        <main className="container">{children}</main>
        {!isDemo() && (
          <footer className="container muted footer">
            Pipeline: {pipelineMode() === "temporal" ? `Temporal (${temporalAddress()})` : "inline (set PIPELINE_MODE=temporal to use Temporal)"}
          </footer>
        )}
      </body>
    </html>
  );
}
