import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep server-only packages out of the client bundle.
  serverExternalPackages: ["pg", "@prisma/adapter-pg", "@temporalio/client"],
};

export default nextConfig;
