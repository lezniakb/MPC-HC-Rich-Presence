'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOG_DIR = path.join(ROOT_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'mpc-rpc.log');
const OLD_LOG_FILE = path.join(LOG_DIR, 'mpc-rpc.old.log');
const MAX_LOG_BYTES = 2 * 1024 * 1024; // 2 MB

let consoleEnabled = process.argv.includes('--console');

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function rotateIfNeeded() {
  try {
    if (fs.existsSync(LOG_FILE)) {
      const stat = fs.statSync(LOG_FILE);
      if (stat.size >= MAX_LOG_BYTES) {
        if (fs.existsSync(OLD_LOG_FILE)) {
          fs.unlinkSync(OLD_LOG_FILE);
        }
        fs.renameSync(LOG_FILE, OLD_LOG_FILE);
      }
    }
  } catch {
    // Never crash the app because of log rotation
  }
}

function timestamp() {
  const now = new Date();
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function formatMessage(level, message, meta) {
  let line = `[${timestamp()}] [${level.toUpperCase()}] ${message}`;
  if (meta !== undefined && meta !== null) {
    if (meta instanceof Error) {
      line += ` | ${meta.message}`;
    } else if (typeof meta === 'object') {
      try {
        line += ` | ${JSON.stringify(meta)}`;
      } catch {
        line += ` | ${String(meta)}`;
      }
    } else {
      line += ` | ${String(meta)}`;
    }
  }
  return line;
}

function write(level, message, meta) {
  const line = formatMessage(level, message, meta);
  try {
    ensureLogDir();
    rotateIfNeeded();
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {
    // Ignore file write errors
  }

  if (consoleEnabled) {
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }
}

module.exports = {
  LOG_FILE,
  setConsoleEnabled(enabled) {
    consoleEnabled = Boolean(enabled);
  },
  info: (msg, meta) => write('info', msg, meta),
  warn: (msg, meta) => write('warn', msg, meta),
  error: (msg, meta) => write('error', msg, meta),
  debug: (msg, meta) => {
    if (process.argv.includes('--debug')) {
      write('debug', msg, meta);
    }
  }
};
