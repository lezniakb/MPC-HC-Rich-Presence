'use strict';

const REGEX = {
  file: /<p id="file">([^<]*)<\/p>/i,
  filepath: /<p id="filepath">([^<]*)<\/p>/i,
  filedir: /<p id="filedir">([^<]*)<\/p>/i,
  state: /<p id="state">([^<]*)<\/p>/i,
  statestring: /<p id="statestring">([^<]*)<\/p>/i,
  position: /<p id="position">([^<]*)<\/p>/i,
  positionstring: /<p id="positionstring">([^<]*)<\/p>/i,
  duration: /<p id="duration">([^<]*)<\/p>/i,
  durationstring: /<p id="durationstring">([^<]*)<\/p>/i
};

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

function extractField(html, key) {
  const match = html.match(REGEX[key]);
  return match ? decodeHtmlEntities(match[1]).trim() : '';
}

function parseTimeStringToMs(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  let seconds = 0;
  if (parts.length === 3) {
    seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    seconds = parts[0] * 60 + parts[1];
  } else if (parts.length === 1) {
    seconds = parts[0];
  }
  return Math.max(0, Math.round(seconds * 1000));
}

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function parseVariablesHtml(html, serverHeader = 'MPC') {
  const mpcFork = (serverHeader || 'MPC').replace(/\s*WebServer$/i, '').trim() || 'MPC';
  const filepath = extractField(html, 'filepath');
  const file = extractField(html, 'file');
  const filedir = extractField(html, 'filedir');
  const rawState = extractField(html, 'state');
  const state = rawState === '' ? -1 : Number(rawState);
  const stateString = extractField(html, 'statestring');

  const positionRawNum = Number(extractField(html, 'position'));
  const durationRawNum = Number(extractField(html, 'duration'));
  const positionStringRaw = extractField(html, 'positionstring');
  const durationStringRaw = extractField(html, 'durationstring');

  const positionMs =
    Number.isFinite(positionRawNum) && positionRawNum >= 0 && extractField(html, 'position') !== ''
      ? positionRawNum
      : parseTimeStringToMs(positionStringRaw);

  const durationMs =
    Number.isFinite(durationRawNum) && durationRawNum >= 0 && extractField(html, 'duration') !== ''
      ? durationRawNum
      : parseTimeStringToMs(durationStringRaw);

  const filename =
    file ||
    (filepath ? filepath.split(/[\\/]/).pop() : '');

  return {
    mpcFork,
    filepath,
    filedir,
    filename,
    state: Number.isFinite(state) ? state : -1,
    stateString,
    positionMs,
    durationMs,
    positionStr: formatMs(positionMs),
    durationStr: formatMs(durationMs)
  };
}

async function fetchMpcStatus(mpcConfig) {
  const url = `http://${mpcConfig.host}:${mpcConfig.port}/variables.html`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(mpcConfig.requestTimeoutMs),
    headers: { Accept: 'text/html' }
  });

  if (!response.ok) {
    throw new Error(`MPC Web Interface returned HTTP ${response.status}`);
  }

  const html = await response.text();
  const serverHeader = response.headers.get('server') || 'MPC';
  return parseVariablesHtml(html, serverHeader);
}

module.exports = {
  decodeHtmlEntities,
  parseTimeStringToMs,
  formatMs,
  parseVariablesHtml,
  fetchMpcStatus
};
