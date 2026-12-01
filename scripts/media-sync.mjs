#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { getCloudflareAuth, r2Get, r2Put } from "./lib/cloudflare.mjs";

const MANIFEST_PATH = path.resolve("src/data/media-manifest.json");
const LOCK_PATH = `${MANIFEST_PATH}.lock`;
const SLUG_RE = /^[a-z0-9-]+$/;
const BASE_WIDTHS = [160, 360, 480, 720, 1080, 1440, 1800];
const MAX_WIDTH = 1800;
const AVIF_OPTIONS = { quality: 62, effort: 5, chromaSubsampling: "4:2:0" };
const WEBP_OPTIONS = { quality: 82, effort: 6 };
const ENCODER_SIGNATURE = JSON.stringify({
  v: 1,
  avif: AVIF_OPTIONS,
  webp: WEBP_OPTIONS,
});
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

function assertValidSlug(slug, sourceLabel) {
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid slug "${slug}"${sourceLabel ? ` for ${sourceLabel}` : ""}: must match ${SLUG_RE}`,
    );
  }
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
    .update(ENCODER_SIGNATURE)
    .update(":")
    .update(buffer)
    .digest("hex")
    .slice(0, 10);
}

function orientedDimensions(meta) {
  return {
    width: meta.autoOrient?.width ?? meta.width ?? 0,
    height: meta.autoOrient?.height ?? meta.height ?? 0,
  };
}

async function readManifest() {
  try {
    const raw = await fs.readFile(MANIFEST_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.items || typeof parsed.items !== "object") {
      throw new Error(`Invalid manifest structure in ${MANIFEST_PATH}`);
    }
    return { items: parsed.items };
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { items: {} };
    }
    throw err;
  }
}

async function writeManifest(manifest) {
  const sortedItems = Object.fromEntries(
    Object.entries(manifest.items).sort(([a], [b]) => a.localeCompare(b)),
  );
  const out = { items: sortedItems };
  await fs.mkdir(path.dirname(MANIFEST_PATH), { recursive: true });
  const tmpPath = `${MANIFEST_PATH}.tmp.${process.pid}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(out, null, 2)}\n`);
  await fs.rename(tmpPath, MANIFEST_PATH);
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

async function encodeVariants(rawBuffer, widths) {
  const base = sharp(rawBuffer).rotate().toColorspace("srgb");
  return Promise.all(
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
}

function readFlagValue(argv, index, flag) {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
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
    if (arg === "--") continue;
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--rebuild") args.rebuild = true;
    else if (arg === "--slug") {
      args.slug = readFlagValue(argv, i, "--slug");
      i += 1;
    } else if (arg === "--map") {
      args.mapFile = readFlagValue(argv, i, "--map");
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage:
  node scripts/media-sync.mjs <file-or-dir>... [--slug <name>] [--force] [--dry-run]
  node scripts/media-sync.mjs --map <mapping.json> [--force] [--dry-run]
  node scripts/media-sync.mjs --rebuild [--force] [--dry-run]`);
      process.exit(0);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      args.inputs.push(arg);
    }
  }
  return args;
}

