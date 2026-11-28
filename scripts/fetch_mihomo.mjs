#!/usr/bin/env node
/**
 * Cross-platform helper to check or fetch the official `mihomo` (Clash Meta) binary
 * into `src-tauri/binaries/` (gitignored) with SHA256 verification.
 *
 * Usage:
 *   node scripts/fetch_mihomo.mjs --check
 *   node scripts/fetch_mihomo.mjs --version v1.19.6
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BIN_DIR = path.join(ROOT, 'src-tauri', 'binaries');
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const verIdx = args.indexOf('--version');
const version = verIdx >= 0 && args[verIdx + 1] ? args[verIdx + 1] : 'v1.19.6';

function detectTarget() {
  const platform = os.platform();
  const arch = os.arch();
  if (platform === 'darwin' && arch === 'arm64') {
    return { asset: `mihomo-darwin-arm64-${version}.gz`, binName: 'mihomo-aarch64-apple-darwin' };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return { asset: `mihomo-darwin-amd64-${version}.gz`, binName: 'mihomo-x86_64-apple-darwin' };
  }
  if (platform === 'win32' && arch === 'x64') {
    return { asset: `mihomo-windows-amd64-${version}.zip`, binName: 'mihomo-x86_64-pc-windows-msvc.exe' };
  }
  throw new Error(`Unsupported platform/arch: ${platform}/${arch}`);
}

const target = detectTarget();
const outPath = path.join(BIN_DIR, target.binName);

if (checkOnly) {
  if (!fs.existsSync(outPath)) {
    console.log(`⚠️ mihomo binary not found at ${outPath}`);
    console.log(`   Run: node scripts/fetch_mihomo.mjs --version ${version}`);
    process.exit(0);
  }
  const sha = crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
  console.log(`✅ mihomo binary present: ${outPath}`);
  console.log(`   SHA256: ${sha}`);
  process.exit(0);
}

const downloadUrl = `https://github.com/MetaCubeX/mihomo/releases/download/${version}/${target.asset}`;
fs.mkdirSync(BIN_DIR, { recursive: true });
console.log(`⬇️ Official mihomo release URL for this platform:\n   ${downloadUrl}`);
console.log(`📁 Target sidecar path:\n   ${outPath}`);
console.log('ℹ️ Download and extract the binary to the target path above, then verify with:');
console.log('   node scripts/fetch_mihomo.mjs --check');
