#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";

const WORKER_SCRIPT = path.resolve("worker/src/index.js");
const SCRIPT_NAME = process.env.WORKER_NAME?.trim() || "media";
const BUCKET_NAME = process.env.R2_BUCKET?.trim() || "byrubydesigns-media";

async function getCloudflareAuth() {
  let token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token && process.env.CLOUDFLARE_API_TOKEN_FILE) {
    token = (
      await fs.readFile(process.env.CLOUDFLARE_API_TOKEN_FILE, "utf8")
    ).trim();
  }
  if (!token) {
    throw new Error(
      "Missing CLOUDFLARE_API_TOKEN (or CLOUDFLARE_API_TOKEN_FILE).",
    );
  }
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!accountId) {
    const res = await fetch("https://api.cloudflare.com/client/v4/accounts", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json();
    if (!res.ok || !json.success || !json.result?.length) {
      throw new Error(
        `Unable to resolve Cloudflare account ID (${res.status}): ${JSON.stringify(json.errors ?? json)}`,
      );
    }
    accountId = json.result[0].id;
  }
  return { token, accountId };
}

async function main() {
  const { token, accountId } = await getCloudflareAuth();
  const code = await fs.readFile(WORKER_SCRIPT, "utf8");

  const metadata = {
    main_module: "index.js",
    compatibility_date: "2026-01-01",
    bindings: [
      { type: "r2_bucket", name: "MEDIA", bucket_name: BUCKET_NAME },
    ],
  };

  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  form.append(
    "index.js",
    new Blob([code], { type: "application/javascript+module" }),
    "index.js",
  );

  const deploy = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${SCRIPT_NAME}`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    },
  );
  const deployJson = await deploy.json();
  if (!deploy.ok || !deployJson.success) {
    throw new Error(
      `Worker deploy failed (${deploy.status}): ${JSON.stringify(deployJson.errors ?? deployJson)}`,
    );
  }

  const enable = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${SCRIPT_NAME}/subdomain`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled: true }),
    },
  );
  if (!enable.ok) {
    throw new Error(
      `Enabling workers.dev subdomain failed (${enable.status}): ${await enable.text()}`,
    );
  }

  console.log(`Deployed Worker "${SCRIPT_NAME}" bound to R2 bucket "${BUCKET_NAME}".`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