async function acquireManifestLock() {
  await fs.mkdir(path.dirname(MANIFEST_PATH), { recursive: true });
  let handle;
  let created = false;
  try {
    handle = await fs.open(LOCK_PATH, "wx");
    created = true;
    await handle.writeFile(`${process.pid}\n`);
  } catch (err) {
    if (created) {
      await fs.rm(LOCK_PATH, { force: true }).catch(() => {});
    }
    if (err?.code === "EEXIST") {
      throw new Error(
        `Another media:sync process holds ${LOCK_PATH}. Wait for it to finish (or remove the stale lock file) and retry.`,
      );
    }
    throw err;
  } finally {
    await handle?.close();
  }
  return async () => {
    await fs.rm(LOCK_PATH, { force: true });
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const releaseLock = args.dryRun ? null : await acquireManifestLock();
  try {
    await runSync(args);
  } finally {
    await releaseLock?.();
  }
}

async function runSync(args) {
  const manifest = await readManifest();
  const auth = !args.dryRun || args.rebuild ? await getCloudflareAuth() : null;

  /** @type {Array<{ slug: string, ext: string, sourceLabel: string, existingMasterKey?: string, loadBuffer: () => Promise<Buffer> }>} */
  const jobs = [];

  if (args.rebuild) {
    for (const [slug, entry] of Object.entries(manifest.items)) {
      assertValidSlug(slug, "media-manifest.json");
      const ext = entry.masterExt || "webp";
      const sourceMasterKey = entry.masterKey || `masters/${slug}.${ext}`;
      jobs.push({
        slug,
        ext,
        sourceLabel: sourceMasterKey,
        existingMasterKey: sourceMasterKey,
        loadBuffer: () => r2Get(auth, sourceMasterKey),
      });
    }
  } else if (args.mapFile) {
    const mapping = JSON.parse(
      await fs.readFile(path.resolve(args.mapFile), "utf8"),
    );
    for (const [slug, filePath] of Object.entries(mapping)) {
      assertValidSlug(slug, filePath);
      const abs = path.resolve(filePath);
      const ext = path.extname(abs).slice(1).toLowerCase();
      jobs.push({
        slug,
        ext,
        sourceLabel: filePath,
        loadBuffer: () => fs.readFile(abs),
      });
    }
  } else {
    const files = await collectFiles(args.inputs);
    if (!files.length) {
      throw new Error(
        "No input images found. Pass file/directory paths, --map, or --rebuild.",
      );
    }
    if (args.slug && files.length !== 1) {
      throw new Error("--slug can only be used with a single input file.");
    }
    for (const file of files) {
      const ext = path.extname(file).slice(1).toLowerCase();
      const slug = args.slug || slugify(path.basename(file, path.extname(file)));
      assertValidSlug(slug, file);
      jobs.push({
        slug,
        ext,
        sourceLabel: file,
        loadBuffer: () => fs.readFile(file),
      });
    }
  }

  const seenSlugs = new Map();
  for (const job of jobs) {
    if (seenSlugs.has(job.slug)) {
      throw new Error(
        `Duplicate slug "${job.slug}" from "${seenSlugs.get(job.slug)}" and "${job.sourceLabel}".`,
      );
    }
    seenSlugs.set(job.slug, job.sourceLabel);
  }

  let processed = 0;
  let skipped = 0;
  let totalAvifBytes = 0;
  let totalWebpBytes = 0;

  for (const job of jobs) {
    const raw = await job.loadBuffer();
    const { width, height } = orientedDimensions(await sharp(raw).metadata());
    if (!width || !height) {
      throw new Error(`Invalid dimensions for ${job.slug}`);
    }

    const hash = contentHash(raw);
    const widths = widthsFor(width);
    const masterKey = `masters/${job.slug}/${hash}.${job.ext}`;
    const existing = manifest.items[job.slug];

    if (
      !args.force &&
      existing &&
      existing.hash === hash &&
      existing.width === width &&
      existing.height === height &&
      existing.masterKey === masterKey &&
      JSON.stringify(existing.widths) === JSON.stringify(widths)
    ) {
      skipped += 1;
      continue;
    }

    const variants = await encodeVariants(raw, widths);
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
      if (job.existingMasterKey !== masterKey) {
        uploadTasks.push(() =>
          r2Put(
            auth,
            masterKey,
            raw,
            MIME_BY_EXT[job.ext] || "application/octet-stream",
          ),
        );
      }
      for (const v of variants) {
        uploadTasks.push(() =>
          r2Put(auth, `art/${job.slug}/${hash}/${v.width}.avif`, v.avif, "image/avif"),
        );
        uploadTasks.push(() =>
          r2Put(auth, `art/${job.slug}/${hash}/${v.width}.webp`, v.webp, "image/webp"),
        );
      }
      await runPool(uploadTasks, UPLOAD_CONCURRENCY);
    }

    manifest.items[job.slug] = {
      hash,
      width,
      height,
      widths,
      masterKey,
      masterExt: job.ext,
    };
    if (!args.dryRun) {
      await writeManifest(manifest);
    }
    processed += 1;

    const kb = (b) => `${Math.round(b / 1024)}KB`;
    console.log(
      `${args.dryRun ? "[dry-run] " : ""}${job.slug}  ${width}x${height}  hash=${hash}  widths=[${widths.join(",")}]  avif=${kb(itemAvif)}  webp=${kb(itemWebp)}`,
    );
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
