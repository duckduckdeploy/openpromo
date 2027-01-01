import type { NextConfig } from "next";

const apiUrl = process.env.API_URL ?? "http://localhost:4100";

const config: NextConfig = {
  // No Next.js badge in the corner of the dashboard during development (it ends up in screenshots).
  devIndicators: false,
  transpilePackages: ["@openpromo/shared", "@openpromo/hybridapi"],
  // Uploads (photos, clips, music) are streamed to the API; the default 10 MB proxy limit is too small.
  experimental: { proxyClientMaxBodySize: "200mb" },
  // The browser only ever talks to this origin; /api is forwarded to the API server.
  // No framing: the consent page approves connections with one click.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
};

export default config;
