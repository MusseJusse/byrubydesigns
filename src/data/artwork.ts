import type { MediaId } from "./media";

export type GalleryArtwork = {
  mediaId: MediaId;
  title: string;
  caption?: string;
  year?: 2022 | 2026;
  medium?: string;
  dimensions?: {
    width: number;
    height: number;
    unit: "mm" | "cm";
  };
};

type GalleryCategory = {
  id: string;
  label: string;
  intro: readonly string[];
  items: readonly GalleryArtwork[];
};

const tattooArtwork = [
  { mediaId: "tattoo-skull-and-rose", title: "Skull and rose" },
  { mediaId: "tattoo-floral-arrangement", title: "Floral arrangement" },
  { mediaId: "tattoo-spotted-moth", title: "Spotted moth" },
  { mediaId: "tattoo-butterfly", title: "Butterfly" },
  { mediaId: "tattoo-peacock-butterfly", title: "Peacock butterfly" },
  {
    mediaId: "tattoo-inkdependent-studio-1",
    title: "Inkdependent Studio",
    caption: "Studio photograph",
  },
  {
    mediaId: "tattoo-inkdependent-studio-2",
    title: "Inkdependent Studio",
    caption: "Studio photograph",
  },
  { mediaId: "tattoo-bird-in-flight", title: "Bird in flight" },
  { mediaId: "tattoo-iris-memorial", title: "Iris memorial" },
  { mediaId: "tattoo-sun-and-moon", title: "Sun and moon" },
  { mediaId: "tattoo-floral-back-piece", title: "Floral back piece" },
  { mediaId: "tattoo-kereru", title: "Kererū" },
  {
    mediaId: "tattoo-hibiscus-and-sunflower",
    title: "Hibiscus and sunflower",
  },
] as const satisfies readonly GalleryArtwork[];

const drawingArtwork = [
  { mediaId: "drawing-01", title: "Panther and flowers" },
  { mediaId: "drawing-02", title: "Swallow and flowers" },
  { mediaId: "drawing-03", title: "Floral and insect studies" },
  { mediaId: "drawing-04", title: "Rose and dragonfly" },
  { mediaId: "drawing-05", title: "Birds in flight" },
  { mediaId: "drawing-06", title: "Floral pair" },
  { mediaId: "drawing-07", title: "Butterfly studies" },
  { mediaId: "drawing-08", title: "Floral wreath" },
  { mediaId: "drawing-10", title: "Peony" },
  { mediaId: "drawing-11", title: "Bramble blossom and bee" },
  { mediaId: "drawing-12", title: "Bird and blossom" },
  { mediaId: "drawing-13", title: "Flash studies" },
  { mediaId: "drawing-15", title: "Tiger" },
  { mediaId: "drawing-16", title: "Butterfly, skull and rose studies" },
  { mediaId: "drawing-17", title: "Floral studies" },
  { mediaId: "drawing-18", title: "Pair of birds and blossoms" },
  { mediaId: "drawing-19", title: "Bird and flower" },
  { mediaId: "drawing-20", title: "Skull and rose" },
  { mediaId: "drawing-21", title: "Butterfly studies" },
  { mediaId: "drawing-25", title: "Moths and pollinators" },
  { mediaId: "drawing-26", title: "Botanical flash studies" },
  { mediaId: "drawing-27", title: "Figurative flash studies" },
] as const satisfies readonly GalleryArtwork[];

const paintingArtwork = [
  {
    mediaId: "painting-01",
    title: "A Gift",
    medium: "Gouache and graphite on paper",
    dimensions: { width: 420, height: 594, unit: "mm" },
    year: 2026,
  },
  {
    mediaId: "painting-02",
    title: "The Waterlilies",
    medium: "Gouache on paper",
    dimensions: { width: 420, height: 594, unit: "mm" },
    year: 2026,
  },
  {
    mediaId: "painting-03",
    title: "The Peonies",
    medium: "Gouache on paper",
    dimensions: { width: 420, height: 594, unit: "mm" },
    year: 2026,
  },
  {
    mediaId: "painting-08",
    title: "Irises and Daffodils revisited",
    medium: "Gouache on paper",
    dimensions: { width: 210, height: 296, unit: "mm" },
    year: 2026,
  },
  {
    mediaId: "painting-09",
    title: "The Sisters",
    medium: "Gouache on paper",
    dimensions: { width: 420, height: 594, unit: "mm" },
    year: 2026,
  },
  {
    mediaId: "painting-10",
    title: "Morning Glory",
    medium: "Gouache on handmade cotton rag paper",
    dimensions: { width: 240, height: 360, unit: "mm" },
    year: 2026,
  },
  { mediaId: "painting-04", title: "Kererū", year: 2022 },
  { mediaId: "painting-05", title: "Kākā", year: 2022 },
  { mediaId: "painting-06", title: "Tūī", year: 2022 },
  { mediaId: "painting-07", title: "Bird studies", year: 2022 },
] as const satisfies readonly GalleryArtwork[];

export const selectedArtworkIds = [
  "tattoo-iris-memorial",
  "painting-02",
  "tattoo-skull-and-rose",
] as const satisfies readonly MediaId[];

export const studioFeature = {
  mediaId: "studio-painting-table",
  title: "At the painting table",
  caption: "Studio photograph",
} as const satisfies GalleryArtwork;

export const aboutPortraitId = "about-ruby-painting" as const satisfies MediaId;

export const galleryCategories = [
  {
    id: "tattoo",
    label: "Tattoos",
    intro: [
      "Trained in Auckland and tattooing since 2022, now at Inkdependent Studio near Haymarket in Edinburgh. Fully licensed for custom work and my own fine-line black-and-grey designs.",
    ],
    items: tattooArtwork,
  },
  {
    id: "drawings",
    label: "Drawings",
    intro: [
      "Hand-sized ballpoint flash, available for tattooing. Flowers, moths, birds, and skulls shaded to sit naturally on the body.",
    ],
    items: drawingArtwork,
  },
  {
    id: "paintings",
    label: "Paintings",
    intro: [
      "“It’s all there, the strangeness, colour, exhilaration.” Rita Angus",
    ],
    items: paintingArtwork,
  },
] as const satisfies readonly GalleryCategory[];

export type GalleryCategoryId = (typeof galleryCategories)[number]["id"];
