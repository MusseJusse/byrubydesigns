import { lockDocumentScroll, requireElement } from "./dom";

const filters = Array.from(
  document.querySelectorAll<HTMLInputElement>('[name="artwork-filter"]'),
);
const imageButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-lightbox-open]"),
);
const gallery = requireElement<HTMLElement>("#work");
const collectionGrid = requireElement<HTMLElement>("#artwork-grid");
const categoryIntros = requireElement<HTMLElement>(".category-intros");
const filterControls = requireElement<HTMLElement>(".filter-controls");
const filterIndicator = requireElement<HTMLElement>("[data-filter-indicator]");
const lightbox = requireElement<HTMLDialogElement>("[data-lightbox]");
const lightboxBackdrop = requireElement<HTMLElement>(
  "[data-lightbox-backdrop]",
);
const lightboxStage = requireElement<HTMLElement>("[data-lightbox-stage]");
const lightboxViewport = requireElement<HTMLElement>(".lightbox-viewport");
const lightboxTrack = requireElement<HTMLElement>("[data-lightbox-track]");
const lightboxCaption = requireElement<HTMLElement>("[data-lightbox-caption]");
const lightboxCount = requireElement<HTMLElement>("[data-lightbox-count]");
const lightboxRail = requireElement<HTMLElement>("[data-lightbox-rail]");
const lightboxClose = requireElement<HTMLButtonElement>(
  "[data-lightbox-close]",
);
const lightboxPrevious = requireElement<HTMLButtonElement>(
  "[data-lightbox-previous]",
);
const lightboxNext = requireElement<HTMLButtonElement>("[data-lightbox-next]");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
const shortViewport = window.matchMedia("(max-height: 540px)");
const skipLink = requireElement<HTMLAnchorElement>(".skip-link");

// Enable immediate :active feedback on iOS Safari.
document.addEventListener("touchstart", () => {}, { passive: true });

// Cache static motion tokens once to avoid hot-path getComputedStyle reads.
const rootStyle = getComputedStyle(document.documentElement);
const DURATION_QUICK =
  Number.parseFloat(rootStyle.getPropertyValue("--duration-quick")) || 150;
const DURATION_FAST =
  Number.parseFloat(rootStyle.getPropertyValue("--duration-fast")) || 250;
const EASE_SMOOTH_OUT =
  rootStyle.getPropertyValue("--ease-smooth-out").trim() ||
  "cubic-bezier(.22, 1, .36, 1)";
const SCALE_LARGE =
  rootStyle.getPropertyValue("--scale-large").trim() || "0.96";

const filterLabels = new Map<HTMLInputElement, HTMLLabelElement>();
const orderedLabels: HTMLLabelElement[] = [];
for (const filter of filters) {
  const label = filterControls.querySelector<HTMLLabelElement>(
    `label[for="${filter.id}"]`,
  );
  if (label) {
    filterLabels.set(filter, label);
    orderedLabels.push(label);
  }
}

const buttonFigures = new Map<HTMLButtonElement, HTMLElement>();
for (const button of imageButtons) {
  const figure = button.closest("figure");
  if (figure) buttonFigures.set(button, figure);
}

type LightboxCandidate = { width: number; src: string };
type PointerSample = { x: number; y: number; time: number };

type LightboxGesture = {
  id: number;
  startIndex: number;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  axis: "x" | "y" | null;
  moved: boolean;
  touch: boolean;
  trackStartX: number;
  wokeChrome: boolean;
  samples: PointerSample[];
};

type LightboxPinch = {
  startDistance: number;
  startZoom: number;
  startPanX: number;
  startPanY: number;
  startMidX: number;
  startMidY: number;
};

type RectBox = { left: number; top: number; width: number; height: number };

let renderedFilter = requireElement<HTMLInputElement>(
  '[name="artwork-filter"]:checked',
);
let filterKeyNavTime = 0;
let categoryAnimations: Animation[] = [];
let lightboxAnimations: Animation[] = [];
let closingLightbox = false;
let activeIndex = 0;
let activeButtons: HTMLButtonElement[] = [];
let unlockScroll: (() => void) | undefined;
let chromeTimer: number | undefined;
let tapToggleTimer: number | undefined;
let lastActivityTimestamp = 0;
let chromeHidden = false;
let isDraggingState = false;
let isZoomedState = false;
let zoomTransitionTimer: number | undefined;
let zoomLevel = 1;
let panX = 0;
let panY = 0;
let flipToken = 0;
let closeToken = 0;
const activePointers = new Map<number, { x: number; y: number }>();
let gesture: LightboxGesture | null = null;
let pinch: LightboxPinch | null = null;
let safariGestureStartZoom = 1;
let wakePointerId: number | null = null;
let cancelledPointerId: number | null = null;
let suppressClickUntil = 0;
let lastFocusInRail = false;
let lastTouchTap: { time: number; x: number; y: number } | null = null;
let lastTouchEndTime = 0;
let wheelAccumulator = 0;
let wheelResetTimer: number | undefined;
let wheelNavLocked = false;
let wheelNavDirection: -1 | 0 | 1 = 0;
let wheelUnlockTimer: number | undefined;
let slideEls: HTMLElement[] = [];
let fitEls: HTMLElement[] = [];
let zoomEls: HTMLElement[] = [];
let imgEls: HTMLImageElement[] = [];
let slideDesired: string[] = [];
let slideLoadedWidth: number[] = [];
let slideWidth = 0;
let lastTrackWidth = 0;
let railWidth = 0;
let railThumbSize = 40;
let viewportRect: RectBox = { left: 0, top: 0, width: 0, height: 0 };
let fitSize = { width: 0, height: 0 };
let pendingFrame = 0;
let pendingTrack: { x: number; y: number } | null = null;
let pendingBackdropOpacity: string | null = null;
let pendingZoomApply = false;
let filterResizeFrame = 0;
let lightboxResizeFrame = 0;

const candidateCache = new WeakMap<
  HTMLButtonElement,
  readonly LightboxCandidate[]
>();
const decodedUrls = new Set<string>();
const inFlightDecodes = new Map<string, Promise<boolean>>();
const warmedCategories = new Set<string>();
const hoverWarmTimers = new WeakMap<Element, number>();

const chromeElements = [
  lightboxClose,
  lightboxPrevious,
  lightboxNext,
  lightboxCount,
  lightboxCaption,
  lightboxRail,
];

function isSaveDataEnabled() {
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  return Boolean(connection?.saveData);
}

function getCandidates(
  button: HTMLButtonElement,
): readonly LightboxCandidate[] {
  const cached = candidateCache.get(button);
  if (cached) return cached;
  const raw = button.dataset.lightboxSources;
  let parsed: LightboxCandidate[] = [];
  if (raw) {
    try {
      const tuples = JSON.parse(raw) as unknown;
      if (Array.isArray(tuples)) {
        parsed = tuples
          .filter(
            (entry): entry is [number, string] =>
              Array.isArray(entry) &&
              typeof entry[0] === "number" &&
              typeof entry[1] === "string",
          )
          .map(([width, src]) => ({ width, src }));
      }
    } catch {
      parsed = [];
    }
  }
  if (!parsed.length && button.dataset.fullSrc) {
    parsed = [
      {
        width: Number(button.dataset.fullWidth) || 1800,
        src: button.dataset.fullSrc,
      },
    ];
  }
  candidateCache.set(button, parsed);
  return parsed;
}

function estimateFittedWidth(button: HTMLButtonElement) {
  const fullWidth = Number(button.dataset.fullWidth) || 1800;
  const fullHeight = Number(button.dataset.fullHeight) || 1800;
  const ratio = fullWidth / Math.max(1, fullHeight);
  const availW = viewportRect.width || Math.max(320, window.innerWidth - 32);
  const availH =
    viewportRect.height || Math.max(240, window.innerHeight - 140);
  return Math.min(fullWidth, 1800, availW, availH * ratio);
}

function pickLightboxCandidate(
  button: HTMLButtonElement,
  zoomMultiplier = 1,
): LightboxCandidate | null {
  const candidates = getCandidates(button);
  if (!candidates.length) {
    return button.dataset.fullSrc
      ? {
          width: Number(button.dataset.fullWidth) || 1800,
          src: button.dataset.fullSrc,
        }
      : null;
  }
  // Once zoomed in, jump directly to the highest-res tier to avoid
  // requesting intermediate widths mid-pinch.
  if (zoomMultiplier > 1.15) return candidates[candidates.length - 1];
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const neededPx = estimateFittedWidth(button) * dpr;
  return (
    candidates.find((candidate) => candidate.width >= neededPx) ??
    candidates[candidates.length - 1]
  );
}

