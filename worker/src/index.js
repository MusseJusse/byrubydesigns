const ROUTE_RE =
  /^\/art\/([a-z0-9-]+)\/([a-f0-9]{8,16})\/(\d{2,4})(?:\.(avif|webp))?$/;

const CONTENT_TYPES = {
  avif: "image/avif",
  webp: "image/webp",
};

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const FALLBACK_CACHE_CONTROL = "public, max-age=300";

function acceptsAvif(acceptHeader) {
  if (!acceptHeader) return false;
  for (const part of acceptHeader.split(",")) {
    const [rawType, ...params] = part.split(";");
    if (rawType.trim().toLowerCase() !== "image/avif") continue;
    let q = 1;
    for (const param of params) {
      const [key, val] = param.split("=");
      if (key?.trim().toLowerCase() === "q" && val !== undefined) {
        const parsed = Number.parseFloat(val.trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (q > 0) return true;
  }
  return false;
}

function etagMatches(header, etag, { strong = false } = {}) {
  if (!header || !etag) return false;
  if (header.trim() === "*") return true;
  const target = etag.trim();
  if (strong && target.startsWith("W/")) return false;
  const clean = (value) => value.trim().replace(/^W\//, "");
  return header.split(",").some((raw) => {
    const candidate = raw.trim();
    if (strong) return !candidate.startsWith("W/") && candidate === target;
    return clean(candidate) === clean(target);
  });
}

function preconditionStatus(request, etag) {
  const ifMatch = request.headers.get("If-Match");
  if (ifMatch && !etagMatches(ifMatch, etag, { strong: true })) {
    return 412;
  }
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
    return 304;
  }
  return null;
}

function buildStoredHeaders(format, etag, size) {
  const headers = new Headers();
  headers.set("Content-Type", CONTENT_TYPES[format]);
  headers.set("Cache-Control", IMMUTABLE_CACHE_CONTROL);
  if (etag) headers.set("ETag", etag);
  if (typeof size === "number") headers.set("Content-Length", String(size));
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function finalizeHeaders(baseHeaders, { negotiated, shortTtl }) {
  const headers = new Headers(baseHeaders);
  if (negotiated) headers.set("Vary", "Accept");
  else headers.delete("Vary");
  if (shortTtl) headers.set("Cache-Control", FALLBACK_CACHE_CONTROL);
  return headers;
}

function respondFromCached(cached, request, ctx, opts) {
  const headers = finalizeHeaders(cached.headers, opts);
  const preStatus = preconditionStatus(request, headers.get("ETag"));
  if (preStatus) {
    ctx.waitUntil(cached.body?.cancel().catch(() => {}) ?? Promise.resolve());
    return new Response(null, { status: preStatus, headers });
  }
  if (request.method === "HEAD") {
    ctx.waitUntil(cached.body?.cancel().catch(() => {}) ?? Promise.resolve());
    return new Response(null, { status: cached.status, headers });
  }
  return new Response(cached.body, { status: cached.status, headers });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
      });
    }

    const url = new URL(request.url);
    const match = ROUTE_RE.exec(url.pathname);
    if (!match) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const [, slug, hash, width, explicitFormat] = match;
    const negotiated = !explicitFormat;
    const preferredFormat =
      explicitFormat ||
      (acceptsAvif(request.headers.get("Accept")) ? "avif" : "webp");

    const cache = caches.default;
    const cacheKeyFor = (fmt) =>
      new Request(`${url.origin}/art/${slug}/${hash}/${width}.${fmt}`, {
        method: "GET",
      });
    const keyFor = (fmt) => `art/${slug}/${hash}/${width}.${fmt}`;

    const cachedPrimary = await cache.match(cacheKeyFor(preferredFormat));
    if (cachedPrimary) {
      return respondFromCached(cachedPrimary, request, ctx, {
        negotiated,
        shortTtl: false,
      });
    }

    const isHead = request.method === "HEAD";
    const ifMatch = request.headers.get("If-Match");
    const ifNoneMatch = request.headers.get("If-None-Match");
    const r2GetOptions =
      ifNoneMatch && !ifMatch
        ? { onlyIf: new Headers({ "If-None-Match": ifNoneMatch }) }
        : undefined;

    let resolvedFormat = preferredFormat;
    let fellBackToWebp = false;
    let object;

    try {
      const readObject = (fmt) =>
        isHead
          ? env.MEDIA.head(keyFor(fmt))
          : env.MEDIA.get(keyFor(fmt), r2GetOptions);

      object = await readObject(preferredFormat);

      if (!object && negotiated && preferredFormat === "avif") {
        resolvedFormat = "webp";
        fellBackToWebp = true;
        const cachedFallback = await cache.match(cacheKeyFor("webp"));
        if (cachedFallback) {
          return respondFromCached(cachedFallback, request, ctx, {
            negotiated: true,
            shortTtl: true,
          });
        }
        object = await readObject("webp");
      }
    } catch {
      return new Response("Bad Gateway", {
        status: 502,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (!object) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const storedHeaders = buildStoredHeaders(
      resolvedFormat,
      object.httpEtag,
      object.size,
    );
    const outHeaders = finalizeHeaders(storedHeaders, {
      negotiated,
      shortTtl: fellBackToWebp,
    });

    const preStatus = preconditionStatus(request, object.httpEtag);
    if (preStatus || (!isHead && !("body" in object))) {
      if ("body" in object && object.body) {
        ctx.waitUntil(object.body.cancel().catch(() => {}));
      }
      return new Response(null, { status: preStatus ?? 304, headers: outHeaders });
    }

    if (isHead) {
      return new Response(null, { status: 200, headers: outHeaders });
    }

    const [clientBody, cacheBody] = object.body.tee();
    ctx.waitUntil(
      cache
        .put(
          cacheKeyFor(resolvedFormat),
          new Response(cacheBody, { status: 200, headers: storedHeaders }),
        )
        .catch(() => {}),
    );

    return new Response(clientBody, { status: 200, headers: outHeaders });
  },
};
