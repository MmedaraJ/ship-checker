import { NextResponse } from "next/server";

/**
 * Read-only demo mode (DEMO_MODE=true) for the public deployment: visitors can browse real,
 * pre-loaded results, but nothing can be uploaded, changed, or sent to a model, so the demo
 * costs nothing and can't be broken. Every route that changes data calls demoBlock() first.
 */
export const isDemo = () => process.env.DEMO_MODE === "true";

export const DEMO_MESSAGE = "This is a read-only demo. Clone the repo to run uploads and AI extraction locally.";

export function demoBlock(): NextResponse | null {
  return isDemo() ? NextResponse.json({ error: DEMO_MESSAGE }, { status: 403 }) : null;
}
