export const MEDIA_ORIGIN = (
  import.meta.env.PUBLIC_MEDIA_ORIGIN || "https://media.byrubydesigns.workers.dev"
).replace(/\/+$/, "");

export function mediaBaseUrl(slug: string, hash: string) {
  return `${MEDIA_ORIGIN}/art/${slug}/${hash}/`;
}

export function mediaUrl(slug: string, hash: string, width: number) {
  return `${MEDIA_ORIGIN}/art/${slug}/${hash}/${width}`;
}

export function mediaUrlPrefix(src: string) {
  const slash = src.lastIndexOf("/");
  return slash === -1 ? "" : src.slice(0, slash + 1);
}

export function parseMediaWidths(attr: string | null | undefined): number[] {
  if (!attr) return [];
  return attr
    .split(",")
    .map((part) => Number(part))
    .filter((w) => Number.isFinite(w) && w > 0);
}

export function gridWidthsFor(widths: readonly number[]): number[] {
  const inRange = widths.filter((w) => w >= 360 && w <= 1440);
  if (inRange.length) return inRange;
  return widths.length ? [widths[widths.length - 1]] : [];
}

export function lightboxWidthsFor(widths: readonly number[]): number[] {
  const inRange = widths.filter((w) => w >= 720);
  if (inRange.length) return inRange;
  return widths.length ? [widths[widths.length - 1]] : [];
}

export function thumbWidthFor(widths: readonly number[]): number | undefined {
  return widths[0];
}

export function fallbackSrcWidthFor(widths: readonly number[]): number {
  const atOrBelow720 = widths.filter((w) => w <= 720);
  return atOrBelow720[atOrBelow720.length - 1] ?? widths[widths.length - 1] ?? 720;
}

export function compactFallbackWidthsFor(widths: readonly number[]): number[] {
  const grid = gridWidthsFor(widths);
  if (grid.length <= 2) return grid;
  const mobile = grid.find((w) => w >= 480) ?? grid[0];
  const desktop = [...grid].reverse().find((w) => w <= 1080) ?? grid[grid.length - 1];
  return Array.from(new Set([mobile, desktop]));
}

export function buildSrcset(prefix: string, widths: readonly number[]) {
  if (!prefix || !widths.length) return "";
  return widths.map((w) => `${prefix}${w} ${w}w`).join(", ");
}

export function buildGridSrcset(img: HTMLImageElement) {
  const prefix = mediaUrlPrefix(img.getAttribute("src") ?? "");
  const widths = parseMediaWidths(img.dataset.mediaWidths);
  return buildSrcset(prefix, gridWidthsFor(widths));
}
