import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// Load the monorepo root .env (if present) so API_URL is shared with the API.
const rootEnv = resolve(import.meta.dirname, "../../.env");
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const apiUrl = process.env.API_URL ?? "http://127.0.0.1:3001";

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (infrastructure/docker/web.Dockerfile).
  output: "standalone",
  // Trace dependencies from the monorepo root (pnpm workspace).
  outputFileTracingRoot: resolve(import.meta.dirname, "../.."),
  poweredByHeader: false,
  // The dev tools indicator styles itself inline, which our nonce CSP
  // (ADR-037, no 'unsafe-inline') blocks: it rendered as a broken grey box.
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // The browser only talks to Next.js; /api/* is proxied to the NestJS API,
  // so no CORS configuration is needed and the API stays on localhost.
  // /raw/<ns>/<repo>/<ref>/<path> serves file content from the API with its
  // sandbox headers (ADR-020); beforeFiles so it never reaches the
  // /[namespace]/[repo] pages. Nginx does the same in production.
  // Git Smart HTTP (ADR-032): exactly three patterns go to the API's /git
  // routes (query string kept); any other *.git path ends in a 404 page.
  // "dashboard" is a reserved name (no user can have it); the home page is the dashboard.
  async redirects() {
    return [{ source: "/dashboard", destination: "/", permanent: false }];
  },
  async rewrites() {
    const gitRepo = ":namespace/:repo([^/]+\\.git)";
    return {
      beforeFiles: [
        { source: "/raw/:namespace/:repo/:spec*", destination: `${apiUrl}/api/v1/repos/:namespace/:repo/raw/:spec*` },
        ...["info/refs", "git-upload-pack", "git-receive-pack"].map((path) => ({
          source: `/${gitRepo}/${path}`,
          destination: `${apiUrl}/git/:namespace/:repo/${path}`,
        })),
      ],
      afterFiles: [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }],
      fallback: [],
    };
  },
};

export default nextConfig;
