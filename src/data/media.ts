import manifest from "./media-manifest.json";

export type MediaId = keyof typeof manifest.items;

export type MediaEntry = {
  readonly hash: string;
  readonly width: number;
  readonly height: number;
  readonly widths: readonly number[];
  readonly masterKey?: string;
  readonly masterExt: string;
};

const items: Record<MediaId, MediaEntry> = manifest.items;

export function getMedia(id: MediaId): MediaEntry {
  const entry = items[id];
  if (!entry) throw new Error(`Media entry is missing from manifest: ${id}`);
  return entry;
}
