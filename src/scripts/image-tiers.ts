export const GRID_WIDTH_LADDER = [
  360, 480, 640, 720, 1080, 1200, 1440,
] as const;
export const VERCEL_SIZES = [
  360, 480, 640, 720, 1080, 1200, 1440, 1600, 1800,
] as const;

export function snapToConfiguredSize(width: number, maxCap: number) {
  const target = Math.min(width, maxCap);
  return VERCEL_SIZES.find((size) => size >= target) ?? maxCap;
}

export function gridWidthsFor(naturalWidth: number, isDevEndpoint = false) {
  const cap = isDevEndpoint
    ? Math.min(naturalWidth, 1440)
    : snapToConfiguredSize(naturalWidth, 1440);
  const widths: number[] = GRID_WIDTH_LADDER.filter((w) => w < cap);
  widths.push(cap);
  return Array.from(new Set(widths));
}

export function imageVariantUrl(
  baseSrc: string,
  width: number,
  quality?: number,
) {
  if (!/[?&]w=\d+/.test(baseSrc)) return baseSrc;
  const resized = baseSrc.replace(/([?&]w=)\d+/, `$1${width}`);
  return quality === undefined
    ? resized
    : resized.replace(/([?&]q=)\d+/, `$1${quality}`);
}

export function buildGridSrcset(baseSrc: string, naturalWidth: number) {
  if (!/[?&]w=\d+/.test(baseSrc)) return "";
  const isDev = baseSrc.startsWith("/_image?");
  return gridWidthsFor(naturalWidth, isDev)
    .map((w) => `${imageVariantUrl(baseSrc, w)} ${w}w`)
    .join(", ");
}
