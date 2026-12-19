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

function getCoreTokens(str) {
  const stopWords = new Set(['the', 'of', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'and', 'ost', 'original', 'soundtrack']);
  const tokens = normalizeTitle(str).split(' ').filter((w) => w.length > 1);
  const meaningful = tokens.filter((w) => !stopWords.has(w));
  return meaningful.length > 0 ? meaningful : tokens;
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

/**
 * Computes flexible music title similarity (handles minor phrasing/plural variations
 * like "Outlaw's Lullaby" vs "Lullaby of Outlaws").
 */
function musicTitleSimilarity(query, candidate) {
  const base = titleSimilarity(query, candidate);
  if (base >= 0.9) return base;

  const qTokens = getCoreTokens(query);
  const cTokens = getCoreTokens(candidate);
  if (qTokens.length === 0 || cTokens.length === 0) return base;

  const stem = (w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w);
  const qSet = new Set(qTokens.map(stem));
  const cSet = new Set(cTokens.map(stem));

  let overlap = 0;
  for (const t of qSet) {
    if (cSet.has(t)) overlap++;
  }
  if (overlap === 0) return base;
  const f1 = (2 * (overlap / cSet.size) * (overlap / qSet.size)) / (overlap / cSet.size + overlap / qSet.size);
  return Math.max(base, f1 * 0.92);
}

function matchesFolderHint(folderHints, text) {
  if (!folderHints?.length || !text) return false;
  const normText = normalizeTitle(text);
  if (!normText) return false;

  for (const hint of folderHints) {
    const normHint = normalizeTitle(hint);
    if (!normHint) continue;
    if (normText.includes(normHint)) return true;
    const hintTokens = getCoreTokens(hint);
    if (hintTokens.length > 0 && hintTokens.every((t) => normText.includes(t))) {
      return true;
    }
  }
  return false;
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

async function searchItunesTracks(term, limit = 8) {
  const params = new URLSearchParams({ term, media: 'music', limit: String(limit) });
  const data = await fetchJson(`https://itunes.apple.com/search?${params}`);
  const results = Array.isArray(data.results) ? data.results : [];
  return results
    .filter((item) => item.artworkUrl100 && item.trackName)
    .map((item) => ({
      trackName: item.trackName,
      artistName: item.artistName || '',
      albumName: item.collectionName || '',
      imageUrl: item.artworkUrl100
        .replace(/100x100bb/i, '600x600bb')
        .replace(/^http:\/\//i, 'https://'),
      source: 'itunes'
    }));
}

async function searchDeezerTracks(term, limit = 8) {
  const params = new URLSearchParams({ q: term, limit: String(limit) });
  const data = await fetchJson(`https://api.deezer.com/search?${params}`);
  const results = Array.isArray(data.data) ? data.data : [];
  return results
    .filter((item) => item.title && (item.album?.cover_big || item.album?.cover_medium))
    .map((item) => ({
      trackName: item.title,
      artistName: item.artist?.name || '',
      albumName: item.album?.title || '',
      imageUrl: (item.album.cover_big || item.album.cover_medium).replace(/^http:\/\//i, 'https://'),
      source: 'deezer'
    }));
}

async function searchMusicAlbumFallback(folderHints) {
  for (const hint of folderHints) {
    const queries = [`${hint} Original Soundtrack`, hint];
    for (const q of queries) {
      const [itunesAlbums, deezerAlbums] = await Promise.all([
        fetchJson(
          `https://itunes.apple.com/search?${new URLSearchParams({
            term: q,
            media: 'music',
            entity: 'album',
            limit: '6'
          })}`
        )
          .then((d) =>
            (d.results || [])
              .filter((a) => a.artworkUrl100 && a.collectionName)
              .map((a) => ({
                albumName: a.collectionName,
                artistName: a.artistName || '',
                imageUrl: a.artworkUrl100
                  .replace(/100x100bb/i, '600x600bb')
                  .replace(/^http:\/\//i, 'https://'),
                source: 'itunes-album'
              }))
          )
          .catch(() => []),
        fetchJson(
          `https://api.deezer.com/search/album?${new URLSearchParams({
            q,
            limit: '6'
          })}`
        )
          .then((d) =>
            (d.data || [])
              .filter((a) => a.title && (a.cover_big || a.cover_medium))
              .map((a) => ({
                albumName: a.title,
                artistName: a.artist?.name || '',
                imageUrl: (a.cover_big || a.cover_medium).replace(/^http:\/\//i, 'https://'),
                source: 'deezer-album'
              }))
          )
          .catch(() => [])
      ]);

      const candidates = [...itunesAlbums, ...deezerAlbums];
      let best = null;
      let bestScore = 0;

      for (const item of candidates) {
        const albumMatch = matchesFolderHint([hint], item.albumName);
        const artistMatch = matchesFolderHint([hint], item.artistName);
        if (!albumMatch && !artistMatch) continue;

        let score = 0.6;
        if (albumMatch) score += 0.25;
        if (artistMatch) score += 0.15;
        if (/soundtrack|\bost\b/i.test(item.albumName)) score += 0.2;
        if (/\bsingle\b/i.test(item.albumName)) score -= 0.15;
        // Prefer exact-ish album title match over noisy mashups
        score += titleSimilarity(hint, item.albumName) * 0.2;

        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }

      if (best) {
        return {
          imageUrl: best.imageUrl,
          canonicalTitle: '', // Do not overwrite track title with album title
          artistName: best.artistName,
          albumName: best.albumName,
          episodeTitle: '',
          source: best.source
        };
      }
    }
  }
  return null;
}

function scoreMusicCandidate(candidate, media, folderHints) {
  const titleScore = musicTitleSimilarity(media.title, candidate.trackName);
  const titleWordCount = normalizeTitle(media.title).split(' ').filter(Boolean).length;

  // Guard against matching completely different song titles just because the folder name matched
  const minTitleScore = titleWordCount <= 1 ? 0.85 : 0.6;
  if (titleScore < minTitleScore) {
    return -1;
  }

  let score = titleScore;

  // Artist match bonus (when filename or tag specified an artist)
  if (media.artist) {
    const artistSim = titleSimilarity(media.artist, candidate.artistName);
    if (artistSim >= 0.5) {
      score += 0.35 * artistSim;
    } else {
      score -= 0.2;
    }
  }

  // Folder / Album context match bonus (e.g. folder "Yakuza" matching album "Yakuza Like a Dragon (Original Soundtrack)")
  const folderMatchesAlbum = matchesFolderHint(folderHints, candidate.albumName);
  const folderMatchesArtist = matchesFolderHint(folderHints, candidate.artistName);
  const folderMatched = folderMatchesAlbum || folderMatchesArtist;

  if (folderMatchesAlbum) score += 0.45;
  else if (folderMatchesArtist) score += 0.3;

  // Prefer official OST / Soundtrack releases when playing from a themed folder
  if (folderHints.length > 0 && /soundtrack|\bost\b|\bsega\b/i.test(`${candidate.albumName} ${candidate.artistName}`)) {
    score += 0.18;
  }

  // Avoid matching random amateur "DJ <FolderName>" singles for short generic 1-word titles
  if (titleWordCount <= 1 && !folderMatchesAlbum && /\bdj\b/i.test(candidate.artistName)) {
    score -= 0.35;
  }

  return { score, titleScore, folderMatched };
}

async function lookupMusicArtwork(media) {
  const folderHints = Array.isArray(media.folderHints) ? media.folderHints : [];
  const primaryHint = folderHints[0] || '';
  const titleWordCount = normalizeTitle(media.title).split(' ').filter(Boolean).length;

  // Tier 1: Contextual track search (folder + track title) across iTunes + Deezer
  if (primaryHint) {
    const contextualTerm = media.artist
      ? `${primaryHint} ${media.artist} ${media.title}`
      : `${primaryHint} ${media.title}`;

    const [itunesCtx, deezerCtx] = await Promise.all([
      searchItunesTracks(contextualTerm, 6).catch(() => []),
      searchDeezerTracks(contextualTerm, 6).catch(() => [])
    ]);

    let bestCtx = null;
    for (const c of [...itunesCtx, ...deezerCtx]) {
      const evalRes = scoreMusicCandidate(c, media, folderHints);
      if (evalRes === -1) continue;
      if (evalRes.folderMatched && (!bestCtx || evalRes.score > bestCtx.score)) {
        bestCtx = { candidate: c, ...evalRes };
      }
    }

    if (bestCtx) {
      return {
        imageUrl: bestCtx.candidate.imageUrl,
        canonicalTitle: bestCtx.candidate.trackName,
        artistName: bestCtx.candidate.artistName,
        albumName: bestCtx.candidate.albumName,
        episodeTitle: '',
        source: bestCtx.candidate.source
      };
    }
  }

  // Tier 2: Direct track search (artist + title, or title alone)
  const directTerm = media.searchQuery;
  const [itunesDirect, deezerDirect] = await Promise.all([
    searchItunesTracks(directTerm, 8).catch(() => []),
    searchDeezerTracks(directTerm, 8).catch(() => [])
  ]);

  let bestDirect = null;
  for (const c of [...itunesDirect, ...deezerDirect]) {
    const evalRes = scoreMusicCandidate(c, media, folderHints);
    if (evalRes === -1) continue;

    // If playing a generic 1-word track (e.g. "Heat") inside a specific folder ("Yakuza")
    // without an artist tag, require the folder to match — otherwise fall through to Tier 3 album cover!
    if (folderHints.length > 0 && !media.artist && titleWordCount <= 1 && !evalRes.folderMatched) {
      continue;
    }

    if (!bestDirect || evalRes.score > bestDirect.score) {
      bestDirect = { candidate: c, ...evalRes };
    }
  }

  // If we have folder context and Tier 2 found a strong match (either folder matched OR OST/exact multi-word track)
  if (bestDirect) {
    const isOstOrExact =
      bestDirect.folderMatched ||
      /soundtrack|\bost\b/i.test(`${bestDirect.candidate.albumName} ${bestDirect.candidate.artistName}`) ||
      folderHints.length === 0 ||
      Boolean(media.artist);

    if (isOstOrExact && bestDirect.score >= 0.65) {
      return {
        imageUrl: bestDirect.candidate.imageUrl,
        canonicalTitle: bestDirect.candidate.trackName,
        artistName: bestDirect.candidate.artistName,
        albumName: bestDirect.candidate.albumName,
        episodeTitle: '',
        source: bestDirect.candidate.source
      };
    }
  }

  // Tier 3: Folder / Album cover fallback (great for game OST rips / unreleased tracks inside e.g. "Yakuza\")
  if (folderHints.length > 0) {
    const albumFallback = await searchMusicAlbumFallback(folderHints);
    if (albumFallback) return albumFallback;
  }

  // Final fallback to Tier 2 best match if no album fallback existed
  if (bestDirect && bestDirect.score >= 0.7) {
    return {
      imageUrl: bestDirect.candidate.imageUrl,
      canonicalTitle: bestDirect.candidate.trackName,
      artistName: bestDirect.candidate.artistName,
      albumName: bestDirect.candidate.albumName,
      episodeTitle: '',
      source: bestDirect.candidate.source
    };
  }

  return null;
}

function buildCacheKey(media) {
  const folderKey = (media.folderHints || []).map(normalizeTitle).filter(Boolean).join(',');
  const base = `v2|${media.mediaType}|${normalizeTitle(media.searchQuery)}|${folderKey}|${media.year || ''}`;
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
      return await lookupMusicArtwork(media);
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
      return await lookupImdb(media, 0.65).catch(() => null);
    }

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
  titleSimilarity,
  musicTitleSimilarity,
  normalizeTitle
};
