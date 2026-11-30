#!/usr/bin/env node
// Builds the Chrome Web Store package.
//
// Copies the extension files into a staging directory, strips the manifest
// "key" field (the store forbids developer-supplied keys and assigns its own
// ID at first upload), and zips the result. The source manifest keeps its
// key so the local unpacked copy keeps a stable ID and its saved storage.
//
// Usage: node store/build-zip.mjs

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")).version;
const stage = join(root, "store", ".staging");
const out = join(root, "store", `discord-account-manager-v${version}.zip`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// extension files
for (const p of ["popup", "content", "icons", "PRIVACY.md", "LICENSE"]) {
  cpSync(join(root, p), join(stage, p), { recursive: true });
}

// manifest without the store-forbidden key field
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
delete manifest.key;
writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

// zip it
rmSync(out, { force: true });
execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${stage}\\*' -DestinationPath '${out}' -Force"`, { cwd: root });
rmSync(stage, { recursive: true });

console.log(`built ${out} (manifest key stripped, version ${version})`);
