import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second dev server (e.g. the LM Studio copy on port 3001) use its own
  // build folder, so two servers can run from this repo at once.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Server-side instrumentation file for OpenTelemetry
  serverExternalPackages: [
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/exporter-metrics-otlp-http",
  ],
};

export default nextConfig;