function decodeImageUrl(
  src: string,
  priority: "high" | "low" | "auto" = "auto",
): Promise<boolean> {
  if (decodedUrls.has(src)) return Promise.resolve(true);
  const existing = inFlightDecodes.get(src);
  if (existing) return existing;
  const preload = new Image();
  if ("fetchPriority" in preload) {
    (preload as HTMLImageElement & { fetchPriority: string }).fetchPriority =
      priority;
  }
  preload.decoding = "async";
  preload.src = src;
  const promise = preload
    .decode()
    .then(() => {
      decodedUrls.add(src);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      inFlightDecodes.delete(src);
    });
  inFlightDecodes.set(src, promise);
  return promise;
}

function warmButtonFullImage(button: HTMLButtonElement) {
  if (isSaveDataEnabled()) return;
  const candidate = pickLightboxCandidate(button, 1);
  if (candidate?.src) void decodeImageUrl(candidate.src, "low");
}

const sharedImages = Array.from(
  collectionGrid.querySelectorAll<HTMLImageElement>(
    "img[data-selected-sizes][data-category-sizes]",
  ),
);

function syncSharedSizes(categoryId: string) {
  const attr =
    categoryId === "selected" ? "data-selected-sizes" : "data-category-sizes";
  for (const img of sharedImages) {
    const next = img.getAttribute(attr);
    if (next && img.getAttribute("sizes") !== next) {
      img.setAttribute("sizes", next);
    }
  }
}

function promoteLazyImage(img: HTMLImageElement) {
  if (img.loading !== "lazy") return;
  // Strip leading "auto, " before switching to eager so browsers keep the
  // explicit sizes fallback rather than defaulting to 100vw.
  const sizes = img.getAttribute("sizes");
  if (sizes && /^auto,/i.test(sizes)) {
    img.setAttribute("sizes", sizes.replace(/^auto,\s*/i, ""));
  }
  img.loading = "eager";
}

function warmCategoryFirstRow(categoryId: string) {
  if (isSaveDataEnabled() || warmedCategories.has(categoryId)) return;
  warmedCategories.add(categoryId);
  let promoted = 0;
  for (const button of imageButtons) {
    const figure = buttonFigures.get(button);
    const matches =
      categoryId === "selected"
        ? figure?.dataset.selected === "true"
        : figure?.dataset.category === categoryId;
    if (!matches) continue;
    const img = button.querySelector("img");
    if (img) promoteLazyImage(img);
    promoted += 1;
    if (promoted >= 4) break;
  }
}

function setDraggingFlag(dragging: boolean) {
  if (isDraggingState === dragging) return;
  isDraggingState = dragging;
  if (dragging) lightbox.dataset.dragging = "";
  else lightbox.removeAttribute("data-dragging");
}

function setZoomedFlag(zoomed: boolean) {
  if (isZoomedState === zoomed) return;
  isZoomedState = zoomed;
  if (zoomed) lightbox.dataset.zoomed = "";
  else lightbox.removeAttribute("data-zoomed");
}

function setChromeHidden(hidden: boolean) {
  if (chromeHidden === hidden) return;
  chromeHidden = hidden;
  if (hidden) lightbox.setAttribute("data-chrome-hidden", "");
  else lightbox.removeAttribute("data-chrome-hidden");
}

function measureFilterBarAndIndicator(animate: boolean) {
  const label = filterLabels.get(renderedFilter);
  if (!label) return;
  // Batch all layout reads before writes. .filter-controls stays positioned
  // (sticky or relative), so label offsets always stay in its local coordinates.
  const barHeight = filterControls.offsetHeight;
  const firstLabel = orderedLabels[0];
  const lastLabel = orderedLabels[orderedLabels.length - 1];
  const wrapped =
    Boolean(firstLabel && lastLabel) &&
    Math.abs(lastLabel.offsetTop - firstLabel.offsetTop) > 4;
  const isTall = wrapped || barHeight > window.innerHeight * 0.22;
  const isSticky = !isTall && !shortViewport.matches;
  const x = label.offsetLeft;
  const y = label.offsetTop + label.offsetHeight - 2;
  const width = label.offsetWidth;

  gallery.style.setProperty(
    "--filter-bar-height",
    isSticky ? `${barHeight}px` : "0px",
  );
  if (isTall) filterControls.dataset.tall = "";
  else filterControls.removeAttribute("data-tall");

  if (animate && !reducedMotion.matches) {
    filterIndicator.dataset.animate = "";
  } else {
    filterIndicator.removeAttribute("data-animate");
  }
  filterIndicator.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(${width})`;
  filterControls.dataset.indicatorReady = "";
}

function stopCategoryMotion() {
  for (const animation of categoryAnimations) animation.cancel();
  categoryAnimations = [];
}

function selectFilter(
  filter: HTMLInputElement,
  { animate = true, resetScroll = false } = {},
) {
  if (filter === renderedFilter) return;
  closeLightbox(true);
  stopCategoryMotion();
  const stickyTop = Number.parseFloat(getComputedStyle(filterControls).top) || 0;
  const scrollToGallery =
    resetScroll && gallery.getBoundingClientRect().top < stickyTop;
  filter.checked = true;
  renderedFilter = filter;
  syncSharedSizes(filter.value);
  warmCategoryFirstRow(filter.value);
  if (scrollToGallery) gallery.scrollIntoView({ behavior: "instant" });
  measureFilterBarAndIndicator(animate);

  if (!animate || reducedMotion.matches) return;
  const liftKeyframes: Keyframe[] = [
    { opacity: 0, transform: "translate3d(0, 6px, 0)" },
    { opacity: 1, transform: "translate3d(0, 0, 0)" },
  ];
  const timing: KeyframeAnimationOptions = {
    duration: 180,
    easing: EASE_SMOOTH_OUT,
  };
  categoryAnimations = [
    collectionGrid.animate(liftKeyframes, timing),
    categoryIntros.animate(liftKeyframes, timing),
  ];
}

function syncFromHash(animate = true) {
  const hash = window.location.hash.slice(1);
  // Keep existing /gallery#tattoo, #paintings, and #drawings links working.
  const filter = filters.find((input) => input.value === (hash || "selected"));
  if (filter) selectFilter(filter, { animate });
}

filterControls.addEventListener("keydown", (event) => {
  if (
    event.key === "ArrowLeft" ||
    event.key === "ArrowRight" ||
    event.key === "ArrowUp" ||
    event.key === "ArrowDown"
  ) {
    filterKeyNavTime = performance.now();
  }
});

for (const filter of filters) {
  filter.addEventListener("change", () => {
    const nextHash = "#" + filter.value;
    if (window.location.hash !== nextHash) {
      // Arrow-key stepping across radios updates the URL without flooding Back history.
      if (performance.now() - filterKeyNavTime < 150) {
        window.history.replaceState(null, "", nextHash);
      } else {
        window.history.pushState(null, "", nextHash);
      }
    }
    selectFilter(filter, { resetScroll: true });
  });
  filter.addEventListener("focus", () => warmCategoryFirstRow(filter.value));
  const label = filterLabels.get(filter);
  if (label) {
    label.addEventListener(
      "pointerdown",
      () => warmCategoryFirstRow(filter.value),
      { passive: true },
    );
    label.addEventListener("pointerenter", (event) => {
      if (!finePointer.matches || event.pointerType !== "mouse") return;
      const timer = window.setTimeout(
        () => warmCategoryFirstRow(filter.value),
        80,
      );
      hoverWarmTimers.set(label, timer);
    });
    label.addEventListener("pointerleave", () => {
      const timer = hoverWarmTimers.get(label);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        hoverWarmTimers.delete(label);
      }
    });
  }
}

function stopLightboxMotion() {
  for (const animation of lightboxAnimations) animation.cancel();
  lightboxAnimations = [];
}

function currentFit() {
  return fitEls[activeIndex] ?? null;
}

function currentZoom() {
  return zoomEls[activeIndex] ?? null;
}

function thumbImage(index: number) {
  return activeButtons[index]?.querySelector<HTMLImageElement>("img") ?? null;
}

function refreshLightboxMetrics() {
  const rect = lightboxViewport.getBoundingClientRect();
  viewportRect = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
  slideWidth = rect.width;
  railWidth = lightboxRail.clientWidth;
  const firstRailThumb = lightboxRail.firstElementChild as HTMLElement | null;
  if (firstRailThumb && firstRailThumb.offsetWidth > 0) {
    railThumbSize = firstRailThumb.offsetWidth;
  }
  refreshFitSize();
}

function refreshFitSize() {
  const fit = currentFit();
  if (!fit) {
    fitSize = { width: 0, height: 0 };
    return;
  }
  fitSize = { width: fit.clientWidth, height: fit.clientHeight };
}

function flushFrame() {
  pendingFrame = 0;
  if (pendingTrack) {
    lightboxTrack.style.transition = "none";
    lightboxTrack.style.transform = `translate3d(${pendingTrack.x}px, ${pendingTrack.y}px, 0)`;
    pendingTrack = null;
  }
  if (pendingBackdropOpacity !== null) {
    lightboxBackdrop.style.opacity = pendingBackdropOpacity;
    pendingBackdropOpacity = null;
  }
  if (pendingZoomApply) {
    pendingZoomApply = false;
    const zoom = currentZoom();
    if (zoom) {
      zoom.style.transition = "none";
      zoom.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoomLevel})`;
    }
  }
}

