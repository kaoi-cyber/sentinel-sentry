import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No Next.js dev badge in the corner (cleaner demos and screenshots).
  devIndicators: false,
  // The API routes read the deployed contract addresses from deployments/*.json at runtime.
  outputFileTracingIncludes: { "/api/**": ["./deployments/**", "./data/**"] },
};

export default nextConfig;
