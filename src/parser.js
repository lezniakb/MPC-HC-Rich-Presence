'use strict';

const path = require('node:path');

const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.flac', '.wav', '.ogg', '.opus', '.m4a', '.aac',
  '.wma', '.alac', '.ape', '.wv', '.aiff', '.aif', '.mka', '.dsf', '.dff'
]);

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.mov', '.wmv', '.webm', '.m4v',
  '.ts', '.m2ts', '.mpg', '.mpeg', '.flv', '.ogv', '.vob', '.3gp', '.divx'
]);

// Tokens that mark the start of technical release metadata in video filenames
const RELEASE_TAG_PATTERN = new RegExp(
  '(?:^|[\\s._\\-\\(])(' +
    '2160p|1080p|1080i|720p|576p|480p|360p|4K|UHD|' +
    'BluRay|Blu-Ray|BDRip|BRRip|BDREMUX|REMUX|WEB-DL|WEBDL|WEBRip|HDTV|DVDRip|DVD|HDRip|CAMRip|HDCAM|TS|NF|AMZN|DSNP|HMAX|ATVP|HULU|' +
    'x264|x265|H\\.?264|H\\.?265|HEVC|AVC|AV1|VP9|XviD|DivX|10bit|8bit|Hi10P|' +
    'HDR|HDR10|HDR10\\+|DV|DoVi|Dolby\\.?Vision|SDR|' +
    'AAC(?:\\d\\.\\d)?|AC3|EAC3|DDP?(?:\\d\\.\\d)?|DTS(?:-HD)?(?:\\.MA)?|TrueHD|Atmos|FLAC(?:\\d\\.\\d)?|Opus|MP3|5\\.1|7\\.1|2\\.0|' +
    'PROPER|REPACK|RERIP|EXTENDED|UNRATED|UNCUT|REMASTERED|DIRECTORS\\.?CUT|THEATRICAL|IMAX|COMPLETE|MULTI|DUAL[\\s._-]?AUDIO|SUBBED|DUBBED' +
  ')(?=$|[\\s._\\-\\)])',
  'i'
);

function pad2(n) {
  return String(n).padStart(2, '0');
}

function collapseSpaces(str) {
  return str.replace(/\s+/g, ' ').trim();
}

function cleanSeparators(str, parsingConfig) {
  let out = str;
  if (parsingConfig.replaceUnderscore) {
    out = out.replace(/_/g, ' ');
  }
  if (parsingConfig.replaceDots) {
    // Preserve acronyms like S.H.I.E.L.D. or Dr. / Mr. only loosely, convert general dots
    out = out.replace(/\./g, ' ');
  }
  return collapseSpaces(out);
}

function stripReleaseNoise(str) {
  let out = str;
  // Remove bracketed/parenthesized technical tags like (1080p), [HEVC], [A1B2C3D4]
  out = out.replace(/\[[^\]]*\]/g, ' ');
  out = out.replace(/\((?:[^)]*(?:1080p|720p|2160p|480p|x264|x265|hevc|bluray|web-dl|webrip|10bit|aac|flac|dual|multi|sub|dub)[^)]*)\)/gi, ' ');

  // Cut everything from the first release/codec token onward
  const tagMatch = out.match(RELEASE_TAG_PATTERN);
  if (tagMatch && tagMatch.index > 1) {
    out = out.slice(0, tagMatch.index);
  }

  // Strip trailing release group like "-SPARKS", "-YIFY", "-NTb"
  out = out.replace(/\s*-[A-Za-z0-9]{2,15}$/, '');
  // Clean trailing dashes/brackets/parens
  out = out.replace(/[\s\-–—._([{\]]+$/, '').replace(/^[\s\-–—._)\]}]+/, '');
  return collapseSpaces(out);
}

function detectMediaKind(ext) {
  const lower = (ext || '').toLowerCase();
  if (AUDIO_EXTENSIONS.has(lower)) return 'audio';
  if (VIDEO_EXTENSIONS.has(lower)) return 'video';
  return 'video';
}

