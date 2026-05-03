#!/usr/bin/env node
import fs from "node:fs";

const manifestPath = process.argv[2] ?? "manifest.json";
const allowedPlatforms = new Set([
  "linux-x64",
  "linux-arm64",
  "macos-x64",
  "macos-arm64",
  "windows-x64",
  "windows-arm64"
]);
const allowedArchiveTypes = new Set(["tar", "zip", "7z", "deb", "dmg", "exe", "msi", "pkg"]);

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

if (typeof manifest.latest !== "string" || manifest.latest.length === 0) {
  fail("manifest.latest must be a non-empty string");
}

if (!manifest.versions || typeof manifest.versions !== "object" || Array.isArray(manifest.versions)) {
  fail("manifest.versions must be an object");
}

for (const [alias, version] of Object.entries(manifest.aliases ?? {})) {
  if (typeof alias !== "string" || typeof version !== "string") {
    fail("manifest.aliases must map strings to strings");
  }
}

for (const [version, platforms] of Object.entries(manifest.versions ?? {})) {
  if (!platforms || typeof platforms !== "object" || Array.isArray(platforms)) {
    fail(`manifest.versions.${version} must be an object`);
    continue;
  }

  for (const [platform, entry] of Object.entries(platforms)) {
    if (!allowedPlatforms.has(platform)) {
      fail(`Unsupported platform key: ${platform}`);
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      fail(`${version}.${platform} must be an object`);
      continue;
    }
    if (typeof entry.url !== "string" || !/^https?:\/\//i.test(entry.url)) {
      fail(`${version}.${platform}.url must be an http(s) URL`);
    }
    if (entry.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
      fail(`${version}.${platform}.sha256 must be a 64-character hex string`);
    }
    if (entry.archiveType !== undefined && !allowedArchiveTypes.has(entry.archiveType)) {
      fail(`${version}.${platform}.archiveType is unsupported: ${entry.archiveType}`);
    }
    if (entry.installCommand !== undefined && typeof entry.installCommand !== "string") {
      fail(`${version}.${platform}.installCommand must be a string`);
    }
  }
}

if (process.exitCode) {
  process.exit(process.exitCode);
}

console.log(`${manifestPath} is valid`);
