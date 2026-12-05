import type { NextConfig } from "next";

/** The workspace API runs as a separate FastAPI process (it needs pyspark to
 *  speak Spark Connect's gRPC protocol). Proxying it under /api keeps the
 *  browser on one origin, so no CORS negotiation is involved. */
const API_TARGET = process.env.LAKEHOUSE_API_URL ?? "http://127.0.0.1:8090";

const nextConfig: NextConfig = {
  distDir: process.env.LAKEHOUSE_NEXT_DIST_DIR ?? ".next",
  // The dev overlay badge sits on top of the sidebar's collapse control.
  devIndicators: false,

  experimental: {
    // Rewrites buffer request bodies up to this size (10MB by default), which
    // would truncate landing-zone uploads on the Data Ingestion page. Keep it
    // in line with the API's LAKEHOUSE_MAX_UPLOAD_MB.
    proxyClientMaxBodySize: "512mb",
    // Turbopack's persistent cache database corrupts on the exFAT volume this
    // project lives on ("Failed to open database ... invalid digit found in
    // string" on the next build), so production builds start cold.
    turbopackFileSystemCacheForBuild: false,
  },

  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_TARGET}/api/:path*` }];
  },
};

export default nextConfig;
