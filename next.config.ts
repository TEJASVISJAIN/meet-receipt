import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async redirects() {
    // Home becomes the dashboard in slice 14; until then founders land on settings.
    return [{ source: "/", destination: "/settings", permanent: false }];
  },
};

export default nextConfig;
