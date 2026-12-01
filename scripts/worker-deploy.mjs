#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { getCloudflareAuth, readWranglerConfig } from "./lib/cloudflare.mjs";

async function main() {
  const wrangler = await readWranglerConfig();
  const { token, accountId, bucket } = await getCloudflareAuth();
  const scriptName = process.env.WORKER_NAME?.trim() || wrangler.name;
  const mainPath = path.resolve("worker", wrangler.main);
  const mainModule = path.basename(wrangler.main);
  const code = await fs.readFile(mainPath, "utf8");

  const bindings = (wrangler.r2_buckets ?? []).map((entry, idx) => ({
    type: "r2_bucket",
    name: entry.binding,
    bucket_name: idx === 0 ? bucket : entry.bucket_name,
  }));

  const metadata = {
    main_module: mainModule,
    compatibility_date: wrangler.compatibility_date,
    bindings,
  };

  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  form.append(
    mainModule,
    new Blob([code], { type: "application/javascript+module" }),
    mainModule,
  );

  const deploy = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${scriptName}`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    },
  );
  const deployText = await deploy.text();
  if (!deploy.ok) {
    throw new Error(
      `Worker deploy failed (${deploy.status}): ${deployText.slice(0, 300)}`,
    );
  }
  const deployJson = JSON.parse(deployText);
  if (!deployJson.success) {
    throw new Error(
      `Worker deploy failed: ${JSON.stringify(deployJson.errors ?? deployJson)}`,
    );
  }

  if (wrangler.workers_dev !== false) {
    const enable = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${scriptName}/subdomain`,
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
        `Enabling workers.dev subdomain failed (${enable.status}): ${(await enable.text()).slice(0, 300)}`,
      );
    }
  }

  console.log(
    `Deployed Worker "${scriptName}" (${mainModule}) bound to R2 bucket "${bucket}".`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
