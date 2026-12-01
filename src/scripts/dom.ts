export function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Page element is missing: " + selector);
  return element;
}

let scrollLocks = 0;
let restoreScroll: (() => void) | undefined;

// Keep the page in place while the artwork viewer is open.
export function lockDocumentScroll() {
  if (scrollLocks === 0) {
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const body = document.body.style;
    const html = document.documentElement.style;
    const { overflow, paddingRight } = body;
    const htmlOverflow = html.overflow;
    const beforeWidth = document.documentElement.clientWidth;

    body.overflow = "hidden";
    html.overflow = "hidden";
    // Only compensate if hiding overflow actually shifted layout width
    // (engines supporting scrollbar-gutter: stable keep shift === 0).
    const shift = document.documentElement.clientWidth - beforeWidth;
    if (shift > 0) body.paddingRight = shift + "px";

    restoreScroll = () => {
      body.overflow = overflow;
      body.paddingRight = paddingRight;
      html.overflow = htmlOverflow;
      if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
        window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
      }
    };
  }
  scrollLocks += 1;
  let released = false;

  return () => {
    if (released) return;
    released = true;
    scrollLocks -= 1;
    if (scrollLocks === 0) {
      restoreScroll?.();
      restoreScroll = undefined;
    }
  };
}
