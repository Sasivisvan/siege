/** @type {import('next').NextConfig} */

// The browser always calls same-origin /api/* and Next proxies it to the
// Express server. One origin means no CORS, and it is the URL Safe Exam
// Browser hashes into its X-SafeExamBrowser-* request headers.
const API_PROXY_TARGET = process.env.API_PROXY_TARGET || 'http://localhost:5000';

const nextConfig = {
  // Shared, dependency-free modules live in ../ai (risk engine, vision episodes)
  experimental: {
    externalDir: true,
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_PROXY_TARGET}/api/:path*` }];
  },
};

export default nextConfig;
