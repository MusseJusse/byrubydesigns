#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const MANIFEST_PATH = path.resolve("src/data/media-manifest.json");
const DEFAULT_ORIGIN = "https://media.byrubydesigns.workers.dev";
const DEFAULT_BUCKET = "byrubydesigns-media";
const ENCODER_VERSION = "v1-a62-w82";
const BASE_WIDTHS = [160, 360, 480, 720, 1080, 1440, 1800];
const MAX_WIDTH = 1800;
const AVIF_OPTIONS = { quality: 62, effort: 5, chromaSubsampling: "4:2:0" };
const WEBP_OPTIONS = { quality: 82, effort: 6 };
const UPLOAD_CONCURRENCY = 8;

const IMAGE_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".avif",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
]);

const MIME_BY_EXT = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  heic: "image/heic",
  heif: "image/heif",
};

function slugify(name) {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function widthsFor(naturalWidth) {
  const cap = Math.min(naturalWidth, MAX_WIDTH);
  const widths = BASE_WIDTHS.filter((w) => w < cap);
  widths.push(cap);
  return Array.from(new Set(widths));
}

function contentHash(buffer) {
  return crypto
    .createHash("sha256")
    .update(ENCODER_VERSION)
    .update(":")
    .update(buffer)
    .digest("hex")
    .slice(0, 10);
}

async function readManifest() {
  try {
    const raw = await fs.readFile(MANIFEST_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return { origin: process.env.MEDIA_ORIGIN || DEFAULT_ORIGIN, items: {} };
  }
}

async function writeManifest(manifest) {
  const sortedItems = Object.fromEntries(
    Object.entries(manifest.items).sort(([a], [b]) => a.localeCompare(b)),
  );
  const out = {
    origin: manifest.origin || DEFAULT_ORIGIN,
    items: sortedItems,
  };
  await fs.mkdir(path.dirname(MANIFEST_PATH), { recursive: true });
  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(out, null, 2)}\n`);
}

async function getCloudflareAuth() {
  let token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token && process.env.CLOUDFLARE_API_TOKEN_FILE) {
    token = (
      await fs.readFile(process.env.CLOUDFLARE_API_TOKEN_FILE, "utf8")
    ).trim();
  }
  if (!token) {
    throw new Error(
      "Missing CLOUDFLARE_API_TOKEN (or CLOUDFLARE_API_TOKEN_FILE).",
    );
  }
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!accountId) {
    const res = await fetch("https://api.cloudflare.com/client/v4/accounts", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json();
    if (!res.ok || !json.success || !json.result?.length) {
      throw new Error(
        `Unable to resolve Cloudflare account ID (${res.status}): ${JSON.stringify(json.errors ?? json)}`,
      );
    }
    accountId = json.result[0].id;
  }
  const bucket = process.env.R2_BUCKET?.trim() || DEFAULT_BUCKET;
  return { token, accountId, bucket };
}

async function r2Put(auth, key, body, contentType, cacheControl) {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = `https://api.cloudflare.com/client/v4/accounts/${auth.accountId}/r2/buckets/${auth.bucket}/objects/${encodedKey}`;
  const headers = {
    Authorization: `Bearer ${auth.token}`,
    "Content-Type": contentType,
  };
  if (cacheControl) headers["Cache-Control"] = cacheControl;

  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const res = await fetch(url, { method: "PUT", headers, body });
      if (res.ok) return;
      const text = await res.text();
      if (res.status >= 500 || res.status === 429) {
        lastError = new Error(`R2 PUT ${key} failed (${res.status}): ${text}`);
      } else {
        throw new Error(`R2 PUT ${key} failed (${res.status}): ${text}`);
      }
    } catch (err) {
      lastError = err;
      if (attempt === 4) throw lastError;
    }
    await new Promise((r) => setTimeout(r, 300 * attempt));
  }
  throw lastError;
}

