/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
  // nginx proxies /api/* and /ws/* to the backend services, so no rewrites here.
};

export default nextConfig;
