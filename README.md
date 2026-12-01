# Ruby Smythe portfolio

A static Astro portfolio for Ruby Smythe's tattoo, drawing, and painting work.

## Commands

    corepack pnpm install
    corepack pnpm check
    corepack pnpm build
    corepack pnpm exec astro dev --background

Use the Astro dev status, logs, and stop commands through Corepack's pnpm to
manage the background development server.

## Artwork media (Cloudflare R2 + Worker)

Artwork masters and pre-baked responsive AVIF/WebP variants live in Cloudflare R2
(`byrubydesigns-media`) and are served through the `worker/` edge Worker
(`https://media.byrubydesigns.workers.dev`), which negotiates `Accept: image/avif`
with immutable caching.

To add or update artwork (requires `CLOUDFLARE_API_TOKEN` with `Account Settings: Read`
and `Workers R2 Storage: Edit`):

    corepack pnpm media:sync -- path/to/new-photo.jpg --slug painting-11

To rebuild all variants from archived `masters/` in R2 after changing widths or quality:

    corepack pnpm media:sync -- --rebuild --force

To deploy changes to `worker/src/index.js` (also needs `Workers Scripts: Edit`):

    corepack pnpm worker:deploy
