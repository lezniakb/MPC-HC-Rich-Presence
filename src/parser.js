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

// Generic / system / organizing folders that should NOT be treated as artist/album/game context
const GENERIC_FOLDER_NAMES = new Set([
  'users', 'user', 'home', 'desktop', 'pulpit', 'downloads', 'pobrane',
  'documents', 'dokumenty', 'music', 'my music', 'muzyka', 'muzyczka',
  'audio', 'songs', 'tracks', 'soundtracks', 'soundtrack', 'ost', 'bgm',
  'media', 'videos', 'movies', 'films', 'files', 'temp', 'tmp', 'stuff',
  'new folder', 'nowy folder', 'misc', 'other', 'unsorted', 'inbox',
  'to sort', 'playlist', 'playlists', 'favorites', 'favourites',
  'albums', 'artists', 'games', 'game ost', 'game music', 'rips',
  'flac', 'mp3', 'wav', 'lossless', '320kbps', 'hi-res', 'hires', 'cd',
  'bonus', 'extras', 'all', 'library', 'collection', 'onedrive', 'dropbox'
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

/**
 * Repairs common English possessives & contractions where an apostrophe was
 * replaced by a space/underscore/dot in filenames (e.g. "Outlaw s lullaby" -> "Outlaw's lullaby",
 * "Don t Stop" -> "Don't Stop", "I m Back" -> "I'm Back").
 * Keeps uppercase grade/rank letters intact (e.g. "Rank S", "Persona 5 S", "Model S").
 */
function fixBrokenContractions(str) {
  if (!str) return '';
  let out = str;

  // Normalize curly/smart apostrophes and backticks to standard apostrophe
  out = out.replace(/[\u2018\u2019\u02BC]/g, "'");

  // Fix spaces around an existing apostrophe: "Outlaw ' s" -> "Outlaw's"
  out = out.replace(/([A-Za-z])\s*'\s*([a-z]{1,2})\b/g, "$1'$2");

  // Lowercase possessive / contraction "'s" after a 2+ letter word (preserves "Rank S", "Model S")
  out = out.replace(/\b([A-Za-z]{2,})\s+s\b/g, "$1's");

  // Common negative contractions ("Don t" -> "Don't", "Can t" -> "Can't", etc.)
  out = out.replace(
    /\b(don|doesn|didn|won|wouldn|couldn|shouldn|can|isn|aren|wasn|weren|hasn|haven|hadn|mustn|needn|ain)\s+t\b/gi,
    (m, stem) => {
      // Only match if the trailing "t" was lowercase (or the whole stem was uppercase)
      if (m.endsWith('T') && stem !== stem.toUpperCase()) return m;
      return `${stem}'${m.slice(-1)}`;
    }
  );

  // "I m" -> "I'm"
  out = out.replace(/\b(I)\s+m\b/g, "$1'm");

  // "You re" / "We re" / "They re" -> "'re"
  out = out.replace(/\b(you|we|they|who|what|there|that)\s+re\b/gi, (m, stem) =>
    m.endsWith('re') ? `${stem}'re` : m
  );

  // "I ve" / "You ve" / "We ve" / "Could ve" -> "'ve"
  out = out.replace(/\b(I|you|we|they|could|would|should|might|must)\s+ve\b/gi, (m, stem) =>
    m.endsWith('ve') ? `${stem}'ve` : m
  );

  // "I ll" / "You ll" / "We ll" / "It ll" -> "'ll"
  out = out.replace(/\b(I|you|he|she|we|they|it|that|who)\s+ll\b/gi, (m, stem) =>
    m.endsWith('ll') ? `${stem}'ll` : m
  );

  // "I d" / "You d" / "We d" -> "'d"
  out = out.replace(/\b(I|you|he|she|we|they)\s+d\b/gi, (m, stem) =>
    m.endsWith('d') ? `${stem}'d` : m
  );

  // "Rock n Roll" -> "Rock 'n' Roll"
  out = out.replace(/\b(rock)\s+n\s+(roll)\b/gi, "$1 'n' $2");

  return out;
}

function cleanSeparators(str, parsingConfig) {
  let out = str;
  if (parsingConfig.replaceUnderscore) {
    out = out.replace(/_/g, ' ');
  }
  if (parsingConfig.replaceDots) {
    out = out.replace(/\./g, ' ');
  }
  return collapseSpaces(out);
}

function isGenericFolderName(name, customIgnoredSet) {
  const lower = String(name || '').trim().toLowerCase();
  if (!lower || lower.length < 2) return true;
  if (/^[a-z]:$/.test(lower)) return true; // Drive letter like "d:"
  if (GENERIC_FOLDER_NAMES.has(lower)) return true;
  if (customIgnoredSet.has(lower)) return true;
  // Disc/CD subfolders like "CD 1", "CD1", "Disc 2", "Disk 01", "Part 1"
  if (/^(?:cd|disc|disk|part|vol|volume)\s*\d{1,2}$/i.test(lower)) return true;
  // Year-only folders like "2024"
  if (/^(?:19|20)\d{2}$/.test(lower)) return true;
  // Common organizing folder phrases (English & Polish)
  if (/(?:do organizacji|do posortowania|to sort|to organize|unsorted|temp\b)/i.test(lower)) {
    return true;
  }
  return false;
}

function cleanFolderName(rawFolder) {
  let out = String(rawFolder || '').trim();
  // Remove bracketed audio format / year / rip tags like [FLAC], [320kbps], (2018), [MP3]
  out = out.replace(/\s*\[[^\]]*\]/g, ' ');
  out = out.replace(/\s*\((?:(?:19|20)\d{2}|flac|mp3|320k?bps?|wav|lossless|ost|soundtrack|rip|web|cd)\)/gi, ' ');
  out = out.replace(/_/g, ' ');
  out = fixBrokenContractions(collapseSpaces(out));
  return out;
}

/**
 * Extracts up to 2 meaningful parent folder names (innermost first) for audio context.
 * Example: "C:\Users\User\Desktop\Muzyczka do organizacji\Yakuza\Outlaw s lullaby.mp3"
 *   -> ["Yakuza"]
 * Example: "D:\Music\Yakuza\CD1\03 Heat.mp3"
 *   -> ["Yakuza"]
 * Example: "D:\Music\Pink Floyd\The Dark Side of the Moon\04 Time.flac"
 *   -> ["The Dark Side of the Moon", "Pink Floyd"]
 */
function extractFolderContext(filedir, filepath, ignoredContextFolders = []) {
  const dir = filedir || (filepath ? path.dirname(filepath) : '');
  if (!dir) return [];

  const customIgnoredSet = new Set(
    (ignoredContextFolders || []).map((f) => String(f || '').trim().toLowerCase()).filter(Boolean)
  );

  const segments = dir
    .replace(/\//g, '\\')
    .split('\\')
    .map((s) => s.trim())
    .filter(Boolean);

  const hints = [];
  // Walk from innermost directory outward (check up to 4 levels to skip CD1 / FLAC subfolders)
  for (let i = segments.length - 1; i >= Math.max(0, segments.length - 4); i--) {
    const raw = segments[i];
    if (isGenericFolderName(raw, customIgnoredSet)) continue;
    const cleaned = cleanFolderName(raw);
    if (!cleaned || isGenericFolderName(cleaned, customIgnoredSet)) continue;
    if (!hints.some((h) => h.toLowerCase() === cleaned.toLowerCase())) {
      hints.push(cleaned);
    }
    if (hints.length >= 2) break;
  }

  return hints;
}

function stripReleaseNoise(str) {
  let out = str;
  out = out.replace(/\[[^\]]*\]/g, ' ');
  out = out.replace(/\((?:[^)]*(?:1080p|720p|2160p|480p|x264|x265|hevc|bluray|web-dl|webrip|10bit|aac|flac|dual|multi|sub|dub)[^)]*)\)/gi, ' ');

  const tagMatch = out.match(RELEASE_TAG_PATTERN);
  if (tagMatch && tagMatch.index > 1) {
    out = out.slice(0, tagMatch.index);
  }

  out = out.replace(/\s*-[A-Za-z0-9]{2,15}$/, '');
  out = out.replace(/[\s\-–—._([{\]]+$/, '').replace(/^[\s\-–—._)\]}]+/, '');
  return collapseSpaces(out);
}

