import fs from "node:fs/promises";
import path from "node:path";

const WRANGLER_CONFIG_PATH = path.resolve("worker/wrangler.jsonc");

class NonRetryableError extends Error {
  constructor(message) {
    super(message);
    this.retryable = false;
  }
}

function stripJsonComments(text) {
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      if (i < text.length) out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i += 1;
      }
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export async function readWranglerConfig() {
  const raw = await fs.readFile(WRANGLER_CONFIG_PATH, "utf8");
  return JSON.parse(stripJsonComments(raw));
}

export async function getCloudflareAuth({ optional = false } = {}) {
  let token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token && process.env.CLOUDFLARE_API_TOKEN_FILE) {
    token = (
      await fs.readFile(process.env.CLOUDFLARE_API_TOKEN_FILE, "utf8")
    ).trim();
  }
  if (!token) {
    if (optional) return null;
    throw new Error(
      "Missing CLOUDFLARE_API_TOKEN (or CLOUDFLARE_API_TOKEN_FILE).",
    );
  }

  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!accountId) {
    const json = await withRetries("Cloudflare account lookup", async () => {
      const res = await fetch("https://api.cloudflare.com/client/v4/accounts", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const text = await res.text();
      if (!res.ok) {
        const message = `Unable to resolve Cloudflare account ID (${res.status}): ${text.slice(0, 300)}`;
        if (res.status >= 500 || res.status === 429) throw new Error(message);
        throw new NonRetryableError(message);
      }
      return JSON.parse(text);
    });
    if (!json.success || !json.result?.length) {
      throw new Error(
        `No Cloudflare accounts returned: ${JSON.stringify(json.errors ?? json)}`,
      );
    }
    if (json.result.length > 1) {
      const names = json.result.map((a) => `${a.name} (${a.id})`).join(", ");
      throw new Error(
        `Multiple Cloudflare accounts found (${names}). Set CLOUDFLARE_ACCOUNT_ID explicitly.`,
      );
    }
    accountId = json.result[0].id;
  }

  const wrangler = await readWranglerConfig();
  const defaultBucket = wrangler.r2_buckets?.[0]?.bucket_name;
  const bucket = process.env.R2_BUCKET?.trim() || defaultBucket;
  if (!bucket) {
    throw new Error("Missing R2 bucket name in R2_BUCKET or worker/wrangler.jsonc.");
  }

  return { token, accountId, bucket };
}

function encodeObjectKey(key) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function withRetries(label, fn) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (err?.retryable === false) throw err;
      lastError = err;
      if (attempt === 4) throw lastError;
    }
    await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** (attempt - 1)));
  }
  throw lastError ?? new Error(`${label} failed`);
}

export async function r2Put(auth, key, body, contentType) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${auth.accountId}/r2/buckets/${auth.bucket}/objects/${encodeObjectKey(key)}`;
  await withRetries(`R2 PUT ${key}`, async () => {
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": contentType,
      },
      body,
    });
    if (res.ok) return;
    const text = (await res.text()).slice(0, 300);
    const message = `R2 PUT ${key} failed (${res.status}): ${text}`;
    if (res.status >= 500 || res.status === 429) {
      throw new Error(message);
    }
    throw new NonRetryableError(message);
  });
}

export async function r2Get(auth, key) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${auth.accountId}/r2/buckets/${auth.bucket}/objects/${encodeObjectKey(key)}`;
  return withRetries(`R2 GET ${key}`, async () => {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    const text = (await res.text()).slice(0, 300);
    const message = `R2 GET ${key} failed (${res.status}): ${text}`;
    if (res.status >= 500 || res.status === 429) {
      throw new Error(message);
    }
    throw new NonRetryableError(message);
  });
}
