#!/usr/bin/env node
/**
 * Populates `src-tauri/resources/` with the official open-source `mihomo` core
 * and GeoIP/GeoSite databases (`Country.mmdb`, `geoip.dat`, `geosite.dat`) so
 * both macOS `.dmg` and Windows `.exe/.msi` installers work 100% standalone
 * out of the box when replacing Clash Verge.
 *
 * Usage:
 *   node scripts/fetch_mihomo.mjs --bundle
 *   node scripts/fetch_mihomo.mjs --check
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const RES_DIR = path.join(ROOT, 'src-tauri', 'resources');
const MIHOMO_VERSION = 'v1.19.34';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');

function getPlatformTarget() {
  const platform = os.platform();
  const arch = os.arch();
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      isWin: false,
      binName: 'mihomo',
      assetUrl: `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-darwin-arm64-${MIHOMO_VERSION}.gz`,
      archiveKind: 'gz',
    };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return {
      isWin: false,
      binName: 'mihomo',
      assetUrl: `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-darwin-amd64-${MIHOMO_VERSION}.gz`,
      archiveKind: 'gz',
    };
  }
  if (platform === 'win32') {
    return {
      isWin: true,
      binName: 'mihomo.exe',
      assetUrl: `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-windows-amd64-${MIHOMO_VERSION}.zip`,
      archiveKind: 'zip',
    };
  }
  throw new Error(`Unsupported platform/arch: ${platform}/${arch}`);
}

const GEO_FILES = [
  {
    name: 'Country.mmdb',
    url: 'https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/country.mmdb',
  },
  {
    name: 'geoip.dat',
    url: 'https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geoip.dat',
  },
  {
    name: 'geosite.dat',
    url: 'https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat',
  },
];

function resolveLocalCacheDir() {
  if (os.platform() === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'dualtunnel', 'DualTunnel', 'data');
  }
  if (os.platform() === 'darwin' && process.env.HOME) {
    return path.join(
      process.env.HOME,
      'Library',
      'Application Support',
      'com.dualtunnel.DualTunnel',
    );
  }
  return null;
}

async function downloadBuffer(url) {
  console.log(`⬇️ Fetching ${url} ...`);
  const resp = await fetch(url, { redirect: 'follow' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} while fetching ${url}`);
  }
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

async function main() {
  const target = getPlatformTarget();
  fs.mkdirSync(RES_DIR, { recursive: true });

  const binDest = path.join(RES_DIR, target.binName);

  if (checkOnly) {
    const missing = [target.binName, ...GEO_FILES.map((g) => g.name)].filter(
      (f) => !fs.existsSync(path.join(RES_DIR, f)),
    );
    if (missing.length > 0) {
      console.log(`⚠️ Missing bundled engine files in src-tauri/resources: ${missing.join(', ')}`);
      process.exit(1);
    }
    console.log('✅ All mihomo & GeoDB bundle resources are present.');
    return;
  }

  const cacheDir = resolveLocalCacheDir();

  // 1. Ensure mihomo binary
  if (!fs.existsSync(binDest) || fs.statSync(binDest).size < 1_000_000) {
    const cachedBin = cacheDir ? path.join(cacheDir, 'bin', target.binName) : null;
    if (cachedBin && fs.existsSync(cachedBin) && fs.statSync(cachedBin).size > 5_000_000) {
      console.log(`📦 Using cached local ${target.binName}`);
      fs.copyFileSync(cachedBin, binDest);
    } else {
      const buf = await downloadBuffer(target.assetUrl);
      if (target.archiveKind === 'gz') {
        const raw = zlib.gunzipSync(buf);
        fs.writeFileSync(binDest, raw);
      } else {
        const tmpZip = path.join(os.tmpdir(), `mihomo-${Date.now()}.zip`);
        const tmpExtract = path.join(os.tmpdir(), `mihomo-ext-${Date.now()}`);
        fs.writeFileSync(tmpZip, buf);
        fs.mkdirSync(tmpExtract, { recursive: true });
        execFileSync(
          'powershell',
          ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${tmpZip}' -DestinationPath '${tmpExtract}' -Force`],
          { stdio: 'inherit' },
        );
        const extracted = fs
          .readdirSync(tmpExtract)
          .find((f) => f.toLowerCase().endsWith('.exe'));
        if (!extracted) throw new Error('No .exe found inside mihomo zip archive');
        fs.copyFileSync(path.join(tmpExtract, extracted), binDest);
        fs.rmSync(tmpZip, { force: true });
        fs.rmSync(tmpExtract, { recursive: true, force: true });
      }
    }
    if (!target.isWin) {
      fs.chmodSync(binDest, 0o755);
    }
  }

  // 2. Ensure Country.mmdb, geoip.dat, geosite.dat
  for (const geo of GEO_FILES) {
    const dest = path.join(RES_DIR, geo.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100_000) continue;

    const cachedGeo = cacheDir ? path.join(cacheDir, 'mihomo', geo.name) : null;
    if (cachedGeo && fs.existsSync(cachedGeo) && fs.statSync(cachedGeo).size > 100_000) {
      console.log(`📦 Using cached local ${geo.name}`);
      fs.copyFileSync(cachedGeo, dest);
    } else {
      const buf = await downloadBuffer(geo.url);
      fs.writeFileSync(dest, buf);
    }
  }

  console.log(`✅ Prepared standalone bundle resources in ${RES_DIR}`);
}

main().catch((err) => {
  console.error('❌ fetch_mihomo failed:', err);
  process.exit(1);
});
