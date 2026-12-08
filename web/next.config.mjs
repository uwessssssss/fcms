/** @type {import('next').NextConfig} */
const nextConfig = {
  // Source maps in production hand the whole application's source to anyone
  // who opens the browser's developer tools. They were on (a template default).
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  distDir: process.env.DIST_DIR || '.next',

  // A type error stops the build. CI's `npx tsc --noEmit` is clean, so this
  // only refuses what that step would refuse, on any machine that builds.
  typescript: {
    ignoreBuildErrors: false,
  },

  eslint: {
    ignoreDuringBuilds: true,
  },

  // No screen loads an outside image. The template allowed four outside hosts
  // (stock photo sites and the builder's CDN) through Next's image proxy, which
  // let anyone use this server to fetch from them. None now.
  images: {
    remotePatterns: [],
    minimumCacheTTL: 60,
    qualities: [75, 85, 100],
  },

  // Basic hardening for a page that moves money: it cannot be framed by
  // another site (clickjacking a "Close shift" or "Approve"), the browser does
  // not guess content types, and addresses with ids are not sent to other sites.
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        // The full content security policy is set per request, with a nonce,
        // by src/middleware.ts.
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
      ],
    }];
  },
};
export default nextConfig;