function parseAudio(baseName, ext, parsingConfig) {
  let working = baseName;

  if (parsingConfig.ignoreBrackets) {
    const stripped = working.replace(/\s*\[[^\]]*\]/g, ' ').trim();
    if (stripped.length >= 2) working = stripped;
  }

  // Strip leading track numbers BEFORE dot/underscore cleanup (e.g. "01 - ", "01. ", "01.", "1-02 ")
  working = working.replace(/^(?:\d{1,2}[-.]\d{1,2}|\d{1,3})\s*(?:[-–—.]\s*|\.(?=\S))/, '');
  working = cleanSeparators(working, parsingConfig);
  // Also strip zero-padded 2-digit track numbers separated only by a space (e.g. "03 Heat")
  working = working.replace(/^0\d\s+(?=\S)/, '');

  let artist = '';
  let title = working;

  const splitMatch = working.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (splitMatch) {
    artist = collapseSpaces(splitMatch[1]);
    title = collapseSpaces(splitMatch[2]);
  }

  const displayTitle = parsingConfig.ignoreFiletype ? title : `${title}${ext}`;
  const displaySubtitle = artist ? `by ${artist}` : '';

  return {
    mediaKind: 'audio',
    mediaType: 'music',
    title,
    artist,
    year: null,
    season: null,
    episode: null,
    episodeTitle: '',
    searchQuery: artist ? `${artist} ${title}` : title,
    displayTitle: displayTitle || baseName,
    displaySubtitle
  };
}

function parseVideoSmart(rawName, baseName, ext, parsingConfig) {
  const hasLeadingFansubGroup = /^\[[^\]]+\]\s*/.test(baseName);

  // Step 1: Check for standard TV Show pattern: S01E02 / 1x02 / Season 1 Episode 2
  let work = baseName;
  if (parsingConfig.ignoreBrackets) {
    const noBrackets = work.replace(/\[[^\]]*\]/g, ' ').trim();
    if (noBrackets.length >= 2) work = noBrackets;
  }
  const spaced = cleanSeparators(work, parsingConfig);

  const tvPatterns = [
    /^(.+?)[\s\-–—]+S(\d{1,2})\s*E(\d{1,3})(?:[\s\-–—]*E(\d{1,3}))?(?:[\s\-–—]+(.*))?$/i,
    /^(.+?)[\s\-–—]+(\d{1,2})x(\d{1,3})(?:[\s\-–—]+(.*))?$/i,
    /^(.+?)[\s\-–—]+Season\s*(\d{1,2})\s*Episode\s*(\d{1,3})(?:[\s\-–—]+(.*))?$/i
  ];

  for (const rx of tvPatterns) {
    const m = spaced.match(rx);
    if (m) {
      const showTitle = stripReleaseNoise(m[1]).replace(/\(\s*(?:19|20)\d{2}\s*\)$/, '').trim();
      const season = parseInt(m[2], 10);
      const episode = parseInt(m[3], 10);
      const rawTail = m.length === 6 ? m[5] : m[4];
      const epTitle = rawTail ? stripReleaseNoise(rawTail) : '';
      const epCode = `S${pad2(season)}E${pad2(episode)}`;

      const displayTitle = showTitle || spaced;
      const displaySubtitle = epTitle ? `${epCode} • ${epTitle}` : `Season ${season}, Episode ${episode}`;

      return {
        mediaKind: 'video',
        mediaType: hasLeadingFansubGroup ? 'anime' : 'tv',
        title: showTitle || spaced,
        artist: '',
        year: null,
        season,
        episode,
        episodeTitle: epTitle,
        searchQuery: showTitle || spaced,
        displayTitle,
        displaySubtitle
      };
    }
  }

  // Step 2: Check for Anime fansub / dash-episode pattern:
  // e.g. "[SubsPlease] Sousou no Frieren - 12 (1080p) [CRC]" or "Frieren - 04v2"
  const animeMatch = spaced.match(/^(.+?)\s+[-–—]\s+(\d{1,4})(?:v\d)?(?:\s+(.*))?$/i);
  if (animeMatch && (hasLeadingFansubGroup || /\b(1080p|720p|2160p|hevc|x265|10bit|web|bd)\b/i.test(rawName))) {
    const rawAnimeTitle = stripReleaseNoise(animeMatch[1]);
    const episode = parseInt(animeMatch[2], 10);
    // Avoid mistaking a 4-digit year (e.g. "Title - 2024") for an episode number
    if (episode > 0 && episode < 1900) {
      const tail = animeMatch[3] ? stripReleaseNoise(animeMatch[3]) : '';
      const displayTitle = rawAnimeTitle || spaced;
      const displaySubtitle = tail ? `Episode ${episode} • ${tail}` : `Episode ${episode}`;

      return {
        mediaKind: 'video',
        mediaType: 'anime',
        title: rawAnimeTitle || spaced,
        artist: '',
        year: null,
        season: null,
        episode,
        episodeTitle: tail,
        searchQuery: rawAnimeTitle || spaced,
        displayTitle,
        displaySubtitle
      };
    }
  }

  // Step 3: Check for Movie with release year: "Inception 2010 2160p..." or "The Matrix (1999)"
  const yearMatch = spaced.match(/^(.+?)[\s(\[]+((?:19|20)\d{2})[\s)\]]*(.*)$/);
  if (yearMatch) {
    const candidateTitle = stripReleaseNoise(yearMatch[1]);
    const year = parseInt(yearMatch[2], 10);
    const currentYear = new Date().getFullYear() + 1;
    if (candidateTitle.length >= 2 && year >= 1900 && year <= currentYear) {
      return {
        mediaKind: 'video',
        mediaType: 'movie',
        title: candidateTitle,
        artist: '',
        year,
        season: null,
        episode: null,
        episodeTitle: '',
        searchQuery: candidateTitle,
        displayTitle: `${candidateTitle} (${year})`,
        displaySubtitle: ''
      };
    }
  }

  // Step 4: Generic video with smart release-noise stripping
  const cleaned = stripReleaseNoise(spaced) || spaced || baseName;
  const displayTitle = parsingConfig.ignoreFiletype ? cleaned : `${cleaned}${ext}`;

  return {
    mediaKind: 'video',
    mediaType: 'video',
    title: cleaned,
    artist: '',
    year: null,
    season: null,
    episode: null,
    episodeTitle: '',
    searchQuery: cleaned,
    displayTitle,
    displaySubtitle: ''
  };
}

