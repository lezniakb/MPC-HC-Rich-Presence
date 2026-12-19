'use strict';

const fs = require('node:fs');
const path = require('node:path');
const logger = require('./logger');

const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT_DIR, 'cache');
const CACHE_FILE = path.join(CACHE_DIR, 'artwork.json');
const FETCH_TIMEOUT_MS = 4000;
const NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours for misses

const memoryCache = new Map();
const inFlight = new Map();
let diskLoaded = false;

function normalizeTitle(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleSimilarity(query, candidate) {
  const a = normalizeTitle(query);
  const b = normalizeTitle(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.startsWith(a + ' ') || a.startsWith(b + ' ')) return 0.9;

  const tokensA = new Set(a.split(' ').filter((w) => w.length > 1));
  const tokensB = new Set(b.split(' ').filter((w) => w.length > 1));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return a === b ? 1 : 0;
  }

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  const precision = overlap / tokensB.size;
  const recall = overlap / tokensA.size;
  if (precision + recall === 0) return 0;
  return (2 * precision * recall) / (precision + recall);
}

function loadDiskCache() {
  if (diskLoaded) return;
  diskLoaded = true;
  try {
    if (!fs.existsSync(CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      const now = Date.now();
      for (const [key, entry] of Object.entries(raw)) {
        if (entry && typeof entry === 'object' && entry.expiresAt > now) {
          memoryCache.set(key, entry);
        }
      }
    }
  } catch (err) {
    logger.warn('Could not read artwork cache, starting fresh', err);
  }
}

function saveDiskCache() {
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    const now = Date.now();
    const obj = {};
    let count = 0;
    for (const [key, entry] of memoryCache.entries()) {
      if (entry.expiresAt > now && count < 500) {
        obj[key] = entry;
        count++;
      }
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch {
    // Cache persistence is best-effort
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

async function lookupTmdb(media, apiKey) {
  if (!apiKey) return null;
  const endpoint = media.mediaType === 'tv' || media.mediaType === 'anime' ? 'tv' : 'movie';
  const params = new URLSearchParams({
    api_key: apiKey,
    query: media.searchQuery
  });
  if (media.year && endpoint === 'movie') {
    params.set('year', String(media.year));
  }

  const data = await fetchJson(`https://api.themoviedb.org/3/search/${endpoint}?${params}`);
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) return null;

  for (const item of results.slice(0, 5)) {
    const title = item.title || item.name || '';
    const orig = item.original_title || item.original_name || '';
    const score = Math.max(titleSimilarity(media.title, title), titleSimilarity(media.title, orig));
    if (score >= 0.6 && item.poster_path) {
      return {
        imageUrl: `https://image.tmdb.org/t/p/w500${item.poster_path}`,
        canonicalTitle: title,
        episodeTitle: '',
        source: 'tmdb'
      };
    }
  }
  return null;
}

async function lookupAniList(media) {
  const query = `
    query ($search: String) {
      Media(search: $search, type: ANIME) {
        title { romaji english }
        coverImage { large extraLarge }
      }
    }
  `;
  const data = await fetchJson('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { search: media.title } })
  });

  const item = data?.data?.Media;
  if (!item?.coverImage) return null;

  const romaji = item.title?.romaji || '';
  const english = item.title?.english || '';
  const score = Math.max(
    titleSimilarity(media.title, romaji),
    titleSimilarity(media.title, english)
  );
  if (score < 0.45) return null;

  const imageUrl = item.coverImage.large || item.coverImage.extraLarge;
  if (!imageUrl) return null;

  return {
    imageUrl,
    canonicalTitle: english || romaji || media.title,
    episodeTitle: '',
    source: 'anilist'
  };
}

async function lookupTvMaze(media) {
  const params = new URLSearchParams({ q: media.title });
  if (media.season && media.episode) {
    params.set('embed', 'episodes');
  }
  const show = await fetchJson(`https://api.tvmaze.com/singlesearch/shows?${params}`);
  if (!show || !show.name) return null;

  const score = titleSimilarity(media.title, show.name);
  if (score < 0.55) return null;

  const imageUrl = show.image?.medium || show.image?.original || '';
  let episodeTitle = '';

  if (media.season && media.episode && Array.isArray(show._embedded?.episodes)) {
    const ep = show._embedded.episodes.find(
      (e) => e.season === media.season && e.number === media.episode
    );
    if (ep?.name) {
      episodeTitle = ep.name;
    }
  }

  if (!imageUrl && !episodeTitle) return null;
  return {
    imageUrl: imageUrl ? imageUrl.replace(/^http:\/\//i, 'https://') : '',
    canonicalTitle: show.name,
    episodeTitle,
    source: 'tvmaze'
  };
}

async function lookupImdb(media, minScore) {
  const cleanQuery = normalizeTitle(media.title);
  if (!cleanQuery) return null;
  const firstChar = cleanQuery[0];
  if (!/[a-z0-9]/.test(firstChar)) return null;

  const encoded = encodeURIComponent(cleanQuery.replace(/\s+/g, '_'));
  const data = await fetchJson(`https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encoded}.json`);
  const results = Array.isArray(data?.d) ? data.d : [];
  if (!results.length) return null;

  const allowedTypes =
    media.mediaType === 'tv' || media.mediaType === 'anime'
      ? new Set(['tvSeries', 'tvMiniSeries', 'tvSpecial', 'movie'])
      : new Set(['movie', 'tvMovie', 'video', 'short', 'tvSeries', 'tvMiniSeries']);

  let best = null;
  let bestScore = 0;

  for (const item of results.slice(0, 8)) {
    if (!item?.i?.imageUrl || !item.l) continue;
    if (item.qid && !allowedTypes.has(item.qid)) continue;

    let score = titleSimilarity(media.title, item.l);
    if (media.year && item.y) {
      const y = Number(item.y);
      if (y === media.year) {
        score += 0.2;
      } else if (Math.abs(y - media.year) > 2) {
        score -= 0.25;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (!best || bestScore < minScore) return null;

  // Request a reasonably sized poster (~500px wide) from Amazon CDN for fast Discord loading
  const posterUrl = String(best.i.imageUrl)
    .replace(/^http:\/\//i, 'https://')
    .replace(/\._V1_\.(jpg|jpeg|png)$/i, '._V1_UX500_.$1');

  return {
    imageUrl: posterUrl,
    canonicalTitle: best.l,
    episodeTitle: '',
    source: 'imdb'
  };
}

async function lookupItunes(media, itunesMediaType, minScore) {
  const params = new URLSearchParams({
    term: media.searchQuery,
    media: itunesMediaType,
    limit: '6'
  });
  const data = await fetchJson(`https://itunes.apple.com/search?${params}`);
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) return null;

  let best = null;
  let bestScore = 0;

  for (const item of results) {
    const candidateName =
      itunesMediaType === 'music'
        ? `${item.artistName || ''} ${item.trackName || ''}`.trim()
        : item.trackName || item.collectionName || '';

    let score =
      itunesMediaType === 'music'
        ? Math.max(
            titleSimilarity(media.searchQuery, candidateName),
            titleSimilarity(media.title, item.trackName || '')
          )
        : titleSimilarity(media.title, candidateName);

    // Boost exact year match for movies
    if (media.year && item.releaseDate) {
      const releaseYear = Number(String(item.releaseDate).slice(0, 4));
      if (releaseYear === media.year) {
        score += 0.15;
      } else if (Math.abs(releaseYear - media.year) > 2) {
        score -= 0.25;
      }
    }

    if (score > bestScore && item.artworkUrl100) {
      bestScore = score;
      best = item;
    }
  }

  if (!best || bestScore < minScore) return null;

  const hiResUrl = best.artworkUrl100
    .replace(/100x100bb/i, '600x600bb')
    .replace(/^http:\/\//i, 'https://');

  return {
    imageUrl: hiResUrl,
    canonicalTitle: best.trackName || best.collectionName || media.title,
    episodeTitle: '',
    source: 'itunes'
  };
}

function buildCacheKey(media) {
  const base = `${media.mediaType}|${normalizeTitle(media.searchQuery)}|${media.year || ''}`;
  if (media.season && media.episode) {
    return `${base}|s${media.season}e${media.episode}`;
  }
  return base;
}

async function resolveArtworkInternal(media, artworkConfig) {
  if (!media.title || media.title.length < 2) return null;

  const tmdbKey = (artworkConfig.tmdbApiKey || '').trim();

  try {
    if (media.mediaType === 'music') {
      return await lookupItunes(media, 'music', 0.55);
    }

    if (media.mediaType === 'anime') {
      const ani = await lookupAniList(media).catch(() => null);
      if (ani?.imageUrl) return ani;
      const tvm = await lookupTvMaze(media).catch(() => null);
      if (tvm?.imageUrl) return tvm;
      return null;
    }

    if (media.mediaType === 'tv') {
      const tvm = await lookupTvMaze(media).catch(() => null);
      if (tvm?.imageUrl) return tvm;

      if (tmdbKey) {
        const tmdb = await lookupTmdb(media, tmdbKey).catch(() => null);
        if (tmdb?.imageUrl) {
          return {
            ...tmdb,
            episodeTitle: tvm?.episodeTitle || ''
          };
        }
      }

      const imdb = await lookupImdb(media, 0.65).catch(() => null);
      if (imdb?.imageUrl) {
        return {
          ...imdb,
          episodeTitle: tvm?.episodeTitle || ''
        };
      }

      const ani = await lookupAniList(media).catch(() => null);
      if (ani?.imageUrl) return ani;

      return tvm;
    }

    if (media.mediaType === 'movie') {
      if (tmdbKey) {
        const tmdb = await lookupTmdb(media, tmdbKey).catch(() => null);
        if (tmdb?.imageUrl) return tmdb;
      }
      const imdb = await lookupImdb(media, 0.65).catch(() => null);
      if (imdb?.imageUrl) return imdb;
      return await lookupItunes(media, 'movie', 0.65).catch(() => null);
    }

    // Generic video without year/episode markers: require very high confidence
    // so random clips/recordings cleanly keep the MPC-HC logo instead of wrong posters
    if (tmdbKey) {
      const tmdb = await lookupTmdb(media, tmdbKey).catch(() => null);
      if (tmdb?.imageUrl && titleSimilarity(media.title, tmdb.canonicalTitle) >= 0.85) {
        return tmdb;
      }
    }
    return await lookupImdb(media, 0.9).catch(() => null);
  } catch (err) {
    logger.debug('Artwork lookup error', err);
    return null;
  }
}

async function lookupArtwork(media, artworkConfig) {
  if (!artworkConfig || !artworkConfig.enabled || !media?.title) {
    return null;
  }

  loadDiskCache();
  const key = buildCacheKey(media);
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  if (inFlight.has(key)) {
    return inFlight.get(key);
  }

  const promise = (async () => {
    const result = await resolveArtworkInternal(media, artworkConfig);
    const ttlMs = result
      ? (artworkConfig.cacheTtlDays || 7) * 24 * 60 * 60 * 1000
      : NEGATIVE_TTL_MS;

    memoryCache.set(key, {
      value: result,
      expiresAt: Date.now() + ttlMs
    });
    saveDiskCache();

    if (result?.imageUrl) {
      logger.info(`Artwork found (${result.source}) for "${media.title}"`);
    }
    return result;
  })();

  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

function clearArtworkCache() {
  memoryCache.clear();
  try {
    if (fs.existsSync(CACHE_FILE)) {
      fs.unlinkSync(CACHE_FILE);
    }
  } catch {
    // ignore
  }
}

module.exports = {
  lookupArtwork,
  clearArtworkCache,
  titleSimilarity
};
