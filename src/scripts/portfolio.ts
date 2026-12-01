import { requireElement } from "./dom";
import { buildGridSrcset } from "./image-tiers";
import type { LightboxController } from "./lightbox";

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
const skipLink = requireElement<HTMLAnchorElement>(".skip-link");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
const shortViewport = window.matchMedia("(max-height: 540px)");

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

const sharedImages = Array.from(
  collectionGrid.querySelectorAll<HTMLImageElement>(
    "img[data-selected-sizes][data-category-sizes]",
  ),
);

let renderedFilter = requireElement<HTMLInputElement>(
  '[name="artwork-filter"]:checked',
);
let filterKeyNavTime = 0;
let categoryAnimations: Animation[] = [];
let filterResizeFrame = 0;
let lightboxPromise: Promise<LightboxController> | null = null;
let lightboxController: LightboxController | null = null;
let pendingOpenToken = 0;
let viewerErrorEl: HTMLParagraphElement | null = null;
let viewerErrorTimer: number | undefined;

const warmedCategories = new Set<string>();
const hydratedCategories = new Set<string>(["selected"]);
const hoverWarmTimers = new WeakMap<Element, number>();

function hydrateImageSrcset(img: HTMLImageElement) {
  if (img.dataset.srcsetHydrated === "1") return;
  img.dataset.srcsetHydrated = "1";
  const src = img.getAttribute("src") ?? "";
  const naturalWidth = Number(img.getAttribute("width")) || 1440;
  const fullSrcset = buildGridSrcset(src, naturalWidth);
  if (fullSrcset) img.setAttribute("srcset", fullSrcset);
}

function hydrateCategorySrcsets(categoryId: string) {
  if (hydratedCategories.has(categoryId)) return;
  hydratedCategories.add(categoryId);
  for (const button of imageButtons) {
    const figure = buttonFigures.get(button);
    if (
      !figure ||
      figure.dataset.selected === "true" ||
      figure.dataset.category !== categoryId
    ) {
      continue;
    }
    const img = button.querySelector("img");
    if (img) hydrateImageSrcset(img);
  }
}

function isSaveDataEnabled() {
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  return Boolean(connection?.saveData);
}

function stickyTopBound() {
  // .filter-controls::before renders the fixed --safe-top cover in portfolio.css.
  const safeTop =
    Number.parseFloat(getComputedStyle(filterControls, "::before").height) || 0;
  const stickyBottom =
    getComputedStyle(filterControls).position === "sticky"
      ? Math.max(0, filterControls.getBoundingClientRect().bottom)
      : 0;
  return Math.max(safeTop, stickyBottom);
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

function clearViewerError() {
  window.clearTimeout(viewerErrorTimer);
  viewerErrorTimer = undefined;
  if (viewerErrorEl) {
    viewerErrorEl.remove();
    viewerErrorEl = null;
  }
}

function showViewerError() {
  clearViewerError();
  const notice = document.createElement("p");
  notice.className = "viewer-error";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.textContent = "Couldn’t open full image. Try again.";
  document.body.append(notice);
  viewerErrorEl = notice;
  viewerErrorTimer = window.setTimeout(clearViewerError, 4000);
}

function loadLightbox(): Promise<LightboxController> {
  if (!lightboxPromise) {
    lightboxPromise = import("./lightbox")
      .then(({ createLightbox }) => {
        lightboxController = createLightbox({
          getActiveButtons: activeCategoryButtons,
          stickyTopBound,
          isSaveDataEnabled,
          reducedMotion,
          finePointer,
          tokens: {
            durationQuick: DURATION_QUICK,
            durationFast: DURATION_FAST,
            easeSmoothOut: EASE_SMOOTH_OUT,
            scaleLarge: SCALE_LARGE,
          },
        });
        return lightboxController;
      })
      .catch((error) => {
        lightboxPromise = null;
        throw error;
      });
  }
  return lightboxPromise;
}

function warmLightboxFor(button: HTMLButtonElement) {
  if (isSaveDataEnabled()) return;
  if (lightboxController) {
    lightboxController.warm(button);
    return;
  }
  void loadLightbox()
    .then((controller) => controller.warm(button))
    .catch(() => {});
}

function openLightboxFor(button: HTMLButtonElement) {
  clearViewerError();
  if (lightboxController) {
    lightboxController.open(button);
    return;
  }
  const token = ++pendingOpenToken;
  button.setAttribute("aria-busy", "true");
  const cleanup = () => {
    button.removeAttribute("aria-busy");
    window.removeEventListener("keydown", cancelOnEscape);
    window.removeEventListener("focusin", cancelOnFocusMove);
  };
  const cancel = () => {
    if (token === pendingOpenToken) pendingOpenToken += 1;
    cleanup();
  };
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancel();
  };
  const cancelOnFocusMove = (event: FocusEvent) => {
    if (event.target !== button) cancel();
  };
  window.addEventListener("keydown", cancelOnEscape);
  window.addEventListener("focusin", cancelOnFocusMove);
  void loadLightbox()
    .then((controller) => {
      cleanup();
      if (token !== pendingOpenToken || !button.isConnected) return;
      controller.open(button);
    })
    .catch((error) => {
      cleanup();
      console.warn("Unable to load artwork viewer.", error);
      if (token === pendingOpenToken) showViewerError();
    });
}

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
  hydrateCategorySrcsets(categoryId);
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
  pendingOpenToken += 1;
  clearViewerError();
  lightboxController?.close(true);
  stopCategoryMotion();
  const stickyTop = Number.parseFloat(getComputedStyle(filterControls).top) || 0;
  const scrollToGallery =
    resetScroll && gallery.getBoundingClientRect().top < stickyTop;
  hydrateCategorySrcsets(filter.value);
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
      const existing = hoverWarmTimers.get(label);
      if (existing !== undefined) window.clearTimeout(existing);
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

