import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Octo",
    short_name: "Octo",
    description: "Wallet-as-a-Service for stablecoins on Stellar.",
    start_url: "/",
    display: "standalone",
    background_color: "#0a0506",
    theme_color: "#0a0506",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
