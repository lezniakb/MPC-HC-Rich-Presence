'use strict';

const { Client } = require('@xhayper/discord-rpc');
const logger = require('./logger');
const { parseMedia, detectMediaKind } = require('./parser');
const { readAudioTags } = require('./audioTags');
const { checkPrivacy } = require('./privacy');
const { lookupArtwork, normalizeTitle } = require('./artwork');
const path = require('node:path');

const ACTIVITY_TYPE = {
  PLAYING: 0,
  LISTENING: 2,
  WATCHING: 3
};

const STATUS_DISPLAY_TYPE = {
  name: 0,
  state: 1,
  details: 2
};

const STATE_INFO = {
  '-1': { label: 'Idling', smallKey: 'stop_small' },
  '0': { label: 'Stopped', smallKey: 'stop_small' },
  '1': { label: 'Paused', smallKey: 'pause_small' },
  '2': { label: 'Playing', smallKey: 'play_small' }
};

function clampField(str, maxLen = 128) {
  if (!str) return undefined;
  let out = String(str).trim();
  if (!out) return undefined;
  if (out.length === 1) {
    // Discord rejects 1-character details/state fields
    out = `${out} `;
  }
  if (out.length > maxLen) {
    return out.slice(0, maxLen - 3) + '...';
  }
  return out;
}

class PresenceManager {
  constructor(getConfig, onStatusChange) {
    this.getConfig = getConfig;
    this.onStatusChange = onStatusChange || (() => {});
    this.client = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.isStopped = false;
    this.isPausedByUser = false;
    this.reconnectTimer = null;

    this.hasActivePresence = false;
    this.lastSnapshot = null;
    this.pauseStartedAt = null;
    this.lastLoggedSummary = '';
  }

  getConnectionState() {
    return {
      discordConnected: this.isConnected,
      pausedByUser: this.isPausedByUser,
      hasActivePresence: this.hasActivePresence
    };
  }

  resetPlaybackState() {
    this.lastSnapshot = null;
    this.pauseStartedAt = null;
  }

  setPausedByUser(paused) {
    this.isPausedByUser = Boolean(paused);
    this.resetPlaybackState();
    if (this.isPausedByUser) {
      this.clearPresence('Paused from System Tray');
    }
    this.onStatusChange();
  }