function scheduleFrame() {
  if (!pendingFrame) pendingFrame = window.requestAnimationFrame(flushFrame);
}

function cancelScheduledFrame() {
  if (pendingFrame) {
    window.cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
  }
  pendingTrack = null;
  pendingBackdropOpacity = null;
  pendingZoomApply = false;
}

function stickyTopBound() {
  // .filter-controls::before renders the fixed --safe-top cover in global.css.
  const safeTop =
    Number.parseFloat(getComputedStyle(filterControls, "::before").height) || 0;
  const stickyBottom =
    getComputedStyle(filterControls).position === "sticky"
      ? Math.max(0, filterControls.getBoundingClientRect().bottom)
      : 0;
  return Math.max(safeTop, stickyBottom);
}

// Where the slide sits so it looks like the thumbnail it grows from.
function thumbnailTransform(index: number) {
  const thumb = thumbImage(index);
  const fit = currentFit();
  if (!thumb || !fit) return null;
  const from = thumb.getBoundingClientRect();
  const to = fit.getBoundingClientRect();
  if (!from.width || !to.width) return null;
  // A thumbnail off screen or hidden behind the sticky bar fades instead of flying there.
  if (
    from.bottom <= stickyTopBound() ||
    from.top >= window.innerHeight ||
    from.right <= 0 ||
    from.left >= window.innerWidth
  ) {
    return null;
  }
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  return {
    transform: `translate3d(${x}px, ${y}px, 0) scale(${from.width / to.width})`,
    fromRect: from,
  };
}

// A slight tilt toward the viewer, the way iPadOS lifts a photo off the grid.
function openingTransform(index: number) {
  const result = thumbnailTransform(index);
  if (!result) return `scale(${SCALE_LARGE})`;
  const rect = result.fromRect;
  const offset =
    (rect.top + rect.height / 2 - window.innerHeight / 2) / window.innerHeight;
  const tilt = Math.max(-5, Math.min(5, -offset * 8));
  return `perspective(1200px) ${result.transform} rotateX(${tilt.toFixed(2)}deg)`;
}

// Read the current frame so closing during the entrance or a swipe-down does not jump.
function animateLightbox(opening: boolean) {
  const interrupted = lightboxAnimations.some(
    (animation) => animation.playState === "running",
  );
  const fit = currentFit();
  const transform = fit ? getComputedStyle(fit).transform : "none";
  const backdropOpacity =
    Number.parseFloat(getComputedStyle(lightboxBackdrop).opacity) || 0;
  const chrome = chromeElements.map((element) => ({
    element,
    opacity: Number.parseFloat(getComputedStyle(element).opacity) || 0,
    hidden: getComputedStyle(element).display === "none",
  }));
  stopLightboxMotion();
  lightboxBackdrop.style.opacity = "";
  const duration = opening ? DURATION_FAST : DURATION_QUICK;
  const animations: Animation[] = [
    lightboxBackdrop.animate(
      [
        {
          opacity: opening
            ? interrupted
              ? backdropOpacity
              : 0
            : backdropOpacity,
        },
        { opacity: opening ? 1 : 0 },
      ],
      { duration, easing: EASE_SMOOTH_OUT, fill: opening ? "none" : "forwards" },
    ),
  ];
  if (fit) {
    const thumbResult = thumbnailTransform(activeIndex);
    const target = thumbResult?.transform ?? null;
    // With no visible thumbnail to return to, the image fades out with the backdrop.
    const fade = !opening && !target;
    const scale = fit.animate(
      [
        {
          transform: opening
            ? interrupted
              ? transform
              : openingTransform(activeIndex)
            : transform,
          ...(fade && { opacity: 1 }),
        },
        {
          transform: opening ? "none" : target ?? `scale(${SCALE_LARGE})`,
          ...(fade && { opacity: 0 }),
        },
      ],
      { duration, easing: EASE_SMOOTH_OUT, fill: opening ? "none" : "forwards" },
    );
    animations.push(scale);
    // The image travels outside the carousel clip, so hide its neighbours.
    const token = ++flipToken;
    lightbox.dataset.flipping = "";
    const clear = () => {
      if (token !== flipToken) return;
      lightbox.removeAttribute("data-flipping");
    };
    scale.addEventListener("finish", clear, { once: true });
    window.setTimeout(clear, duration + 80);
  }
  // Chrome waits for the image to leave, and gets out of the way first on close.
  for (const entry of chrome) {
    if (entry.hidden) continue;
    animations.push(
      entry.element.animate(
        opening
          ? [{ opacity: interrupted ? entry.opacity : 0, offset: 0 }]
          : [{ opacity: entry.opacity }, { opacity: 0 }],
        opening
          ? {
              duration: 150,
              delay: interrupted ? 0 : 70,
              easing: EASE_SMOOTH_OUT,
              fill: "backwards",
            }
          : { duration: 100, easing: EASE_SMOOTH_OUT, fill: "forwards" },
      ),
    );
  }
  lightboxAnimations = animations;
  return animations[0];
}

function cleanupLightbox() {
  cancelScheduledFrame();
  stopLightboxMotion();
  closingLightbox = false;
  closeToken += 1;
  flipToken += 1;
  window.clearTimeout(chromeTimer);
  chromeTimer = undefined;
  window.clearTimeout(tapToggleTimer);
  tapToggleTimer = undefined;
  window.clearTimeout(zoomTransitionTimer);
  zoomTransitionTimer = undefined;
  window.clearTimeout(wheelResetTimer);
  wheelResetTimer = undefined;
  window.clearTimeout(wheelUnlockTimer);
  wheelUnlockTimer = undefined;
  wheelAccumulator = 0;
  wheelNavLocked = false;
  wheelNavDirection = 0;
  activePointers.clear();
  gesture = null;
  pinch = null;
  wakePointerId = null;
  cancelledPointerId = null;
  suppressClickUntil = 0;
  lastFocusInRail = false;
  lastTouchTap = null;
  setChromeHidden(false);
  setDraggingFlag(false);
  setZoomedFlag(false);
  lightbox.removeAttribute("data-flipping");
  lightboxBackdrop.style.opacity = "";
  resetZoom(false);
  lightboxTrack.style.transition = "none";
  lightboxTrack.style.transform = "";
  lightboxTrack.replaceChildren();
  slideEls = [];
  fitEls = [];
  zoomEls = [];
  imgEls = [];
  slideDesired = [];
  slideLoadedWidth = [];
  slideWidth = 0;
  lastTrackWidth = 0;
  viewportRect = { left: 0, top: 0, width: 0, height: 0 };
  fitSize = { width: 0, height: 0 };
  unlockScroll?.();
  unlockScroll = undefined;
}