function parseMedia(rawFilename, parsingConfig = {}) {
  const cfg = {
    smartCleaning: true,
    ignoreBrackets: true,
    ignoreFiletype: true,
    replaceUnderscore: true,
    replaceDots: true,
    ...parsingConfig
  };

  const filename = String(rawFilename || '').trim();
  if (!filename) {
    return {
      mediaKind: 'video',
      mediaType: 'video',
      title: '',
      artist: '',
      year: null,
      season: null,
      episode: null,
      episodeTitle: '',
      searchQuery: '',
      displayTitle: '',
      displaySubtitle: ''
    };
  }

  const ext = path.extname(filename);
  const baseName = ext ? filename.slice(0, -ext.length) : filename;
  const mediaKind = detectMediaKind(ext);

  if (!cfg.smartCleaning) {
    // Classic v1-style simple cleaning (with bug fixes)
    let cleaned = baseName;
    if (cfg.ignoreBrackets) {
      const stripped = cleaned.replace(/\s*\[[^\]]*\]/g, ' ').trim();
      if (stripped.length > 0) cleaned = stripped;
    }
    cleaned = cleanSeparators(cleaned, cfg);
    const displayTitle = cfg.ignoreFiletype ? cleaned : `${cleaned}${ext}`;
    return {
      mediaKind,
      mediaType: mediaKind === 'audio' ? 'music' : 'video',
      title: cleaned,
      artist: '',
      year: null,
      season: null,
      episode: null,
      episodeTitle: '',
      searchQuery: cleaned,
      displayTitle,
      displaySubtitle: ''
    };
  }

  if (mediaKind === 'audio') {
    return parseAudio(baseName, ext, cfg);
  }
  return parseVideoSmart(filename, baseName, ext, cfg);
}

module.exports = {
  parseMedia,
  detectMediaKind
};
