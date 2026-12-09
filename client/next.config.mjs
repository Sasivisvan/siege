/** @type {import('next').NextConfig} */

// The browser always calls same-origin /api/*; src/app/api/[...path]/route.ts
// proxies it to the Express server (API_PROXY_TARGET, read at runtime).

const nextConfig = {
  // Shared, dependency-free modules live in ../ai (risk engine, vision episodes)
  experimental: {
    externalDir: true,
  },
};

export default nextConfig;
