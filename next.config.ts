import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async redirects() {
    // Home becomes the dashboard in slice 14; until then founders land on the meetings list.
    return [{ source: "/", destination: "/meetings", permanent: false }];
  },
};

export default nextConfig;
