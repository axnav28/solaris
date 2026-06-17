/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "sdo.gsfc.nasa.gov" },
      { protocol: "https", hostname: "services.swpc.noaa.gov" },
    ],
  },
};

export default nextConfig;
