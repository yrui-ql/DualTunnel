#!/usr/bin/env node
/**
 * Pre-push privacy & secret gate for DualTunnel open-source repository.
 * Blocks private configs, secret tokens, local user paths, and non-allowlisted IPs.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const IGNORE_DIRS = new Set(['node_modules', 'dist', 'target', '.git', 'binaries', 'gen', 'resources']);
const FORBIDDEN_FILENAMES = new Set([
  'profiles.json',
  'subscription.yaml',
  'runtime.yaml',
  'runtime-state.json',
  'dualtunnel-config.json',
]);

// Only loopback, public DNS, RFC 5737 doc IPs, and explicit mock placeholder IPs are allowed
const ALLOWED_IPS = new Set([
  '127.0.0.1',
  '223.5.5.5',
  '119.29.29.29',
  '203.0.113.0',
  '10.0.0.0',
  '172.16.0.0',
  '192.168.0.0',
  '10.0.0.1',
  '10.0.0.53',
  '10.10.0.1',
  '10.10.0.53',
  '10.20.30.40',
  '192.168.50.0',
  '192.168.50.1',
  '192.168.50.10',
]);

const SECRET_PATTERNS = [
  { name: 'Private Key Header', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Hardcoded Subscription Token', regex: /https?:\/\/[^\s'"]+(token|password|secret)=[A-Za-z0-9_\-]{12,}/i },
  { name: 'Hardcoded Bearer Token', regex: /Authorization:\s*Bearer\s+[A-Za-z0-9_\-\.]{20,}/i },
  { name: 'Local User Path', regex: /(C:\\Users\\|\/Users\/)[A-Za-z0-9._-]+/ },
];

const findings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);

    if (entry.isDirectory()) {
      walk(full);
      continue;
    }

    if (FORBIDDEN_FILENAMES.has(entry.name) || /^secret-.*\.bin$/i.test(entry.name)) {
      findings.push(`[FORBIDDEN FILE] ${rel} must never exist inside repository`);
      continue;
    }

    if (/\.(png|jpg|ico|icns|exe|msi|dmg|bin|mmdb|dat|woff2?|lock)$/i.test(entry.name)) continue;
    if (rel === path.join('scripts', 'privacy_check.mjs')) continue;

    const text = fs.readFileSync(full, 'utf8');
    for (const pat of SECRET_PATTERNS) {
      if (pat.regex.test(text)) {
        findings.push(`[${pat.name}] detected in ${rel}`);
      }
    }

    // Detect any non-allowlisted IPv4 address
    for (const match of text.matchAll(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g)) {
      const ip = match[1];
      if (!ALLOWED_IPS.has(ip)) {
        findings.push(`[Non-Allowlisted IP: ${ip}] detected in ${rel}`);
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error('❌ Privacy gate failed:');
  for (const f of findings) console.error('  -', f);
  process.exit(1);
}

console.log('✅ Privacy gate passed: zero secrets, private configs, user paths, or non-allowlisted IPs.');
