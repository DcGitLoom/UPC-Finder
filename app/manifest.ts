import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Product Code Finder",
    short_name: "Code Finder",
    description: "Take a photo of a product with no code and get its product code.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0a3d91",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  };
}
