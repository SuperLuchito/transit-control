import type { NextConfig } from "next";

const basePath = process.env.NEXT_PUBLIC_DEMO_BASE;
const config: NextConfig = {
  devIndicators: false,
  ...(basePath ? { output: "export", basePath, trailingSlash: true } : {}),
};
export default config;