function restoreFocusAfterClose(targetButton: HTMLButtonElement | undefined) {
  if (!targetButton || !targetButton.isConnected) return;
  const rect = targetButton.getBoundingClientRect();
  const topBound = stickyTopBound();
  // Only scroll when the thumbnail is entirely hidden behind the sticky bar or
  // off screen; partially visible tiles stay put after the closing FLIP lands.
  const hidden =
    rect.bottom <= topBound ||
    rect.top >= window.innerHeight ||
    rect.right <= 0 ||
    rect.left >= window.innerWidth;
  if (hidden) {
    targetButton.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  targetButton.focus({ preventScroll: true });
}

function closeLightbox(immediate = false) {
  if (!lightbox.open) return;
  cancelScheduledFrame();
  const returnButton = activeButtons[activeIndex];
  const hadFocus =
    document.activeElement instanceof Element &&
    lightbox.contains(document.activeElement);
  if (immediate || reducedMotion.matches) {
    resetZoom(false);
    lightbox.close();
    cleanupLightbox();
    if (hadFocus) restoreFocusAfterClose(returnButton);
    return;
  }
  if (closingLightbox) return;
  closingLightbox = true;
  // Freeze any in-flight slide transition so the closing FLIP measures accurately.
  const live = liveTrackTransform();
  lightboxTrack.style.transition = "none";
  lightboxTrack.style.transform = `translate3d(${live.x}px, ${live.y}px, 0)`;
  gesture = null;
  pinch = null;
  activePointers.clear();
  setDraggingFlag(false);
  if (zoomLevel > 1) resetZoom(true);
  const token = ++closeToken;
  const fade = animateLightbox(false);
  const settle = () => {
    if (token !== closeToken || !closingLightbox || !lightbox.open) return;
    lightbox.close();
    cleanupLightbox();
    if (hadFocus) restoreFocusAfterClose(returnButton);
  };
  fade.addEventListener("finish", settle, { once: true });
  window.setTimeout(settle, DURATION_QUICK + 100);
}

// Slides carry intrinsic dimensions immediately so the box never shifts on swap.
function prepareSlide(index: number) {
  const img = imgEls[index];
  const button = activeButtons[index];
  if (!img || !button) return;
  const width = Number(button.dataset.fullWidth);
  const height = Number(button.dataset.fullHeight);
  if (width && height) {
    img.width = width;
    img.height = height;
    img.style.setProperty("--full-width", `${width}px`);
    img.style.setProperty("--ratio", String(width / height));
  }
  img.alt = button.querySelector("img")?.alt ?? "";
}

function thumbnailFallbackSrc(button: HTMLButtonElement) {
  const thumb = button.querySelector<HTMLImageElement>("img");
  // Only reuse a grid image if it has already resolved a currentSrc; otherwise
  // fall back to the tiny 128px thumb so unloaded lazy items never fetch 1440w.
  return thumb?.currentSrc || button.dataset.thumbSrc || "";
}

async function assignSlideSource(
  index: number,
  priority: "high" | "low",
  zoomMultiplier = 1,
) {
  const img = imgEls[index];
  const button = activeButtons[index];
  if (!img || !button) return;
  const candidate = pickLightboxCandidate(button, zoomMultiplier);
  if (!candidate?.src) return;

  // Never downgrade an already-loaded higher-resolution slide.
  if (slideLoadedWidth[index] >= candidate.width && img.getAttribute("src")) {
    return;
  }

  const targetSrc = candidate.src;
  slideDesired[index] = targetSrc;
  if (img.getAttribute("src") === targetSrc) {
    slideLoadedWidth[index] = Math.max(
      slideLoadedWidth[index] || 0,
      candidate.width,
    );
    return;
  }

  // If already decoded in this session, mount synchronously on frame 0.
  if (decodedUrls.has(targetSrc)) {
    img.src = targetSrc;
    slideLoadedWidth[index] = Math.max(
      slideLoadedWidth[index] || 0,
      candidate.width,
    );
    return;
  }

  // Ensure the slide displays an instant placeholder while the target decodes.
  if (!img.getAttribute("src")) {
    const placeholder = thumbnailFallbackSrc(button);
    if (placeholder) img.src = placeholder;
  }

  const ok = await decodeImageUrl(targetSrc, priority);
  if (!ok || !decodedUrls.has(targetSrc)) return;
  if (!lightbox.open || slideDesired[index] !== targetSrc) return;
  const current = imgEls[index];
  if (!current || current.getAttribute("src") === targetSrc) return;
  current.src = targetSrc;
  slideLoadedWidth[index] = Math.max(
    slideLoadedWidth[index] || 0,
    candidate.width,
  );
}

function primeSlidePlaceholder(index: number) {
  const img = imgEls[index];
  const button = activeButtons[index];
  if (!img || !button || img.getAttribute("src")) return;
  const candidate = pickLightboxCandidate(button, 1);
  if (candidate?.src && decodedUrls.has(candidate.src)) {
    slideDesired[index] = candidate.src;
    slideLoadedWidth[index] = candidate.width;
    img.src = candidate.src;
    return;
  }
  const placeholder = thumbnailFallbackSrc(button);
  if (placeholder) img.src = placeholder;
}

function syncSlideSources(center: number) {
  // Give immediate neighbours a cached/tiny placeholder so peeking mid-load
  // is never blank, while keeping high-res bandwidth focused on the active slide.
  if (center - 1 >= 0) primeSlidePlaceholder(center - 1);
  if (center + 1 < imgEls.length) primeSlidePlaceholder(center + 1);
  const activeReady = assignSlideSource(
    center,
    "high",
    zoomLevel > 1.15 ? zoomLevel : 1,
  );
  if (isSaveDataEnabled()) return;
  const warmNeighbors = () => {
    if (!lightbox.open || activeIndex !== center) return;
    if (center - 1 >= 0) void assignSlideSource(center - 1, "low", 1);
    if (center + 1 < imgEls.length) void assignSlideSource(center + 1, "low", 1);
  };
  void activeReady.then(warmNeighbors);
}

function buildCarousel() {
  const fragment = document.createDocumentFragment();
  slideEls = [];
  fitEls = [];
  zoomEls = [];
  imgEls = [];
  slideDesired = [];
  slideLoadedWidth = [];
  activeButtons.forEach((_, index) => {
    const slide = document.createElement("div");
    slide.className = "lightbox-slide";
    const fit = document.createElement("div");
    fit.className = "lightbox-fit";
    const zoom = document.createElement("div");
    zoom.className = "lightbox-zoom";
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    zoom.append(img);
    fit.append(zoom);
    slide.append(fit);
    fragment.append(slide);
    slideEls[index] = slide;
    fitEls[index] = fit;
    zoomEls[index] = zoom;
    imgEls[index] = img;
    slideLoadedWidth[index] = 0;
    prepareSlide(index);
  });
  lightboxTrack.replaceChildren(fragment);
}

function setActiveSlide(index: number) {
  slideEls.forEach((slide, position) => {
    slide.classList.toggle("is-active", position === index);
    if (position === index) slide.removeAttribute("aria-hidden");
    else slide.setAttribute("aria-hidden", "true");
  });
}

const RAIL_GAP = 6;
const RAIL_PADDING_LEFT = 3;

function updateRail(index: number, behavior: ScrollBehavior = "smooth") {
  const items = lightboxRail.children;
  for (let position = 0; position < items.length; position += 1) {
    const item = items[position] as HTMLElement | undefined;
    if (!item) continue;
    item.tabIndex = position === index ? 0 : -1;
    if (position === index) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  }
  const current = items[index] as HTMLElement | undefined;
  if (!current || lightboxRail.hidden) return;
  if (lightboxRail.contains(document.activeElement)) {
    current.focus({ preventScroll: true });
  }
  const width = railWidth || lightboxRail.clientWidth;
  if (!width) return;
  const pitch = railThumbSize + RAIL_GAP;
  const targetLeft = Math.max(
    0,
    RAIL_PADDING_LEFT + index * pitch + railThumbSize / 2 - width / 2,
  );
  lightboxRail.scrollTo({
    left: targetLeft,
    behavior: reducedMotion.matches ? "auto" : behavior,
  });
}

function setActiveState(index: number, railBehavior: ScrollBehavior = "smooth") {
  activeIndex = index;
  const button = activeButtons[index];
  if (!button) return;
  const title = button.dataset.title ?? "Artwork";
  const captionFragment = document.createDocumentFragment();
  for (const text of [
    title,
    button.dataset.medium,
    button.dataset.dimensions,
  ]) {
    if (!text) continue;
    const line = document.createElement("span");
    line.textContent = text;
    captionFragment.append(line);
  }
  lightboxCaption.replaceChildren(captionFragment);
  lightboxCount.textContent =
    activeButtons.length > 1 ? `${index + 1} / ${activeButtons.length}` : "";
  lightbox.setAttribute("aria-label", "Full image of " + title);
  updateRail(index, railBehavior);
  syncSlideSources(index);
  lightboxPrevious.disabled = index <= 0;
  lightboxNext.disabled = index >= activeButtons.length - 1;
  // A disabled arrow drops focus to the page, so hand it to the other one.
  const focused = document.activeElement;
  if (focused instanceof HTMLButtonElement && focused.disabled) {
    const fallback = [lightboxPrevious, lightboxNext].find(
      (arrow) => !arrow.disabled,
    );
    (fallback ?? lightboxClose).focus();
  }
  setActiveSlide(index);
  refreshFitSize();
}

function trackDuration(distance: number) {
  return Math.min(360, Math.max(200, 200 + distance * 40));
}

function setTrackTransform(
  x: number,
  y: number,
  animate: boolean,
  duration = 0,
) {
  const translate = `translate3d(${x}px, ${y}px, 0)`;
  if (!animate || reducedMotion.matches) {
    lightboxTrack.style.transition = "none";
    lightboxTrack.style.transform = translate;
    return;
  }
  lightboxTrack.style.transition = `transform ${duration}ms ${EASE_SMOOTH_OUT}`;
  lightboxTrack.style.transform = translate;
}

function liveTrackTransform() {
  const computed = getComputedStyle(lightboxTrack).transform;
  if (!computed || computed === "none") return { x: 0, y: 0 };
  const matrix = new DOMMatrixReadOnly(computed);
  return { x: matrix.m41, y: matrix.m42 };
}

function reconcileTrackWidth() {
  if (!slideWidth || slideWidth === lastTrackWidth) return;
  lastTrackWidth = slideWidth;
  setTrackTransform(-activeIndex * slideWidth, 0, false);
}

function goToSlide(index: number, animate = true) {
  if (closingLightbox) return;
  const count = activeButtons.length;
  if (!count || !slideWidth) return;
  // Cancel any opening FLIP so it never stays bound to the old slide.
  if (lightboxAnimations.length) {
    stopLightboxMotion();
    lightbox.removeAttribute("data-flipping");
  }
  cancelScheduledFrame();
  window.clearTimeout(tapToggleTimer);
  tapToggleTimer = undefined;
  const prevIndex = activeIndex;
  const target = Math.min(count - 1, Math.max(0, index));
  const jumpSteps = Math.abs(target - prevIndex);
  const from = liveTrackTransform().x;
  const distance = Math.abs(-target * slideWidth - from) / slideWidth;
  resetZoom(false);
  setActiveState(target);
  lastTrackWidth = slideWidth;
  if (jumpSteps > 1) {
    // Long jumps (Home/End or distant rail click) cut directly instead of
    // gliding across unloaded intermediate slides.
    setTrackTransform(-target * slideWidth, 0, false);
    const slide = slideEls[target];
    if (slide && animate && !reducedMotion.matches) {
      slide.animate([{ opacity: 0.25 }, { opacity: 1 }], {
        duration: 160,
        easing: EASE_SMOOTH_OUT,
      });
    }
  } else {
    setTrackTransform(-target * slideWidth, 0, animate, trackDuration(distance));
  }
  noteActivity(true);
}

// Finish a slide change that a press interrupted without dragging.
function settleTrack(duration?: number) {
  lastTrackWidth = slideWidth;
  const target = -activeIndex * slideWidth;
  const distance =
    Math.abs(target - liveTrackTransform().x) / Math.max(1, slideWidth);
  setTrackTransform(target, 0, true, duration ?? trackDuration(distance));
}

function moveBy(direction: -1 | 1) {
  if (!lightbox.open) return;
  goToSlide(activeIndex + direction);
}

function buildRail() {
  const fragment = document.createDocumentFragment();
  lightboxRail.hidden = activeButtons.length < 2;
  activeButtons.forEach((button, index) => {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute(
      "aria-label",
      "Show " + (button.dataset.title ?? "artwork"),
    );
    const thumb = document.createElement("img");
    thumb.alt = "";
    thumb.decoding = "async";
    thumb.loading = "lazy";
    // Always use the dedicated 128px thumbnail so hidden/offscreen rail items
    // never download full-resolution gallery files.
    const thumbSrc = button.dataset.thumbSrc || thumbnailFallbackSrc(button);
    if (thumbSrc) thumb.src = thumbSrc;
    item.append(thumb);
    item.addEventListener("click", () => {
      if (index === activeIndex) return;
      goToSlide(index);
    });
    fragment.append(item);
  });
  lightboxRail.replaceChildren(fragment);
}

function maxZoomForActive() {
  const button = activeButtons[activeIndex];
  if (!button || !fitSize.width) return 4;
  const naturalWidth = Number(button.dataset.fullWidth) || 1800;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const ratio = naturalWidth / Math.max(1, fitSize.width * dpr);
  return Math.max(2.5, Math.min(4, Math.max(ratio * 1.5, 2.5)));
}

function applyZoom(animate: boolean) {
  pendingZoomApply = false;
  const zoom = currentZoom();
  if (!zoom) return;
  const transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoomLevel})`;
  if (animate && !reducedMotion.matches) {
    window.clearTimeout(zoomTransitionTimer);
    zoom.style.transition = `transform ${DURATION_QUICK}ms ${EASE_SMOOTH_OUT}`;
    zoom.style.transform = transform;
    zoomTransitionTimer = window.setTimeout(() => {
      zoom.style.transition = "";
    }, DURATION_QUICK + 50);
  } else {
    window.clearTimeout(zoomTransitionTimer);
    zoom.style.transition = "none";
    zoom.style.transform = transform;
  }
  setZoomedFlag(zoomLevel > 1);
  if (zoomLevel > 1.15) {
    void assignSlideSource(activeIndex, "high", zoomLevel);
  }
}

function resetZoom(animate: boolean) {
  const zoom = currentZoom();
  if (zoomLevel === 1 && panX === 0 && panY === 0) {
    if (zoom) {
      zoom.style.transition = "";
      zoom.style.transform = "";
    }
    setZoomedFlag(false);
    return;
  }
  zoomLevel = 1;
  panX = 0;
  panY = 0;
  applyZoom(animate);
}

function clampPan() {
  const width = fitSize.width || currentFit()?.clientWidth || 0;
  const height = fitSize.height || currentFit()?.clientHeight || 0;
  if (!width || !height) return;
  // Let zoomed artwork pan smoothly across the full viewport container.
  const boundW = viewportRect.width || width;
  const boundH = viewportRect.height || height;
  const maxX = Math.max(0, (width * zoomLevel - boundW) / 2);
  const maxY = Math.max(0, (height * zoomLevel - boundH) / 2);
  panX = Math.max(-maxX, Math.min(maxX, panX));
  panY = Math.max(-maxY, Math.min(maxY, panY));
}

function zoomTo(level: number, x: number, y: number, animate: boolean) {
  const next = Math.max(1, Math.min(maxZoomForActive(), level));
  panX = x - (x - panX) * (next / zoomLevel);
  panY = y - (y - panY) * (next / zoomLevel);
  zoomLevel = next;
  clampPan();
  if (zoomLevel === 1) {
    panX = 0;
    panY = 0;
  }
  if (animate) {
    applyZoom(true);
  } else {
    setZoomedFlag(zoomLevel > 1);
    pendingZoomApply = true;
    scheduleFrame();
    if (zoomLevel > 1.15) {
      void assignSlideSource(activeIndex, "high", zoomLevel);
    }
  }
  noteActivity();
}

function startPinch() {
  const points = Array.from(activePointers.values());
  if (points.length < 2) return;
  refreshLightboxMetrics();
  for (const pointerId of activePointers.keys()) {
    try {
      lightboxStage.setPointerCapture(pointerId);
    } catch {
      // Synthetic or detached pointers may not support capture.
    }
  }
  const [first, second] = points;
  pinch = {
    startDistance: Math.hypot(first.x - second.x, first.y - second.y) || 1,
    startZoom: zoomLevel,
    startPanX: panX,
    startPanY: panY,
    startMidX:
      (first.x + second.x) / 2 - (viewportRect.left + viewportRect.width / 2),
    startMidY:
      (first.y + second.y) / 2 - (viewportRect.top + viewportRect.height / 2),
  };
  suppressClickUntil = performance.now() + 450;
}

function updatePinch() {
  if (!pinch) return;
  const points = Array.from(activePointers.values());
  if (points.length < 2) return;
  const [first, second] = points;
  const distance = Math.hypot(first.x - second.x, first.y - second.y) || 1;
  const midX =
    (first.x + second.x) / 2 - (viewportRect.left + viewportRect.width / 2);
  const midY =
    (first.y + second.y) / 2 - (viewportRect.top + viewportRect.height / 2);
  const level = Math.max(
    1,
    Math.min(
      maxZoomForActive(),
      pinch.startZoom * (distance / pinch.startDistance),
    ),
  );
  // Keep the point between the fingers under the fingers as they move.
  const contentX = (pinch.startMidX - pinch.startPanX) / pinch.startZoom;
  const contentY = (pinch.startMidY - pinch.startPanY) / pinch.startZoom;
  zoomLevel = level;
  panX = midX - contentX * level;
  panY = midY - contentY * level;
  clampPan();
  if (level === 1) {
    panX = 0;
    panY = 0;
  }
  setZoomedFlag(zoomLevel > 1);
  pendingZoomApply = true;
  scheduleFrame();
  if (zoomLevel > 1.15) {
    void assignSlideSource(activeIndex, "high", zoomLevel);
  }
}

function chromeHasFocusOrHover() {
  const active = document.activeElement;
  if (
    active &&
    active !== lightbox &&
    active instanceof Element &&
    lightbox.contains(active) &&
    active.closest(".lightbox-close, .lightbox-arrow, .lightbox-rail")
  ) {
    return true;
  }
  if (
    finePointer.matches &&
    lightbox.querySelector(
      ".lightbox-close:hover, .lightbox-arrow:hover, .lightbox-rail:hover",
    )
  ) {
    return true;
  }
  return false;
}

function noteActivity(force = false, clearTap = true) {
  if (reducedMotion.matches || !lightbox.open) return;
  const now = performance.now();
  if (!force && !chromeHidden && now - lastActivityTimestamp < 250) return;
  if (force && clearTap) {
    window.clearTimeout(tapToggleTimer);
    tapToggleTimer = undefined;
  }
  lastActivityTimestamp = now;
  setChromeHidden(false);
  window.clearTimeout(chromeTimer);
  chromeTimer = window.setTimeout(() => {
    if (
      !lightbox.open ||
      zoomLevel > 1 ||
      gesture ||
      pinch ||
      chromeHasFocusOrHover()
    ) {
      return;
    }
    setChromeHidden(true);
  }, 2500);
}

function recentVelocity(
  samples: PointerSample[],
  releaseX: number,
  releaseY: number,
  releaseTime: number,
) {
  if (!samples.length) return { vx: 0, vy: 0 };
  const lastMove = samples[samples.length - 1];
  // Expire flick velocity if the pointer paused before releasing.
  if (releaseTime - lastMove.time > 120) return { vx: 0, vy: 0 };
  const cutoff = releaseTime - 90;
  let start = samples[0];
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    start = samples[i];
    if (start.time <= cutoff) break;
  }
  const dt = Math.max(8, releaseTime - start.time);
  return { vx: (releaseX - start.x) / dt, vy: (releaseY - start.y) / dt };
}

function activeCategoryButtons() {
  const category = renderedFilter.value;
  return imageButtons.filter((button) => {
    const figure = buttonFigures.get(button);
    return category === "selected"
      ? figure?.dataset.selected === "true"
      : figure?.dataset.category === category;
  });
}

for (const button of imageButtons) {
  button.addEventListener(
    "pointerdown",
    (event) => {
      // Avoid warming full lightbox assets during vertical touch scrolling.
      if (event.pointerType === "mouse") warmButtonFullImage(button);
    },
    { passive: true },
  );
  button.addEventListener("focus", () => warmButtonFullImage(button));
  button.addEventListener("pointerenter", (event) => {
    if (!finePointer.matches || event.pointerType !== "mouse") return;
    const timer = window.setTimeout(() => warmButtonFullImage(button), 80);
    hoverWarmTimers.set(button, timer);
  });
  button.addEventListener("pointerleave", () => {
    const timer = hoverWarmTimers.get(button);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      hoverWarmTimers.delete(button);
    }
  });
  button.addEventListener("click", () => {
    activeButtons = activeCategoryButtons();
    const index = activeButtons.indexOf(button);
    activeIndex = index < 0 ? 0 : index;
    buildRail();
    buildCarousel();
    resetZoom(false);
    closingLightbox = false;
    unlockScroll = lockDocumentScroll();
    lightbox.showModal();
    lightbox.focus({ preventScroll: true });
    refreshLightboxMetrics();
    lastTrackWidth = slideWidth;
    setActiveState(activeIndex, "auto");
    setTrackTransform(-activeIndex * slideWidth, 0, false);
    if (!reducedMotion.matches) animateLightbox(true);
    noteActivity(true);
  });
}

lightboxClose.addEventListener("click", () => closeLightbox());
lightboxPrevious.addEventListener("click", () => moveBy(-1));
lightboxNext.addEventListener("click", () => moveBy(1));

// Capture touch wake taps anywhere in the dialog (including over hidden arrows,
// top bar, or rail) so waking hidden controls never dismisses or fires buttons.
lightbox.addEventListener(
  "pointerdown",
  (event) => {
    if (!lightbox.open || closingLightbox) return;
    if (chromeHidden && event.pointerType !== "mouse") {
      wakePointerId = event.pointerId;
      suppressClickUntil = performance.now() + 500;
      noteActivity(true);
    } else {
      wakePointerId = null;
      cancelledPointerId = null;
      suppressClickUntil = 0;
    }
  },
  { capture: true },
);

// Suppress post-drag, post-pinch, and wake clicks in capture phase so hidden
// controls on hybrid touch+fine-pointer devices never fire on a wake tap.
lightbox.addEventListener(
  "click",
  (event) => {
    if (!lightbox.open || closingLightbox) return;
    if (performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    }
  },
  { capture: true },
);

lightbox.addEventListener("click", (event) => {
  if (!lightbox.open || closingLightbox) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (
    target.closest(
      ".lightbox-close, .lightbox-arrow, .lightbox-rail, .lightbox-fit, figcaption",
    )
  ) {
    return;
  }
  closeLightbox();
});
lightbox.addEventListener("cancel", (event) => {
  event.preventDefault();
  if (zoomLevel > 1) {
    zoomTo(1, 0, 0, true);
    return;
  }
  closeLightbox();
});
lightbox.addEventListener("close", () => {
  // The native close event is queued and may arrive after another image opens.
  if (!lightbox.open) cleanupLightbox();
});
lightbox.addEventListener("keydown", (event) => {
  // Leave browser shortcuts such as Alt+Left alone, and ignore keys while closing.
  if (closingLightbox || event.altKey || event.ctrlKey || event.metaKey) return;
  if (
    zoomLevel > 1 &&
    (event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown")
  ) {
    // Pan zoomed artwork with arrow keys; Tab still reaches Previous/Next buttons.
    event.preventDefault();
    const step = 80;
    if (event.key === "ArrowLeft") panX += step;
    else if (event.key === "ArrowRight") panX -= step;
    else if (event.key === "ArrowUp") panY += step;
    else panY -= step;
    clampPan();
    applyZoom(true);
    noteActivity();
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    moveBy(event.key === "ArrowLeft" ? -1 : 1);
  } else if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    goToSlide(event.key === "Home" ? 0 : activeButtons.length - 1);
  } else if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    zoomTo(zoomLevel * 1.4, 0, 0, true);
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    zoomTo(zoomLevel / 1.4, 0, 0, true);
  } else if (event.key === "0") {
    event.preventDefault();
    zoomTo(1, 0, 0, true);
  }
});

lightboxStage.addEventListener("dblclick", (event) => {
  if (!lightbox.open || closingLightbox) return;
  // Touch double-tap is handled directly in pointerup to avoid double-firing.
  if (performance.now() - lastTouchEndTime < 450) return;
  // Settle any interrupted slide transition so the zoom anchor matches the centred image.
  lastTrackWidth = slideWidth;
  setTrackTransform(-activeIndex * slideWidth, 0, false);
  const x = event.clientX - (viewportRect.left + viewportRect.width / 2);
  const y = event.clientY - (viewportRect.top + viewportRect.height / 2);
  if (zoomLevel === 1) zoomTo(Math.min(2.4, maxZoomForActive()), x, y, true);
  else zoomTo(1, 0, 0, true);
});

// macOS Safari trackpad pinch arrives as WebKit gesture events rather than ctrl+wheel.
// On iOS Safari, gesture* fires alongside pointer pinch, so ignore it when touch pointers are active.
type SafariGestureEvent = Event & {
  scale: number;
  clientX?: number;
  clientY?: number;
};
lightbox.addEventListener("gesturestart", (rawEvent) => {
  if (!lightbox.open || closingLightbox) return;
  rawEvent.preventDefault();
  if (pinch || activePointers.size >= 2) return;
  refreshLightboxMetrics();
  safariGestureStartZoom = zoomLevel;
});
lightbox.addEventListener("gesturechange", (rawEvent) => {
  if (!lightbox.open || closingLightbox) return;
  rawEvent.preventDefault();
  if (pinch || activePointers.size >= 2) return;
  const event = rawEvent as SafariGestureEvent;
  const x =
    typeof event.clientX === "number"
      ? event.clientX - (viewportRect.left + viewportRect.width / 2)
      : 0;
  const y =
    typeof event.clientY === "number"
      ? event.clientY - (viewportRect.top + viewportRect.height / 2)
      : 0;
  zoomTo(safariGestureStartZoom * event.scale, x, y, false);
});
lightbox.addEventListener("gestureend", (rawEvent) => {
  if (!lightbox.open) return;
  rawEvent.preventDefault();
  if (!pinch && activePointers.size < 2 && zoomLevel > 1 && zoomLevel < 1.1) {
    resetZoom(true);
  }
});

function normalizeWheelDelta(delta: number, mode: number) {
  if (mode === WheelEvent.DOM_DELTA_LINE) return delta * 16;
  if (mode === WheelEvent.DOM_DELTA_PAGE) {
    return delta * (viewportRect.height || window.innerHeight);
  }
  return delta;
}

lightbox.addEventListener(
  "wheel",
  (event) => {
    if (!lightbox.open || closingLightbox) return;
    const dx = normalizeWheelDelta(event.deltaX, event.deltaMode);
    const dy = normalizeWheelDelta(event.deltaY, event.deltaMode);

    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      // Clamp per-event delta so notched mouse wheels zoom smoothly instead of jumping to max.
      const clampedDy = Math.max(-28, Math.min(28, dy));
      const x = event.clientX - (viewportRect.left + viewportRect.width / 2);
      const y = event.clientY - (viewportRect.top + viewportRect.height / 2);
      zoomTo(zoomLevel * Math.exp(-clampedDy * 0.012), x, y, false);
      return;
    }

    const target = event.target;
    if (target instanceof Element && target.closest(".lightbox-rail")) return;

    // When zoomed in, pan across the viewer except over overflowing captions or
    // the rail so captions on short/zoomed viewports can still scroll normally.
    if (zoomLevel > 1) {
      if (!(target instanceof Element && target.closest("figcaption"))) {
        event.preventDefault();
        panX -= dx;
        panY -= dy;
        clampPan();
        pendingZoomApply = true;
        scheduleFrame();
        noteActivity();
      }
      return;
    }

    // Horizontal two-finger trackpad swipe moves one slide per wheel stream
    // and prevents browser Back/Forward history navigation.
    if (Math.abs(dx) <= Math.abs(dy) || Math.abs(dx) < 1) return;
    event.preventDefault();

    // Unlock immediately on a strong opposite-direction reversal.
    if (
      wheelNavLocked &&
      wheelNavDirection !== 0 &&
      Math.sign(dx) === -wheelNavDirection &&
      Math.abs(dx) >= 24
    ) {
      wheelNavLocked = false;
      wheelNavDirection = 0;
      wheelAccumulator = 0;
    }

    window.clearTimeout(wheelUnlockTimer);
    wheelUnlockTimer = window.setTimeout(() => {
      wheelNavLocked = false;
      wheelNavDirection = 0;
      wheelAccumulator = 0;
    }, 160);

    if (wheelNavLocked) return;

    window.clearTimeout(wheelResetTimer);
    wheelResetTimer = window.setTimeout(() => {
      wheelAccumulator = 0;
    }, 140);
    wheelAccumulator += dx;
    if (Math.abs(wheelAccumulator) < 60) return;

    const direction: -1 | 1 = wheelAccumulator > 0 ? 1 : -1;
    wheelAccumulator = 0;
    wheelNavLocked = true;
    wheelNavDirection = direction;
    moveBy(direction);
  },
  { passive: false },
);

lightboxStage.addEventListener("pointerdown", (event) => {
  if (!lightbox.open || closingLightbox || event.button !== 0) return;
  const wokeFromCapture = wakePointerId === event.pointerId;
  noteActivity(true);
  activePointers.set(event.pointerId, {
    x: event.clientX,
    y: event.clientY,
  });
  if (activePointers.size === 2) {
    // Cancel any queued drag frame before settling back to the current slide.
    cancelScheduledFrame();
    if (gesture) settleTrack();
    gesture = null;
    setDraggingFlag(false);
    lightboxBackdrop.style.opacity = "";
    startPinch();
    return;
  }
  if (activePointers.size > 2 || gesture) return;
  refreshLightboxMetrics();
  // Freeze the track where it is, even mid-transition, so the drag is 1:1.
  const live = liveTrackTransform();
  lightboxTrack.style.transition = "none";
  lightboxTrack.style.transform = `translate3d(${live.x}px, ${live.y}px, 0)`;
  const now = performance.now();
  gesture = {
    id: event.pointerId,
    startIndex: activeIndex,
    x: event.clientX,
    y: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    axis: null,
    moved: false,
    touch: event.pointerType !== "mouse",
    trackStartX: live.x,
    wokeChrome: wokeFromCapture,
    samples: [{ x: event.clientX, y: event.clientY, time: now }],
  };
});

lightbox.addEventListener("pointermove", (event) => {
  if (!lightbox.open || closingLightbox) return;
  if (activePointers.has(event.pointerId)) {
    activePointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
  }
  if (pinch) {
    updatePinch();
    event.preventDefault();
    return;
  }
  if (!gesture || event.pointerId !== gesture.id) return;
  // A mouse release lost to another window ends the drag here instead.
  if (!gesture.touch && !(event.buttons & 1)) {
    cancelScheduledFrame();
    activePointers.delete(event.pointerId);
    gesture = null;
    setDraggingFlag(false);
    lightboxBackdrop.style.opacity = "";
    if (zoomLevel === 1) settleTrack();
    return;
  }
  const now = performance.now();
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  const moveX = event.clientX - gesture.lastX;
  const moveY = event.clientY - gesture.lastY;
  gesture.lastX = event.clientX;
  gesture.lastY = event.clientY;
  gesture.samples.push({ x: event.clientX, y: event.clientY, time: now });
  if (gesture.samples.length > 8) gesture.samples.shift();

  if (!gesture.moved && Math.hypot(dx, dy) > 8) {
    gesture.moved = true;
    suppressClickUntil = performance.now() + 450;
    window.clearTimeout(tapToggleTimer);
    tapToggleTimer = undefined;
    try {
      lightboxStage.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or detached pointers may not support capture.
    }
  }
  if (!gesture.moved) return;
  if (zoomLevel > 1) {
    panX += moveX;
    panY += moveY;
    clampPan();
    setDraggingFlag(true);
    pendingZoomApply = true;
    scheduleFrame();
    return;
  }
  if (!gesture.axis) gesture.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
  if (gesture.axis === "x") {
    if (!slideWidth) return;
    setDraggingFlag(true);
    const last = Math.max(0, activeButtons.length - 1) * slideWidth;
    let x = gesture.trackStartX + dx;
    if (x > 0) x *= 0.35;
    else if (x < -last) x = -last + (x + last) * 0.35;
    pendingTrack = { x, y: 0 };
    scheduleFrame();
  } else {
    if (!gesture.touch) return;
    setDraggingFlag(true);
    const damped = dy > 0 ? dy : dy * 0.25;
    pendingTrack = { x: gesture.trackStartX, y: damped };
    pendingBackdropOpacity = String(Math.max(0.25, 1 - Math.abs(dy) / 380));
    scheduleFrame();
  }
  event.preventDefault();
});

// On the dialog, so a release over the arrows or rail still ends the gesture.
lightbox.addEventListener("pointerup", (event) => {
  activePointers.delete(event.pointerId);
  const now = performance.now();
  // Refresh click suppression from release time so long wake presses or drags
  // cancelled by a mid-drag resize never close or trigger hidden controls.
  if (wakePointerId === event.pointerId) {
    suppressClickUntil = now + 450;
    wakePointerId = null;
  }
  if (cancelledPointerId === event.pointerId) {
    suppressClickUntil = now + 450;
    cancelledPointerId = null;
  }
  if (event.pointerType !== "mouse") lastTouchEndTime = now;

  if (pinch) {
    if (activePointers.size === 1 && zoomLevel >= 1.1) {
      // Hand off the remaining finger cleanly into a single-finger pan.
      const [[remainingId, point]] = Array.from(activePointers.entries());
      pinch = null;
      gesture = {
        id: remainingId,
        startIndex: activeIndex,
        x: point.x,
        y: point.y,
        lastX: point.x,
        lastY: point.y,
        axis: null,
        moved: true,
        touch: true,
        trackStartX: -activeIndex * slideWidth,
        wokeChrome: false,
        samples: [{ x: point.x, y: point.y, time: now }],
      };
      return;
    }
    if (activePointers.size < 2) {
      suppressClickUntil = now + 450;
      pinch = null;
      gesture = null;
      setDraggingFlag(false);
      reconcileTrackWidth();
      if (zoomLevel > 1 && zoomLevel < 1.1) resetZoom(true);
    }
    return;
  }
  if (!gesture || event.pointerId !== gesture.id) return;
  if (pendingFrame) {
    window.cancelAnimationFrame(pendingFrame);
    flushFrame();
  }
  const active = gesture;
  gesture = null;
  setDraggingFlag(false);
  // Arm click suppression from gesture release so slow (>450ms) mouse drags
  // or zoomed pans never let a pointer-captured click close the lightbox.
  if (active.moved) suppressClickUntil = now + 450;

  const dy = event.clientY - active.y;
  const { vx, vy } = recentVelocity(
    active.samples,
    event.clientX,
    event.clientY,
    now,
  );

  // Touch double-tap zoom + delayed single-tap chrome toggle on artwork.
  if (!active.moved && active.touch) {
    const target = event.target;
    const onArtwork =
      target instanceof Element && Boolean(target.closest(".lightbox-fit"));
    if (
      onArtwork &&
      lastTouchTap &&
      now - lastTouchTap.time < 300 &&
      Math.hypot(
        event.clientX - lastTouchTap.x,
        event.clientY - lastTouchTap.y,
      ) < 28
    ) {
      window.clearTimeout(tapToggleTimer);
      tapToggleTimer = undefined;
      lastTouchTap = null;
      suppressClickUntil = now + 450;
      // Settle any interrupted slide transition before zooming so the image stays centred.
      lastTrackWidth = slideWidth;
      setTrackTransform(-activeIndex * slideWidth, 0, false);
      const x = event.clientX - (viewportRect.left + viewportRect.width / 2);
      const y = event.clientY - (viewportRect.top + viewportRect.height / 2);
      if (zoomLevel === 1) zoomTo(Math.min(2.4, maxZoomForActive()), x, y, true);
      else zoomTo(1, 0, 0, true);
      return;
    }
    if (onArtwork) {
      lastTouchTap = { time: now, x: event.clientX, y: event.clientY };
      if (!active.wokeChrome && zoomLevel === 1 && !reducedMotion.matches) {
        // Delay single-tap chrome toggle so a double-tap never flickers chrome.
        window.clearTimeout(tapToggleTimer);
        tapToggleTimer = window.setTimeout(() => {
          tapToggleTimer = undefined;
          if (!lightbox.open || closingLightbox || zoomLevel > 1 || gesture || pinch) {
            return;
          }
          window.clearTimeout(chromeTimer);
          setChromeHidden(!chromeHidden);
        }, 280);
      }
    } else {
      lastTouchTap = null;
      if (active.wokeChrome) suppressClickUntil = now + 450;
    }
  }

  if (zoomLevel > 1) {
    reconcileTrackWidth();
    const beforeX = panX;
    const beforeY = panY;
    clampPan();
    if (beforeX !== panX || beforeY !== panY) applyZoom(true);
    return;
  }

  const live = liveTrackTransform();
  // A press that never became a horizontal drag lets an interrupted slide finish.
  if (!active.moved || !active.axis || (active.axis === "y" && !active.touch)) {
    lightboxBackdrop.style.opacity = "";
    settleTrack();
    return;
  }
  if (active.axis === "x") {
    // Project recent velocity and clamp to ±1 slide so a fast flick never skips an artwork.
    const projected = live.x + vx * 180;
    const rawTarget = Math.round(-projected / Math.max(1, slideWidth));
    const target = Math.max(
      active.startIndex - 1,
      Math.min(active.startIndex + 1, rawTarget),
    );
    lightboxBackdrop.style.opacity = "";
    goToSlide(target);
    return;
  }
  if (dy > 90 || (vy > 0.25 && dy > 24)) {
    // Close seamlessly from the dimmed backdrop state.
    closeLightbox();
    return;
  }
  lightboxBackdrop.style.opacity = "";
  settleTrack(220);
});

function clearActivePointers(settle = true) {
  const interrupted = Boolean(gesture) && zoomLevel === 1;
  if (gesture || wakePointerId !== null) {
    cancelledPointerId = gesture?.id ?? wakePointerId;
    suppressClickUntil = performance.now() + 450;
  } else if (pinch) {
    suppressClickUntil = performance.now() + 450;
  }
  cancelScheduledFrame();
  activePointers.clear();
  wakePointerId = null;
  pinch = null;
  gesture = null;
  setDraggingFlag(false);
  lightboxBackdrop.style.opacity = "";
  if (settle && lightbox.open) {
    if (interrupted) settleTrack();
    else reconcileTrackWidth();
  }
}

lightbox.addEventListener("pointercancel", (event) => {
  activePointers.delete(event.pointerId);
  if (wakePointerId === event.pointerId) wakePointerId = null;
  if (cancelledPointerId === event.pointerId) cancelledPointerId = null;
  if (pinch && activePointers.size < 2) {
    cancelScheduledFrame();
    pinch = null;
    setDraggingFlag(false);
    reconcileTrackWidth();
    if (zoomLevel > 1 && zoomLevel < 1.1) resetZoom(true);
  }
  if (gesture && event.pointerId === gesture.id) {
    clearActivePointers();
  }
});
lightboxStage.addEventListener("lostpointercapture", (event) => {
  if (gesture && event.pointerId === gesture.id && activePointers.size === 0) {
    clearActivePointers();
  }
});
window.addEventListener("blur", () => {
  if (lightbox.open && (activePointers.size > 0 || gesture || pinch)) {
    clearActivePointers();
  }
});

lightbox.addEventListener("pointermove", () => noteActivity(), {
  passive: true,
});
lightbox.addEventListener("pointerdown", () => noteActivity(true), {
  passive: true,
});
lightbox.addEventListener("keydown", () => {
  suppressClickUntil = 0;
  noteActivity(true);
});
lightbox.addEventListener("focusin", (event) => {
  lastFocusInRail =
    event.target instanceof Node && lightboxRail.contains(event.target);
  // Don't cancel a pending artwork tap-toggle when touch compatibility focus moves.
  noteActivity(true, false);
});
lightbox.addEventListener("focusout", (event) => {
  if (event.relatedTarget instanceof Node && lightbox.contains(event.relatedTarget)) {
    lastFocusInRail = lightboxRail.contains(event.relatedTarget);
  }
});

window.addEventListener("hashchange", () => syncFromHash());
window.addEventListener("popstate", () => syncFromHash());
window.addEventListener("pageshow", () => syncFromHash(false));
// Jump to the artwork without writing #work into history, which the
// category router would not understand on Back.
skipLink.addEventListener("click", (event) => {
  event.preventDefault();
  gallery.focus();
});

function scheduleFilterMeasure() {
  if (filterResizeFrame) return;
  filterResizeFrame = window.requestAnimationFrame(() => {
    filterResizeFrame = 0;
    measureFilterBarAndIndicator(false);
  });
}

// Coalesced observers track text-only zoom, font loading, wrapping, and height-only resizes.
const filterResize = new ResizeObserver(scheduleFilterMeasure);
filterResize.observe(filterControls);
for (const label of filterLabels.values()) filterResize.observe(label);
window.addEventListener("resize", scheduleFilterMeasure, { passive: true });
shortViewport.addEventListener("change", scheduleFilterMeasure);

// Coalesced ResizeObserver on the actual lightbox viewport catches window resize,
// mobile browser chrome shifts, orientation changes, and text-only zoom.
const lightboxResize = new ResizeObserver(() => {
  if (!lightbox.open || closingLightbox || !imgEls.length) return;
  if (lightboxResizeFrame) return;
  lightboxResizeFrame = window.requestAnimationFrame(() => {
    lightboxResizeFrame = 0;
    if (!lightbox.open || closingLightbox || !imgEls.length) return;
    const prevWidth = slideWidth;
    const prevHeight = viewportRect.height;
    refreshLightboxMetrics();
    // If responsive CSS hid the rail while a thumbnail had focus, pull focus back
    // into the dialog without stealing focus from non-keyboard users.
    const railHidden = getComputedStyle(lightboxRail).display === "none";
    const focused = document.activeElement;
    if (
      railHidden &&
      (lastFocusInRail || (focused && lightboxRail.contains(focused)))
    ) {
      lastFocusInRail = false;
      lightboxClose.focus({ preventScroll: true });
    }
    if (slideWidth && slideWidth !== lastTrackWidth) {
      const widthDelta = lastTrackWidth
        ? Math.abs(slideWidth - lastTrackWidth)
        : 0;
      if (widthDelta > 1) {
        // Drop active drags measured against the old width, then realign.
        clearActivePointers(false);
        lastTrackWidth = slideWidth;
        setTrackTransform(-activeIndex * slideWidth, 0, false);
      } else if (!gesture && !pinch) {
        // Realign on 1px idle resizes without snapping an active drag mid-gesture.
        lastTrackWidth = slideWidth;
        setTrackTransform(-activeIndex * slideWidth, 0, false);
      }
    }
    // Re-evaluate responsive image tier on any growth relative to the previous
    // measured size (handles both 1px steps and shrink-then-maximize round-trips).
    if (slideWidth > prevWidth || viewportRect.height > prevHeight) {
      syncSlideSources(activeIndex);
    }
    updateRail(activeIndex, "auto");
    if (zoomLevel > 1) {
      clampPan();
      applyZoom(false);
    }
  });
});
lightboxResize.observe(lightboxViewport);
lightboxResize.observe(lightboxRail);

// Upgrade open lightbox resolution when moving a window onto a higher-DPR display.
let dprMedia: MediaQueryList | undefined;
function watchDevicePixelRatio() {
  dprMedia?.removeEventListener("change", onDprChange);
  dprMedia = window.matchMedia(
    `(resolution: ${window.devicePixelRatio || 1}dppx)`,
  );
  dprMedia.addEventListener("change", onDprChange, { once: true });
}
function onDprChange() {
  watchDevicePixelRatio();
  if (lightbox.open && imgEls.length) syncSlideSources(activeIndex);
}
watchDevicePixelRatio();

window.addEventListener("pagehide", () => {
  stopCategoryMotion();
  closeLightbox(true);
  unlockScroll?.();
  unlockScroll = undefined;
});
reducedMotion.addEventListener("change", () => {
  if (!reducedMotion.matches) return;
  stopCategoryMotion();
  if (closingLightbox) closeLightbox(true);
  else stopLightboxMotion();
  setChromeHidden(false);
  resetZoom(false);
});

syncFromHash(false);
syncSharedSizes(renderedFilter.value);
measureFilterBarAndIndicator(false);
