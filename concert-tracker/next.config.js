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
  // Next's tracer pulls TypeScript (~9 MB) into the standalone bundle; the
  // production server never loads it
  outputFileTracingExcludes: {
    '*': ['node_modules/typescript/**'],
  },
  // `next dev` opened from another device at home or over Tailscale (docker-compose.dev.yml):
  // for any address but localhost Next.js wants to be told
  allowedDevOrigins: ['192.168.*.*', '10.*.*.*', '100.*.*.*', '**.ts.net'],
  // `next dev` would write instructions for coding agents into AGENTS.md, and a reminder to upgrade
  // stops a build that an agent runs. This project has its own.
  agentRules: false,
  experimental: { agentUpgrade: false },
}

module.exports = nextConfig
