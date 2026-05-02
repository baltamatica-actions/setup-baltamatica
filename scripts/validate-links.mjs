#!/usr/bin/env node
import fs from "node:fs";

const manifestPath = process.argv[2] ?? "manifest.json";
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
let failures = 0;

for (const [version, platforms] of Object.entries(manifest.versions ?? {})) {
  for (const [platform, entry] of Object.entries(platforms ?? {})) {
    const response = await fetch(entry.url, { method: "HEAD" });
    const length = response.headers.get("content-length");
    const label = `${version} ${platform}`;
    if (!response.ok) {
      console.error(`${label}: ${response.status} ${response.statusText} ${entry.url}`);
      failures += 1;
      continue;
    }
    console.log(`${label}: ${response.status} ${length ? `${length} bytes` : "unknown size"}`);
  }
}

if (failures > 0) {
  process.exit(1);
}
