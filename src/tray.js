'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const logger = require('./logger');

const ROOT_DIR = path.resolve(__dirname, '..');
const TRAY_SCRIPT = path.join(ROOT_DIR, 'tray', 'tray.ps1');
const ICON_PATH = path.join(ROOT_DIR, 'assets', 'icon.ico');

class TrayBridge {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.child = null;
    this.isStopping = false;
  }

  start({ showStartupNotification = true } = {}) {
    if (process.platform !== 'win32') return false;
    if (this.child) return true;

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass',
      '-File', TRAY_SCRIPT,
      '-IconPath', ICON_PATH,
      '-ParentPid', String(process.pid)
    ];
    if (showStartupNotification) {
      args.push('-ShowStartupBalloon');
    }

    try {
      const child = spawn('powershell.exe', args, {
        cwd: ROOT_DIR,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.child = child;

      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const msg = JSON.parse(trimmed);
          this.handleMessage(msg);
        } catch {
          logger.debug(`Tray stdout: ${trimmed}`);
        }
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) logger.warn(`Tray stderr: ${text}`);
      });

      child.on('exit', (code) => {
        this.child = null;
        if (!this.isStopping) {
          logger.info(`System Tray exited (code ${code})`);
          if (typeof this.handlers.onExit === 'function') {
            this.handlers.onExit('tray-closed');
          }
        }
      });

      child.on('error', (err) => {
        logger.error('Failed to start System Tray process', err);
        this.child = null;
      });

      return true;
    } catch (err) {
      logger.error('Error spawning System Tray', err);
      return false;
    }
  }

  handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.action) {
      case 'toggle_pause':
        this.handlers.onTogglePause?.();
        break;
      case 'reload_config':
        this.handlers.onReloadConfig?.();
        break;
      case 'edit_config':
        this.handlers.onEditConfig?.();
        break;
      case 'view_log':
        this.handlers.onViewLog?.();
        break;
      case 'clear_cache':
        this.handlers.onClearCache?.();
        break;
      case 'check_updates':
        this.handlers.onCheckUpdates?.();
        break;
      case 'exit':
      case 'session_ending':
        this.handlers.onExit?.(msg.action);
        break;
      default:
        break;
    }
  }

  send(payload) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) return;
    try {
      this.child.stdin.write(JSON.stringify(payload) + '\n');
    } catch {
      // ignore broken pipe on shutdown
    }
  }

  updateStatus({ tooltip, statusLine, paused }) {
    this.send({
      cmd: 'update',
      tooltip: String(tooltip || 'MPC-HC Discord RPC 2.0'),
      statusLine: String(statusLine || 'Running'),
      paused: Boolean(paused)
    });
  }

  notify(title, text) {
    this.send({
      cmd: 'notify',
      title: String(title || 'MPC-HC Discord RPC'),
      text: String(text || '')
    });
  }

  stop() {
    this.isStopping = true;
    if (this.child) {
      try {
        this.send({ cmd: 'quit' });
      } catch {
        // ignore
      }
      const proc = this.child;
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill();
        } catch {
          // ignore
        }
      }, 600).unref();
      this.child = null;
    }
  }
}

module.exports = {
  TrayBridge
};
