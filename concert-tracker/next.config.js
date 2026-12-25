/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pages are per-user and dynamic, so the default 50 MB in-memory response
  // cache would only hold RAM; anything cacheable still goes to disk
  cacheMaxMemorySize: 0,
  images: {
    // Resized images are cached on disk; bound it (LRU) and keep the variant
    // count low so a long-running container doesn't slowly fill its disk
    maximumDiskCacheSize: 50 * 1024 * 1024,
    minimumCacheTTL: 30 * 24 * 3600,
    deviceSizes: [640, 1080, 1920],
    imageSizes: [32, 128, 256, 384],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'www.concerts-metal.com',
        pathname: '/images/**',
      },
      {
        protocol: 'https',
        hostname: 'assets.fanart.tv',
        pathname: '/fanart/**',
      },
      {
        // Cover Art Archive files (Artist.imageSource 'coverart')
        protocol: 'https',
        hostname: 'archive.org',
        pathname: '/download/mbid-*/**',
      },
      {
        // Artists on Spotify
        protocol: 'https',
        hostname: 'i.scdn.co',
        pathname: '/image/**',
      },
      {
        // The icon of the link to an artist's page there
        protocol: 'https',
        hostname: 'cdn.last.fm',
      },
    ],
  },
  output: 'standalone',
  // The places the app knows the names of (lib/places.ts) are read at run time, by a path the tracer doesn't see
  outputFileTracingIncludes: {
    '*': ['./lib/places.tsv.gz'],
  },
  // Next's tracer pulls TypeScript (~9 MB) into the standalone bundle; the
  // production server never loads it
  outputFileTracingExcludes: {
    '*': ['node_modules/typescript/**'],
  },
  // `next dev` answers localhost only, and the address the app is opened at (.env.example)
  allowedDevOrigins: process.env.AUTH_URL ? [new URL(process.env.AUTH_URL).hostname] : [],
  // `next dev` would write instructions for coding agents into AGENTS.md, and a reminder to upgrade
  // stops a build that an agent runs. This project has its own.
  agentRules: false,
  experimental: { agentUpgrade: false },
}

module.exports = nextConfig
