// @ts-check
import { defineConfig } from "astro/config";
import vercel from "@astrojs/vercel";
import sitemap from "@astrojs/sitemap";

export default defineConfig({
  output: "static",
  site: "https://www.byrubydesigns.com",
  adapter: vercel(),
  integrations: [sitemap()],
});