function lightboxButtonFrom(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest<HTMLButtonElement>("[data-lightbox-open]")
    : null;
}

collectionGrid.addEventListener("click", (event) => {
  const button = lightboxButtonFrom(event.target);
  if (button) openLightboxFor(button);
});
collectionGrid.addEventListener(
  "pointerdown",
  (event) => {
    const button = lightboxButtonFrom(event.target);
    if (!button) return;
    if (event.pointerType === "mouse") {
      warmLightboxFor(button);
    } else if (!isSaveDataEnabled() && !lightboxController) {
      // Give touch taps a head start on the lightbox module without warming
      // full-resolution artwork during vertical scrolling.
      void loadLightbox().catch(() => {});
    }
  },
  { passive: true },
);
collectionGrid.addEventListener("focusin", (event) => {
  const button = lightboxButtonFrom(event.target);
  if (button) warmLightboxFor(button);
});
collectionGrid.addEventListener("pointerover", (event) => {
  if (!finePointer.matches || event.pointerType !== "mouse") return;
  const button = lightboxButtonFrom(event.target);
  if (
    !button ||
    (event.relatedTarget instanceof Node &&
      button.contains(event.relatedTarget))
  ) {
    return;
  }
  const existing = hoverWarmTimers.get(button);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => warmLightboxFor(button), 80);
  hoverWarmTimers.set(button, timer);
});
collectionGrid.addEventListener("pointerout", (event) => {
  const button = lightboxButtonFrom(event.target);
  if (
    !button ||
    (event.relatedTarget instanceof Node &&
      button.contains(event.relatedTarget))
  ) {
    return;
  }
  const timer = hoverWarmTimers.get(button);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    hoverWarmTimers.delete(button);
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

window.addEventListener("pagehide", () => {
  pendingOpenToken += 1;
  clearViewerError();
  stopCategoryMotion();
  lightboxController?.close(true);
});
reducedMotion.addEventListener("change", () => {
  if (!reducedMotion.matches) return;
  stopCategoryMotion();
  lightboxController?.onReducedMotion();
});

syncFromHash(false);
hydrateCategorySrcsets(renderedFilter.value);
syncSharedSizes(renderedFilter.value);
measureFilterBarAndIndicator(false);
