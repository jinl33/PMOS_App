import type { MetadataRoute } from "next";
import { strings } from "@/lib/i18n/strings";

/** PWA manifest (SPEC §7): standalone, palette colors, 192/512 + maskable icons in public/icons. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: strings.en.appName,
    short_name: "PMOS",
    description: strings.en.pwaDescription,
    lang: "ko",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#FAF9F6",
    theme_color: "#FAF9F6",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
