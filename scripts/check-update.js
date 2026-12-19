'use strict';

/**
 * Smart dependency update checker invoked by run.bat.
 * Exit codes:
 *   0  = Up-to-date / disabled / offline (skip update)
 *   10 = node_modules missing (run npm install)
 *   20 = Due for update and online (run npm update)
 *
 * Also supports `--mark-updated` to stamp cache/last-update.txt.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const NODE_MODULES_DIR = path.join(ROOT_DIR, 'node_modules');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const CACHE_DIR = path.join(ROOT_DIR, 'cache');
const STAMP_FILE = path.join(CACHE_DIR, 'last-update.txt');

const args = new Set(process.argv.slice(2));

if (args.has('--mark-updated')) {
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.writeFileSync(STAMP_FILE, String(Date.now()), 'utf8');
  } catch {
    // best effort
  }
  process.exit(0);
}

function readUpdateConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      return {
        autoUpdate: cfg?.updates?.autoUpdate !== false,
        intervalHours: Math.max(1, Number(cfg?.updates?.intervalHours) || 24)
      };
    }
  } catch {
    // fallback to defaults
  }
  return { autoUpdate: true, intervalHours: 24 };
}

async function isRegistryReachable() {
  try {
    const res = await fetch('https://registry.npmjs.org/@xhayper/discord-rpc', {
      method: 'HEAD',
      signal: AbortSignal.timeout(3000)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const force = args.has('--force');

  // If node_modules is missing, we must install dependencies
  if (!fs.existsSync(NODE_MODULES_DIR)) {
    const online = await isRegistryReachable();
    process.exit(online ? 10 : 0);
  }

  const cfg = readUpdateConfig();
  if (!force) {
    if (!cfg.autoUpdate) {
      process.exit(0);
    }

    try {
      if (fs.existsSync(STAMP_FILE)) {
        const lastCheck = Number(fs.readFileSync(STAMP_FILE, 'utf8').trim());
        const intervalMs = cfg.intervalHours * 60 * 60 * 1000;
        if (Number.isFinite(lastCheck) && Date.now() - lastCheck < intervalMs) {
          process.exit(0);
        }
      }
    } catch {
      // proceed to check
    }
  }

  const online = await isRegistryReachable();
  if (!online) {
    process.exit(0);
  }

  process.exit(20);
}

main();