  async connect() {
    if (this.isStopped || this.isConnecting || this.isConnected) return;
    this.isConnecting = true;
    this.clearReconnectTimer();

    const cfg = this.getConfig();

    if (this.client) {
      try {
        await this.client.destroy();
      } catch {
        // ignore cleanup errors
      }
      this.client = null;
    }

    const client = new Client({
      clientId: cfg.discord.clientId
    });
    this.client = client;

    client.on('ready', () => {
      if (this.client !== client || this.isStopped) return;
      this.isConnected = true;
      this.isConnecting = false;
      this.resetPlaybackState();
      const userTag = client.user?.username || 'Discord';
      logger.info(`Connected to Discord RPC as ${userTag}`);
      this.onStatusChange();
    });

    client.on('disconnected', () => {
      if (this.client !== client) return;
      const wasConnected = this.isConnected;
      this.isConnected = false;
      this.isConnecting = false;
      this.hasActivePresence = false;
      this.resetPlaybackState();
      if (wasConnected && !this.isStopped) {
        logger.warn('Disconnected from Discord. Scheduling reconnect...');
      }
      this.onStatusChange();
      this.scheduleReconnect();
    });

    try {
      await client.login();
    } catch (err) {
      this.isConnected = false;
      this.isConnecting = false;
      if (!this.isStopped) {
        logger.debug('Discord not available yet, retrying soon', err);
        this.scheduleReconnect();
      }
      this.onStatusChange();
    }
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  scheduleReconnect() {
    if (this.isStopped || this.reconnectTimer) return;
    const delay = this.getConfig().discord.reconnectIntervalMs;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  async clearPresence(reason) {
    if (this.hasActivePresence && this.isConnected && this.client?.user) {
      try {
        await this.client.user.clearActivity();
        logger.info(`Cleared Discord Rich Presence (${reason})`);
      } catch (err) {
        logger.warn('Failed to clear Discord activity', err);
      }
    }
    this.hasActivePresence = false;
    this.resetPlaybackState();
  }

  resolveActivityType(media, discordCfg) {
    const mode = (discordCfg.activityMode || 'auto').toLowerCase();
    if (mode === 'classic' || mode === 'playing') return ACTIVITY_TYPE.PLAYING;
    if (mode === 'watching') return ACTIVITY_TYPE.WATCHING;
    if (mode === 'listening') return ACTIVITY_TYPE.LISTENING;
    return media.mediaKind === 'audio' ? ACTIVITY_TYPE.LISTENING : ACTIVITY_TYPE.WATCHING;
  }

  shouldUpdatePresence(nextHash, state, positionMs) {
    if (!this.lastSnapshot || !this.hasActivePresence) return true;
    if (this.lastSnapshot.hash !== nextHash) return true;
    if (this.lastSnapshot.state !== state) return true;

    if (state === 2) {
      // Compare actual playback position against expected position based on wall-clock elapsed time
      const elapsedWallMs = Date.now() - this.lastSnapshot.sentAt;
      const expectedPosMs = this.lastSnapshot.positionMs + elapsedWallMs;
      const driftMs = Math.abs(positionMs - expectedPosMs);
      return driftMs > 4000;
    }

    if (state === 1) {
      // If user seeks while paused (when clearOnPause is false), refresh timestamp text
      return Math.abs(positionMs - this.lastSnapshot.positionMs) > 2000;
    }

    return false;
  }

  async handleMpcUpdate(mpcStatus) {
    if (this.isStopped) return { statusText: 'Stopping...', hiddenByPrivacy: false };

    const cfg = this.getConfig();
    const discordCfg = cfg.discord;

    if (this.isPausedByUser) {
      return { statusText: 'RPC Paused by user', hiddenByPrivacy: false };
    }

    // 1. Privacy filter check
    const privacyResult = checkPrivacy(mpcStatus, cfg.privacy);
    if (privacyResult.hidden) {
      if (this.hasActivePresence) {
        await this.clearPresence(privacyResult.reason);
      }
      return { statusText: 'Hidden (Privacy Filter)', hiddenByPrivacy: true };
    }

    const stateCode = mpcStatus.state;
    const stateMeta = STATE_INFO[String(stateCode)];
    if (!stateMeta) {
      return { statusText: 'MPC-HC Active', hiddenByPrivacy: false };
    }

    // 2. Idle / Stopped handling
    if (stateCode === -1 || stateCode === 0) {
      this.pauseStartedAt = null;
      if (discordCfg.clearOnIdle) {
        if (this.hasActivePresence) {
          await this.clearPresence(`MPC ${stateMeta.label}`);
        }
        return { statusText: `MPC ${stateMeta.label} (Status Cleared)`, hiddenByPrivacy: false };
      }

      if (!this.isConnected || !this.client?.user) {
        return { statusText: `MPC ${stateMeta.label} (Waiting for Discord)`, hiddenByPrivacy: false };
      }

      const mpcLogo = mpcStatus.mpcFork === 'MPC-BE' ? 'mpcbe_logo' : 'default';
      const idlePayload = {
        type: ACTIVITY_TYPE.PLAYING,
        state: stateMeta.label,
        largeImageKey: mpcLogo,
        largeImageText: mpcStatus.mpcFork,
        smallImageKey: stateMeta.smallKey,
        smallImageText: stateMeta.label,
        instance: false
      };

      const hash = `idle|${stateCode}|${mpcStatus.mpcFork}`;
      if (this.shouldUpdatePresence(hash, stateCode, 0)) {
        await this.sendActivity(idlePayload, hash, stateCode, 0, `${stateMeta.label}`);
      }
      return { statusText: `MPC ${stateMeta.label}`, hiddenByPrivacy: false };
    }

    // 3. Paused handling
    if (stateCode === 1) {
      if (discordCfg.clearOnPause) {
        if (!this.pauseStartedAt) {
          this.pauseStartedAt = Date.now();
        }
        const elapsedPauseSec = (Date.now() - this.pauseStartedAt) / 1000;
        if (elapsedPauseSec >= discordCfg.pauseGraceSeconds) {
          if (this.hasActivePresence) {
            await this.clearPresence('Playback Paused');
          }
          return { statusText: 'Paused (Status Cleared)', hiddenByPrivacy: false };
        }
      }
    } else {
      this.pauseStartedAt = null;
    }

    // 4. Parse media title (with folder context + optional embedded audio tags) & fetch cover art (cached)
    const ext = path.extname(mpcStatus.filename || '');
    const audioTags =
      detectMediaKind(ext) === 'audio' && cfg.parsing.readAudioTags !== false
        ? readAudioTags(mpcStatus.filepath)
        : null;

    const media = parseMedia(mpcStatus.filename, cfg.parsing, {
      filedir: mpcStatus.filedir,
      filepath: mpcStatus.filepath,
      audioTags
    });
    const artwork = await lookupArtwork(media, cfg.artwork);

    // Enrich title & subtitle cleanly without overwriting with a different remix title
    let detailsText = media.displayTitle || mpcStatus.filename || 'Watching Media';
    let subtitleText = media.displaySubtitle;

    if (artwork?.canonicalTitle && media.mediaType === 'anime' && !media.episodeTitle) {
      detailsText = artwork.canonicalTitle;
    } else if (
      artwork?.canonicalTitle &&
      media.mediaType === 'music' &&
      normalizeTitle(artwork.canonicalTitle) === normalizeTitle(media.title)
    ) {
      // Exact same words (only improves apostrophes/capitalization, e.g. "Outlaw's Lullaby")
      detailsText = cfg.parsing.ignoreFiletype ? artwork.canonicalTitle : `${artwork.canonicalTitle}${ext}`;
    }

    if (artwork?.episodeTitle && media.season && media.episode && !media.episodeTitle) {
      const s = String(media.season).padStart(2, '0');
      const e = String(media.episode).padStart(2, '0');
      subtitleText = `S${s}E${e} • ${artwork.episodeTitle}`;
    } else if (
      media.mediaType === 'music' &&
      !media.artist &&
      artwork?.artistName &&
      !/^various artists$/i.test(artwork.artistName) &&
      media.album
    ) {
      // e.g. "SEGA • Yakuza" when track is inside Yakuza\ and matched SEGA OST
      if (artwork.artistName.toLowerCase() !== media.album.toLowerCase()) {
        subtitleText = `${artwork.artistName} • ${media.album}`;
      }
    }

    // Construct state line
    let stateLine = subtitleText;
    if (stateCode === 1) {
      const timePart = `${mpcStatus.positionStr} / ${mpcStatus.durationStr}`;
      stateLine = subtitleText ? `Paused • ${subtitleText}` : `Paused • ${timePart}`;
    } else if (!stateLine) {
      stateLine =
        mpcStatus.durationMs > 0
          ? `${mpcStatus.mpcFork} • ${mpcStatus.durationStr}`
          : mpcStatus.mpcFork;
    }

    const activityType = this.resolveActivityType(media, discordCfg);
    const mpcLogo = mpcStatus.mpcFork === 'MPC-BE' ? 'mpcbe_logo' : 'default';
    const largeImageKey = artwork?.imageUrl || mpcLogo;
    const largeImageText = artwork?.imageUrl
      ? clampField(`${detailsText} • ${mpcStatus.mpcFork}`, 128)
      : mpcStatus.mpcFork;

    const payload = {
      type: activityType,
      details: clampField(detailsText, 128),
      state: clampField(stateLine, 128),
      largeImageKey,
      largeImageText,
      smallImageKey: stateMeta.smallKey,
      smallImageText: `${mpcStatus.mpcFork} • ${stateMeta.label}`,
      instance: false
    };

    const displayTypeVal = STATUS_DISPLAY_TYPE[(discordCfg.statusDisplay || 'details').toLowerCase()];
    if (displayTypeVal !== undefined) {
      payload.statusDisplayType = displayTypeVal;
    }

    // Live progress bar / timestamps when playing
    if (stateCode === 2 && mpcStatus.durationMs > 0) {
      const now = Date.now();
      const remainingMs = Math.max(0, mpcStatus.durationMs - mpcStatus.positionMs);
      if (discordCfg.showProgressBar) {
        payload.startTimestamp = now - mpcStatus.positionMs;
        payload.endTimestamp = now + remainingMs;
      } else if (discordCfg.showRemainingTime) {
        payload.endTimestamp = now + remainingMs;
      } else {
        payload.startTimestamp = now - mpcStatus.positionMs;
      }
    }

    const verb =
      activityType === ACTIVITY_TYPE.LISTENING
        ? 'Listening'
        : activityType === ACTIVITY_TYPE.WATCHING
          ? 'Watching'
          : 'Playing';

    const statusSummary = `${verb}: ${detailsText}`;

    if (!this.isConnected || !this.client?.user) {
      return { statusText: `${statusSummary} (Waiting for Discord)`, hiddenByPrivacy: false };
    }

    const hash = [
      activityType,
      payload.details || '',
      payload.state || '',
      payload.largeImageKey || '',
      payload.smallImageKey || '',
      stateCode
    ].join('|');

    if (this.shouldUpdatePresence(hash, stateCode, mpcStatus.positionMs)) {
      await this.sendActivity(
        payload,
        hash,
        stateCode,
        mpcStatus.positionMs,
        `${verb} "${detailsText}" (${mpcStatus.positionStr}/${mpcStatus.durationStr})`
      );
    }

    return { statusText: statusSummary, hiddenByPrivacy: false };
  }

  async sendActivity(payload, hash, stateCode, positionMs, logSummary) {
    if (!this.client?.user || !this.isConnected) return;
    try {
      await this.client.user.setActivity(payload);
      this.hasActivePresence = true;
      this.lastSnapshot = {
        hash,
        state: stateCode,
        positionMs,
        sentAt: Date.now()
      };
      if (logSummary !== this.lastLoggedSummary) {
        logger.info(`Presence updated: ${logSummary}`);
        this.lastLoggedSummary = logSummary;
      }
    } catch (err) {
      logger.error('Failed to set Discord activity', err);
    }
  }

  async shutdown() {
    this.isStopped = true;
    this.clearReconnectTimer();
    if (this.hasActivePresence && this.isConnected && this.client?.user) {
      try {
        await Promise.race([
          this.client.user.clearActivity(),
          new Promise((resolve) => setTimeout(resolve, 1200))
        ]);
      } catch {
        // ignore on exit
      }
    }
    if (this.client) {
      try {
        await Promise.race([
          this.client.destroy(),
          new Promise((resolve) => setTimeout(resolve, 1200))
        ]);
      } catch {
        // ignore on exit
      }
      this.client = null;
    }
    this.isConnected = false;
    this.hasActivePresence = false;
  }
}

module.exports = {
  PresenceManager,
  ACTIVITY_TYPE
};