function detectMediaKind(ext) {
  const lower = (ext || '').toLowerCase();
  if (AUDIO_EXTENSIONS.has(lower)) return 'audio';
  if (VIDEO_EXTENSIONS.has(lower)) return 'video';
  return 'video';
}

function parseAudio(baseName, ext, parsingConfig, context = {}) {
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
  working = fixBrokenContractions(working);

  let artist = '';
  let title = working;

  const splitMatch = working.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (splitMatch) {
    artist = collapseSpaces(splitMatch[1]);
    title = collapseSpaces(splitMatch[2]);
  }

  // Folder context (e.g. "Yakuza" or ["Yakuza Kiwami 2", "Yakuza"])
  const folderHints =
    parsingConfig.useFolderContext !== false
      ? extractFolderContext(context.filedir, context.filepath, parsingConfig.ignoredContextFolders)
      : [];

  // Optional embedded ID3 / FLAC Vorbis tags (if clean and enabled)
  const tags = parsingConfig.readAudioTags !== false ? context.audioTags : null;
  let album = '';
  if (tags) {
    if (tags.title) title = fixBrokenContractions(collapseSpaces(tags.title));
    if (tags.artist) artist = fixBrokenContractions(collapseSpaces(tags.artist));
    if (tags.album) album = fixBrokenContractions(collapseSpaces(tags.album));
  }

  const albumOrFolder = album || folderHints[0] || '';
  const allFolderHints = [];
  if (album) allFolderHints.push(album);
  for (const h of folderHints) {
    if (!allFolderHints.some((x) => x.toLowerCase() === h.toLowerCase())) {
      allFolderHints.push(h);
    }
  }

  const displayTitle = parsingConfig.ignoreFiletype ? title : `${title}${ext}`;

  let displaySubtitle = '';
  if (artist && albumOrFolder && artist.toLowerCase() !== albumOrFolder.toLowerCase()) {
    displaySubtitle = `${artist} • ${albumOrFolder}`;
  } else if (artist) {
    displaySubtitle = `by ${artist}`;
  } else if (albumOrFolder) {
    displaySubtitle = albumOrFolder;
  }

  return {
    mediaKind: 'audio',
    mediaType: 'music',
    title,
    artist,
    album: albumOrFolder,
    folderHints: allFolderHints,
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

  let work = baseName;
  if (parsingConfig.ignoreBrackets) {
    const noBrackets = work.replace(/\[[^\]]*\]/g, ' ').trim();
    if (noBrackets.length >= 2) work = noBrackets;
  }
  const spaced = fixBrokenContractions(cleanSeparators(work, parsingConfig));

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
        album: '',
        folderHints: [],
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

  const animeMatch = spaced.match(/^(.+?)\s+[-–—]\s+(\d{1,4})(?:v\d)?(?:\s+(.*))?$/i);
  if (animeMatch && (hasLeadingFansubGroup || /\b(1080p|720p|2160p|hevc|x265|10bit|web|bd)\b/i.test(rawName))) {
    const rawAnimeTitle = stripReleaseNoise(animeMatch[1]);
    const episode = parseInt(animeMatch[2], 10);
    if (episode > 0 && episode < 1900) {
      const tail = animeMatch[3] ? stripReleaseNoise(animeMatch[3]) : '';
      const displayTitle = rawAnimeTitle || spaced;
      const displaySubtitle = tail ? `Episode ${episode} • ${tail}` : `Episode ${episode}`;

      return {
        mediaKind: 'video',
        mediaType: 'anime',
        title: rawAnimeTitle || spaced,
        artist: '',
        album: '',
        folderHints: [],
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
        album: '',
        folderHints: [],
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

  const cleaned = stripReleaseNoise(spaced) || spaced || baseName;
  const displayTitle = parsingConfig.ignoreFiletype ? cleaned : `${cleaned}${ext}`;

  return {
    mediaKind: 'video',
    mediaType: 'video',
    title: cleaned,
    artist: '',
    album: '',
    folderHints: [],
    year: null,
    season: null,
    episode: null,
    episodeTitle: '',
    searchQuery: cleaned,
    displayTitle,
    displaySubtitle: ''
  };
}

function parseMedia(rawFilename, parsingConfig = {}, context = {}) {
  const cfg = {
    smartCleaning: true,
    ignoreBrackets: true,
    ignoreFiletype: true,
    replaceUnderscore: true,
    replaceDots: true,
    useFolderContext: true,
    readAudioTags: true,
    ignoredContextFolders: [],
    ...parsingConfig
  };

  const filename = String(rawFilename || '').trim();
  if (!filename) {
    return {
      mediaKind: 'video',
      mediaType: 'video',
      title: '',
      artist: '',
      album: '',
      folderHints: [],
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
      album: '',
      folderHints: [],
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
    return parseAudio(baseName, ext, cfg, context);
  }
  return parseVideoSmart(filename, baseName, ext, cfg);
}

module.exports = {
  parseMedia,
  detectMediaKind,
  fixBrokenContractions,
  extractFolderContext
};