async function r2Get(auth, key) {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = `https://api.cloudflare.com/client/v4/accounts/${auth.accountId}/r2/buckets/${auth.bucket}/objects/${encodedKey}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  if (!res.ok) {
    throw new Error(`R2 GET ${key} failed (${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function runPool(tasks, concurrency) {
  let index = 0;
  async function worker() {
    while (index < tasks.length) {
      const current = index;
      index += 1;
      await tasks[current]();
    }
  }
  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    () => worker(),
  );
  await Promise.all(workers);
}

async function collectFiles(inputs) {
  const results = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    const stat = await fs.stat(abs);
    if (stat.isDirectory()) {
      const entries = await fs.readdir(abs, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(abs, entry.name);
        if (entry.isDirectory()) {
          results.push(...(await collectFiles([full])));
        } else if (IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) {
          results.push(full);
        }
      }
    } else if (IMAGE_EXTS.has(path.extname(abs).toLowerCase())) {
      results.push(abs);
    }
  }
  return results;
}

function orientedDimensions(meta) {
  return {
    width: meta.autoOrient?.width ?? meta.width ?? 0,
    height: meta.autoOrient?.height ?? meta.height ?? 0,
  };
}

async function encodeVariants(rawBuffer, widths) {
  const base = sharp(rawBuffer).rotate().toColorspace("srgb");
  const { width, height } = orientedDimensions(await sharp(rawBuffer).metadata());

  const variants = await Promise.all(
    widths.map(async (w) => {
      const resized = base
        .clone()
        .resize({ width: w, withoutEnlargement: true });
      const [avif, webp] = await Promise.all([
        resized.clone().avif(AVIF_OPTIONS).toBuffer(),
        resized.clone().webp(WEBP_OPTIONS).toBuffer(),
      ]);
      return { width: w, avif, webp };
    }),
  );
  return { width, height, variants };
}

function parseArgs(argv) {
  const args = {
    inputs: [],
    slug: undefined,
    mapFile: undefined,
    dryRun: false,
    force: false,
    rebuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--rebuild") args.rebuild = true;
    else if (arg === "--slug") args.slug = argv[++i];
    else if (arg === "--map") args.mapFile = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage:
  node scripts/media-sync.mjs <file-or-dir>... [--slug <name>] [--force] [--dry-run]
  node scripts/media-sync.mjs --map <mapping.json> [--force] [--dry-run]
  node scripts/media-sync.mjs --rebuild [--force] [--dry-run]`);
      process.exit(0);
    } else {
      args.inputs.push(arg);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = await readManifest();
  const auth = args.dryRun ? null : await getCloudflareAuth();

  /** @type {Array<{ slug: string, ext: string, loadBuffer: () => Promise<Buffer> }>} */
  const jobs = [];

  if (args.rebuild) {
    if (!auth) throw new Error("--rebuild requires Cloudflare credentials.");
    for (const [slug, entry] of Object.entries(manifest.items)) {
      const ext = entry.masterExt || "webp";
      jobs.push({
        slug,
        ext,
        loadBuffer: () => r2Get(auth, `masters/${slug}.${ext}`),
      });
    }
  } else if (args.mapFile) {
    const mapping = JSON.parse(await fs.readFile(path.resolve(args.mapFile), "utf8"));
    for (const [slug, filePath] of Object.entries(mapping)) {
      const abs = path.resolve(filePath);
      const ext = path.extname(abs).slice(1).toLowerCase();
      jobs.push({ slug, ext, loadBuffer: () => fs.readFile(abs) });
    }
  } else {
    const files = await collectFiles(args.inputs);
    if (!files.length) {
      console.error("No input images found. Pass file/directory paths, --map, or --rebuild.");
      process.exit(1);
    }
    if (args.slug && files.length !== 1) {
      throw new Error("--slug can only be used with a single input file.");
    }
    for (const file of files) {
      const ext = path.extname(file).slice(1).toLowerCase();
      const slug = args.slug || slugify(path.basename(file, path.extname(file)));
      if (!slug) throw new Error(`Could not derive slug for ${file}`);
      jobs.push({ slug, ext, loadBuffer: () => fs.readFile(file) });
    }
  }

  let processed = 0;
  let skipped = 0;
  let totalAvifBytes = 0;
  let totalWebpBytes = 0;

  for (const job of jobs) {
    const raw = await job.loadBuffer();
    const { width: naturalWidth, height: naturalHeight } = orientedDimensions(
      await sharp(raw).metadata(),
    );
    if (!naturalWidth || !naturalHeight) {
      throw new Error(`Invalid dimensions for ${job.slug}`);
    }

    const hash = contentHash(raw);
    const widths = widthsFor(naturalWidth);
    const existing = manifest.items[job.slug];

    if (
      !args.force &&
      existing &&
      existing.hash === hash &&
      existing.width === naturalWidth &&
      existing.height === naturalHeight &&
      JSON.stringify(existing.widths) === JSON.stringify(widths)
    ) {
      skipped += 1;
      continue;
    }

    const { width, height, variants } = await encodeVariants(raw, widths);
    let itemAvif = 0;
    let itemWebp = 0;
    for (const v of variants) {
      itemAvif += v.avif.length;
      itemWebp += v.webp.length;
    }
    totalAvifBytes += itemAvif;
    totalWebpBytes += itemWebp;

    if (!args.dryRun && auth) {
      const uploadTasks = [];
      if (!args.rebuild) {
        uploadTasks.push(() =>
          r2Put(
            auth,
            `masters/${job.slug}.${job.ext}`,
            raw,
            MIME_BY_EXT[job.ext] || "application/octet-stream",
          ),
        );
      }
      for (const v of variants) {
        uploadTasks.push(() =>
          r2Put(
            auth,
            `art/${job.slug}/${hash}/${v.width}.avif`,
            v.avif,
            "image/avif",
            "public, max-age=31536000, immutable",
          ),
        );
        uploadTasks.push(() =>
          r2Put(
            auth,
            `art/${job.slug}/${hash}/${v.width}.webp`,
            v.webp,
            "image/webp",
            "public, max-age=31536000, immutable",
          ),
        );
      }
      await runPool(uploadTasks, UPLOAD_CONCURRENCY);
    }

    manifest.items[job.slug] = {
      hash,
      width,
      height,
      widths,
      masterExt: job.ext,
    };
    processed += 1;

    const kb = (b) => `${Math.round(b / 1024)}KB`;
    console.log(
      `${args.dryRun ? "[dry-run] " : ""}${job.slug}  ${width}x${height}  hash=${hash}  widths=[${widths.join(",")}]  avif=${kb(itemAvif)}  webp=${kb(itemWebp)}`,
    );
  }

  if (!args.dryRun) {
    await writeManifest(manifest);
  }

  const mb = (b) => `${(b / 1048576).toFixed(2)}MB`;
  console.log(
    `\nDone: ${processed} synced, ${skipped} unchanged. Variants total: AVIF ${mb(totalAvifBytes)}, WebP ${mb(totalWebpBytes)}.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
