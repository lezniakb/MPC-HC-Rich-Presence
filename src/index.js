'use strict';

const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const logger = require('./logger');
const { loadConfig, CONFIG_PATH } = require('./config');
const { fetchMpcStatus } = require('./mpc');
const { PresenceManager } = require('./presence');
const { clearArtworkCache } = require('./artwork');
const { TrayBridge } = require('./tray');

const ROOT_DIR = path.resolve(__dirname, '..');
const PIPE_NAME = '\\\\.\\pipe\\mpc-hc-discord-rpc-v2-singleton';

let config = loadConfig();
let lockServer = null;
let pollTimer = null;
let isPolling = false;
let lastMpcConnected = false;
let currentStatusText = 'Waiting for MPC-HC...';
let shuttingDown = false;

const tray = new TrayBridge({
  onTogglePause: () => {
    const next = !presence.isPausedByUser;
    presence.setPausedByUser(next);
    logger.info(next ? 'Rich Presence paused via System Tray' : 'Rich Presence resumed via System Tray');
    tray.notify(
      'MPC-HC Discord RPC 2.0',
      next ? 'Rich Presence paused.' : 'Rich Presence resumed.'
    );
    syncTrayUi();
    if (!next) {
      pollMpcOnce();
    }
  },
  onReloadConfig: () => {
    config = loadConfig();
    presence.resetPlaybackState();
    restartPollLoop();
    logger.info('Configuration reloaded from config.json');
    tray.notify('MPC-HC Discord RPC 2.0', 'Configuration reloaded.');
    syncTrayUi();
    pollMpcOnce();
  },
  onEditConfig: () => {
    openInEditor(CONFIG_PATH);
  },
  onViewLog: () => {
    openInEditor(logger.LOG_FILE);
  },
  onClearCache: () => {
    clearArtworkCache();
    presence.resetPlaybackState();
    logger.info('Cleared artwork cache');
    tray.notify('MPC-HC Discord RPC 2.0', 'Artwork cache cleared.');
    pollMpcOnce();
  },
  onCheckUpdates: () => {
    const updateBat = path.join(ROOT_DIR, 'update.bat');
    logger.info('Launching manual npm dependency updater...');
    const child = spawn('cmd.exe', ['/c', 'start', '""', updateBat], {
      cwd: ROOT_DIR,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
  },
  onExit: (reason) => {
    gracefulShutdown(reason || 'tray-exit');
  }
});

const presence = new PresenceManager(
  () => config,
  () => syncTrayUi()
);

function openInEditor(filePath) {
  try {
    const child = spawn('notepad.exe', [filePath], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
  } catch (err) {
    logger.error(`Failed to open ${filePath}`, err);
  }
}

function syncTrayUi() {
  const conn = presence.getConnectionState();
  const discordLabel = conn.discordConnected ? 'Discord: Connected' : 'Discord: Waiting...';
  const mpcLabel = lastMpcConnected ? 'MPC: Connected' : 'MPC: Not detected';
  const stateSummary = conn.pausedByUser ? 'Paused (RPC Off)' : currentStatusText;

  const statusLine = `${discordLabel} | ${mpcLabel}`;
  const tooltip = `MPC-HC Discord RPC 2.0\n${stateSummary}`;

  tray.updateStatus({
    tooltip,
    statusLine: `${statusLine} — ${stateSummary}`,
    paused: conn.pausedByUser
  });
}

async function pollMpcOnce() {
  if (shuttingDown || isPolling) return;
  isPolling = true;
  try {
    const mpcStatus = await fetchMpcStatus(config.mpc);
    if (!lastMpcConnected) {
      logger.info(`Connected to ${mpcStatus.mpcFork} Web Interface on port ${config.mpc.port}`);
      lastMpcConnected = true;
    }

    const result = await presence.handleMpcUpdate(mpcStatus);
    if (result?.statusText && result.statusText !== currentStatusText) {
      currentStatusText = result.statusText;
      syncTrayUi();
    }
  } catch {
    if (lastMpcConnected) {
      logger.info('MPC-HC/MPC-BE closed or unreachable. Clearing Rich Presence.');
      lastMpcConnected = false;
      currentStatusText = 'Waiting for MPC-HC...';
      await presence.clearPresence('MPC disconnected');
      syncTrayUi();
    }
  } finally {
    isPolling = false;
  }
}

function restartPollLoop() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  pollTimer = setInterval(pollMpcOnce, config.mpc.pollIntervalMs);
}

function acquireSingleInstanceLock() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      socket.on('data', (data) => {
        const msg = data.toString('utf8').trim();
        if (msg === 'PING') {
          tray.notify(
            'MPC-HC Discord RPC 2.0',
            'Already running in your System Tray. Right-click the tray icon for options.'
          );
        }
      });
    });

    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
        // Ping running instance so user gets feedback
        const client = net.connect(PIPE_NAME, () => {
          client.end('PING\n');
          resolve(false);
        });
        client.on('error', () => resolve(false));
        setTimeout(() => resolve(false), 1000).unref();
      } else {
        logger.warn('Single-instance lock error, continuing anyway', err);
        resolve(true);
      }
    });

    server.listen(PIPE_NAME, () => {
      lockServer = server;
      resolve(true);
    });
  });
}

async function gracefulShutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Shutting down MPC-HC Discord RPC 2.0 (${reason})...`);

  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  tray.stop();

  try {
    await presence.shutdown();
  } catch {
    // ignore
  }

  if (lockServer) {
    try {
      lockServer.close();
    } catch {
      // ignore
    }
    lockServer = null;
  }

  logger.info('Shutdown complete.');
  process.exit(0);
}

async function main() {
  const acquired = await acquireSingleInstanceLock();
  if (!acquired) {
    logger.info('Another instance is already running. Exiting duplicate launch.');
    process.exit(0);
    return;
  }

  logger.info('Starting MPC-HC Discord RPC v2.0.0...');

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', err);
  });
  process.on('unhandledRejection', (err) => {
    logger.error('Unhandled promise rejection', err);
  });

  if (config.tray.enabled && !process.argv.includes('--no-tray')) {
    tray.start({ showStartupNotification: config.tray.showStartupNotification });
  }

  syncTrayUi();
  presence.connect();
  restartPollLoop();
  pollMpcOnce();
}

main();
