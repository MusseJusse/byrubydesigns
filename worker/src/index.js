const ROUTE_RE =
  /^\/art\/([a-z0-9-]+)\/([a-f0-9]{8,16})\/(\d{2,4})(?:\.(avif|webp))?$/;

const CONTENT_TYPES = {
  avif: "image/avif",
  webp: "image/webp",
};

function etagMatches(header, etag) {
  if (!header || !etag) return false;
  if (header.trim() === "*") return true;
  const clean = (value) => value.trim().replace(/^W\//, "");
  const target = clean(etag);
  return header.split(",").some((candidate) => clean(candidate) === target);
}

function buildHeaders(format, etag, negotiated) {
  const headers = new Headers();
  headers.set("Content-Type", CONTENT_TYPES[format]);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  if (etag) headers.set("ETag", etag);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("X-Content-Type-Options", "nosniff");
  if (negotiated) headers.set("Vary", "Accept");
  return headers;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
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
    const accept = request.headers.get("Accept") ?? "";
    let format =
      explicitFormat || (/\bimage\/avif\b/i.test(accept) ? "avif" : "webp");

    const cache = caches.default;
    const cacheKeyFor = (fmt) =>
      new Request(`${url.origin}/art/${slug}/${hash}/${width}.${fmt}`, {
        method: "GET",
      });

    const ifNoneMatch = request.headers.get("If-None-Match");
    const cached = await cache.match(cacheKeyFor(format));
    if (cached) {
      if (etagMatches(ifNoneMatch, cached.headers.get("ETag"))) {
        ctx.waitUntil(cached.body?.cancel() ?? Promise.resolve());
        return new Response(null, { status: 304, headers: cached.headers });
      }
      if (request.method === "HEAD") {
        ctx.waitUntil(cached.body?.cancel() ?? Promise.resolve());
        return new Response(null, {
          status: cached.status,
          headers: cached.headers,
        });
      }
      return cached;
    }

    const keyFor = (fmt) => `art/${slug}/${hash}/${width}.${fmt}`;

    if (request.method === "HEAD") {
      let head = await env.MEDIA.head(keyFor(format));
      if (!head && negotiated && format === "avif") {
        format = "webp";
        head = await env.MEDIA.head(keyFor(format));
      }
      if (!head) {
        return new Response("Not Found", {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
      }
      const headers = buildHeaders(format, head.httpEtag, negotiated);
      headers.set("Content-Length", String(head.size));
      if (etagMatches(ifNoneMatch, head.httpEtag)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(null, { status: 200, headers });
    }

    let object = await env.MEDIA.get(keyFor(format));
    if (!object && negotiated && format === "avif") {
      format = "webp";
      object = await env.MEDIA.get(keyFor(format));
    }
    if (!object) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const headers = buildHeaders(format, object.httpEtag, negotiated);
    if (etagMatches(ifNoneMatch, object.httpEtag)) {
      ctx.waitUntil(object.body?.cancel() ?? Promise.resolve());
      return new Response(null, { status: 304, headers });
    }

    const response = new Response(object.body, { status: 200, headers });
    ctx.waitUntil(cache.put(cacheKeyFor(format), response.clone()));
    return response;
  },
};
