'use strict';

const fs = require('node:fs');
const path = require('node:path');
const logger = require('./logger');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');

const DEFAULT_CONFIG = {
  mpc: {
    host: '127.0.0.1',
    port: 13579,
    pollIntervalMs: 2000,
    requestTimeoutMs: 2500
  },
  discord: {
    clientId: '1461687438417072159',
    reconnectIntervalMs: 10000,
    activityMode: 'auto',      // 'auto' (Watching/Listening), 'watching', 'listening', 'classic'
    statusDisplay: 'details',  // 'details', 'state', 'name'
    showProgressBar: true,
    showRemainingTime: false,
    clearOnIdle: true,
    clearOnPause: true,
    pauseGraceSeconds: 0
  },
  parsing: {
    smartCleaning: true,
    ignoreBrackets: true,
    ignoreFiletype: true,
    replaceUnderscore: true,
    replaceDots: true,
    useFolderContext: true,
    readAudioTags: true,
    ignoredContextFolders: []
  },
  artwork: {
    enabled: true,
    cacheTtlDays: 7,
    tmdbApiKey: ''
  },
  privacy: {
    enabled: true,
    ignoredFolders: [],
    ignoredKeywords: [],
    ignoredExtensions: []
  },
  tray: {
    enabled: true,
    showStartupNotification: true
  },
  updates: {
    autoUpdate: true,
    intervalHours: 24
  }
};

function deepMerge(target, source) {
  const out = { ...target };
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return out;
  }
  for (const [key, value] of Object.entries(source)) {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof out[key] === 'object' &&
      out[key] !== null &&
      !Array.isArray(out[key])
    ) {
      out[key] = deepMerge(out[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function validateAndNormalize(cfg) {
  const port = Number(cfg.mpc.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    logger.warn(`Invalid mpc.port "${cfg.mpc.port}", falling back to 13579`);
    cfg.mpc.port = 13579;
  } else {
    cfg.mpc.port = port;
  }

  cfg.mpc.pollIntervalMs = Math.max(500, Number(cfg.mpc.pollIntervalMs) || 2000);
  cfg.mpc.requestTimeoutMs = Math.max(500, Number(cfg.mpc.requestTimeoutMs) || 2500);
  cfg.discord.reconnectIntervalMs = Math.max(2000, Number(cfg.discord.reconnectIntervalMs) || 10000);
  cfg.discord.pauseGraceSeconds = Math.max(0, Number(cfg.discord.pauseGraceSeconds) || 0);
  cfg.artwork.cacheTtlDays = Math.max(1, Number(cfg.artwork.cacheTtlDays) || 7);

  if (!Array.isArray(cfg.privacy.ignoredFolders)) cfg.privacy.ignoredFolders = [];
  if (!Array.isArray(cfg.privacy.ignoredKeywords)) cfg.privacy.ignoredKeywords = [];
  if (!Array.isArray(cfg.privacy.ignoredExtensions)) cfg.privacy.ignoredExtensions = [];
  if (!Array.isArray(cfg.parsing.ignoredContextFolders)) cfg.parsing.ignoredContextFolders = [];

  return cfg;
}

function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
      logger.info('Created default config.json');
      return validateAndNormalize(deepMerge(DEFAULT_CONFIG, {}));
    }

    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return validateAndNormalize(deepMerge(DEFAULT_CONFIG, parsed));
  } catch (err) {
    logger.error('Failed to read config.json, using defaults', err);
    return validateAndNormalize(deepMerge(DEFAULT_CONFIG, {}));
  }
}

module.exports = {
  CONFIG_PATH,
  DEFAULT_CONFIG,
  loadConfig
};
