'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVariablesHtml, decodeHtmlEntities } = require('../src/mpc');
const { parseMedia, fixBrokenContractions, extractFolderContext } = require('../src/parser');
const { checkPrivacy } = require('../src/privacy');
const { titleSimilarity, lookupArtwork, clearArtworkCache } = require('../src/artwork');
const { PresenceManager, ACTIVITY_TYPE } = require('../src/presence');
const { DEFAULT_CONFIG } = require('../src/config');

test('mpc.js decodes HTML entities and extracts exact milliseconds', () => {
  const sampleHtml = `
    <html><body>
      <p id="file">Tom &amp; Jerry&#39;s &quot;Adventure&quot;.mkv</p>
      <p id="filepath">D:\\Videos\\Tom &amp; Jerry&#39;s &quot;Adventure&quot;.mkv</p>
      <p id="filedir">D:\\Videos</p>
      <p id="state">2</p>
      <p id="statestring">Playing</p>
      <p id="position">125400</p>
      <p id="positionstring">00:02:05</p>
      <p id="duration">3661000</p>
      <p id="durationstring">01:01:01</p>
    </body></html>
  `;

  const parsed = parseVariablesHtml(sampleHtml, 'MPC-HC WebServer');
  assert.equal(parsed.mpcFork, 'MPC-HC');
  assert.equal(parsed.filename, `Tom & Jerry's "Adventure".mkv`);
  assert.equal(parsed.state, 2);
  assert.equal(parsed.positionMs, 125400);
  assert.equal(parsed.durationMs, 3661000);
  assert.equal(parsed.positionStr, '02:05');
  assert.equal(parsed.durationStr, '1:01:01');
  assert.equal(decodeHtmlEntities('A&#x20;&amp;&#32;B'), 'A & B');
});

test('parser.js parses movies, TV shows, anime, and music cleanly', () => {
  const movie = parseMedia('Inception.2010.2160p.UHD.BluRay.x265.10bit-SPARKS.mkv');
  assert.equal(movie.mediaKind, 'video');
  assert.equal(movie.mediaType, 'movie');
  assert.equal(movie.title, 'Inception');
  assert.equal(movie.year, 2010);
  assert.equal(movie.displayTitle, 'Inception (2010)');

  const tv = parseMedia('Breaking.Bad.S01E02.Cats.in.the.Bag.1080p.WEB-DL.x265.mkv');
  assert.equal(tv.mediaKind, 'video');
  assert.equal(tv.mediaType, 'tv');
  assert.equal(tv.title, 'Breaking Bad');
  assert.equal(tv.season, 1);
  assert.equal(tv.episode, 2);
  assert.equal(tv.displayTitle, 'Breaking Bad');
  assert.equal(tv.displaySubtitle, 'S01E02 • Cats in the Bag');

  const anime = parseMedia('[SubsPlease] Sousou no Frieren - 12 (1080p) [ABCDEF12].mkv');
  assert.equal(anime.mediaKind, 'video');
  assert.equal(anime.mediaType, 'anime');
  assert.equal(anime.title, 'Sousou no Frieren');
  assert.equal(anime.episode, 12);
  assert.equal(anime.displaySubtitle, 'Episode 12');

  const song = parseMedia('03 - Queen - Bohemian Rhapsody [FLAC].flac');
  assert.equal(song.mediaKind, 'audio');
  assert.equal(song.mediaType, 'music');
  assert.equal(song.artist, 'Queen');
  assert.equal(song.title, 'Bohemian Rhapsody');
  assert.equal(song.displayTitle, 'Bohemian Rhapsody');
  assert.equal(song.displaySubtitle, 'by Queen');
});

test('privacy.js filters ignored folders, keywords, and extensions', () => {
  const cfg = {
    enabled: true,
    ignoredFolders: ['D:\\Private\\Clips', 'SecretFolder'],
    ignoredKeywords: ['tax-return', 'confidential'],
    ignoredExtensions: ['.wav']
  };

  assert.equal(
    checkPrivacy({ filepath: 'D:\\Private\\Clips\\movie.mkv', filedir: 'D:\\Private\\Clips', filename: 'movie.mkv' }, cfg).hidden,
    true
  );
  assert.equal(
    checkPrivacy({ filepath: 'E:\\Media\\SecretFolder\\ep1.mp4', filedir: 'E:\\Media\\SecretFolder', filename: 'ep1.mp4' }, cfg).hidden,
    true
  );
  assert.equal(
    checkPrivacy({ filepath: 'D:\\Videos\\2026_Tax-Return_Guide.mp4', filedir: 'D:\\Videos', filename: '2026_Tax-Return_Guide.mp4' }, cfg).hidden,
    true
  );
  assert.equal(
    checkPrivacy({ filepath: 'D:\\Audio\\voice.wav', filedir: 'D:\\Audio', filename: 'voice.wav' }, cfg).hidden,
    true
  );
  assert.equal(
    checkPrivacy({ filepath: 'D:\\Movies\\Inception.2010.mkv', filedir: 'D:\\Movies', filename: 'Inception.2010.mkv' }, cfg).hidden,
    false
  );
});

test('presence.js sets Watching/Listening progress bars and clears on pause/idle/privacy', async () => {
  const calls = [];
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.artwork.enabled = false;
  cfg.privacy.ignoredKeywords = ['secret'];

  const manager = new PresenceManager(() => cfg);
  manager.isConnected = true;
  manager.client = {
    user: {
      setActivity: async (payload) => {
        calls.push({ type: 'set', payload });
      },
      clearActivity: async () => {
        calls.push({ type: 'clear' });
      }
    }
  };

  // 1. Playing video -> Watching + progress bar (start + end timestamps)
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-HC',
    filepath: 'D:\\Movies\\Inception.2010.1080p.BluRay.mkv',
    filedir: 'D:\\Movies',
    filename: 'Inception.2010.1080p.BluRay.mkv',
    state: 2,
    positionMs: 60000,
    durationMs: 600000,
    positionStr: '01:00',
    durationStr: '10:00'
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'set');
  assert.equal(calls[0].payload.type, ACTIVITY_TYPE.WATCHING);
  assert.equal(calls[0].payload.details, 'Inception (2010)');
  assert.ok(typeof calls[0].payload.startTimestamp === 'number');
  assert.ok(typeof calls[0].payload.endTimestamp === 'number');
  assert.ok(calls[0].payload.endTimestamp > calls[0].payload.startTimestamp);

  // 2. Normal playback 2s later -> no redundant update
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-HC',
    filepath: 'D:\\Movies\\Inception.2010.1080p.BluRay.mkv',
    filedir: 'D:\\Movies',
    filename: 'Inception.2010.1080p.BluRay.mkv',
    state: 2,
    positionMs: 62000,
    durationMs: 600000,
    positionStr: '01:02',
    durationStr: '10:00'
  });
  assert.equal(calls.length, 1);

  // 3. Seek forward by 60s -> triggers immediate progress bar resync
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-HC',
    filepath: 'D:\\Movies\\Inception.2010.1080p.BluRay.mkv',
    filedir: 'D:\\Movies',
    filename: 'Inception.2010.1080p.BluRay.mkv',
    state: 2,
    positionMs: 122000,
    durationMs: 600000,
    positionStr: '02:02',
    durationStr: '10:00'
  });
  assert.equal(calls.length, 2);

  // 4. Paused -> clears Rich Presence immediately
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-HC',
    filepath: 'D:\\Movies\\Inception.2010.1080p.BluRay.mkv',
    filedir: 'D:\\Movies',
    filename: 'Inception.2010.1080p.BluRay.mkv',
    state: 1,
    positionMs: 122000,
    durationMs: 600000,
    positionStr: '02:02',
    durationStr: '10:00'
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].type, 'clear');

  // 5. Playing audio -> Listening
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-BE',
    filepath: 'D:\\Music\\Queen - Bohemian Rhapsody.flac',
    filedir: 'D:\\Music',
    filename: 'Queen - Bohemian Rhapsody.flac',
    state: 2,
    positionMs: 10000,
    durationMs: 354000,
    positionStr: '00:10',
    durationStr: '05:54'
  });
  assert.equal(calls.length, 4);
  assert.equal(calls[3].payload.type, ACTIVITY_TYPE.LISTENING);
  assert.equal(calls[3].payload.details, 'Bohemian Rhapsody');
  assert.equal(calls[3].payload.state, 'by Queen');
  assert.equal(calls[3].payload.largeImageKey, 'mpcbe_logo');

  // 6. Privacy match -> clears Rich Presence
  await manager.handleMpcUpdate({
    mpcFork: 'MPC-BE',
    filepath: 'D:\\Videos\\my_secret_recording.mp4',
    filedir: 'D:\\Videos',
    filename: 'my_secret_recording.mp4',
    state: 2,
    positionMs: 5000,
    durationMs: 60000,
    positionStr: '00:05',
    durationStr: '01:00'
  });
  assert.equal(calls.length, 5);
  assert.equal(calls[4].type, 'clear');
});

test('artwork.js similarity scoring prevents false positives and resolves live artwork', async () => {
  assert.equal(titleSimilarity('Inception', 'Inception'), 1);
  assert.ok(titleSimilarity('gameplay_clip_2026_test', 'Inception') < 0.3);

  clearArtworkCache();
  const tvMedia = parseMedia('Breaking.Bad.S01E02.1080p.WEB-DL.mkv');
  const tvArt = await lookupArtwork(tvMedia, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(tvArt && tvArt.imageUrl.startsWith('https://'), 'Should resolve TVMaze poster for Breaking Bad');
  assert.ok(tvArt.episodeTitle.toLowerCase().includes('cat'), 'Should enrich TV episode title from TVMaze');

  const movieMedia = parseMedia('Inception.2010.1080p.BluRay.mkv');
  const movieArt = await lookupArtwork(movieMedia, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(movieArt && movieArt.imageUrl.startsWith('https://'), 'Should resolve poster for Inception (2010)');

  const animeMedia = parseMedia('[SubsPlease] Sousou no Frieren - 12 (1080p).mkv');
  const animeArt = await lookupArtwork(animeMedia, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(animeArt && animeArt.imageUrl.startsWith('https://'), 'Should resolve AniList cover art for Frieren');

  const musicMedia = parseMedia('03 - Queen - Bohemian Rhapsody.flac');
  const musicArt = await lookupArtwork(musicMedia, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(musicArt && musicArt.imageUrl.startsWith('https://'), 'Should resolve iTunes album art for Queen - Bohemian Rhapsody');

  // Folder-aware Yakuza music matching
  const yakuzaTrack = parseMedia(
    'Outlaw s lullaby.mp3',
    {},
    { filedir: 'C:\\Users\\User\\Desktop\\Muzyczka do organizacji\\Yakuza' }
  );
  assert.equal(yakuzaTrack.title, "Outlaw's lullaby");
  assert.deepEqual(yakuzaTrack.folderHints, ['Yakuza']);
  const yakuzaArt = await lookupArtwork(yakuzaTrack, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(yakuzaArt && yakuzaArt.imageUrl.startsWith('https://'), 'Should resolve Yakuza OST cover art for Outlaw s lullaby');
  assert.match(`${yakuzaArt.albumName} ${yakuzaArt.artistName}`, /yakuza|sega/i, 'Matched artwork should be Yakuza/SEGA OST, not unrelated country track');

  // Generic 1-word track inside Yakuza folder falls back to Yakuza OST album cover
  const yakuzaHeat = parseMedia('03 Heat.mp3', {}, { filedir: 'D:\\Music\\Yakuza\\CD1' });
  assert.equal(yakuzaHeat.title, 'Heat');
  assert.deepEqual(yakuzaHeat.folderHints, ['Yakuza']);
  const heatArt = await lookupArtwork(yakuzaHeat, { enabled: true, cacheTtlDays: 7, tmdbApiKey: '' });
  assert.ok(heatArt && heatArt.imageUrl.startsWith('https://'), 'Should resolve Yakuza album cover fallback for 03 Heat');
  assert.match(`${heatArt.albumName} ${heatArt.artistName}`, /yakuza/i, 'Fallback cover should match Yakuza folder');
});

test('parser.js repairs broken apostrophes/contractions and extracts meaningful folder context', () => {
  assert.equal(fixBrokenContractions('Outlaw s lullaby'), "Outlaw's lullaby");
  assert.equal(fixBrokenContractions('Don t Stop Me Now'), "Don't Stop Me Now");
  assert.equal(fixBrokenContractions('It s Going Down Now'), "It's Going Down Now");
  assert.equal(fixBrokenContractions('I m Still Standing'), "I'm Still Standing");
  assert.equal(fixBrokenContractions('Rank S'), 'Rank S');
  assert.equal(fixBrokenContractions('Persona 5 S'), 'Persona 5 S');

  assert.deepEqual(
    extractFolderContext('C:\\Users\\User\\Desktop\\Muzyczka do organizacji\\Yakuza'),
    ['Yakuza']
  );
  assert.deepEqual(
    extractFolderContext('D:\\Music\\Yakuza\\CD1'),
    ['Yakuza']
  );
  assert.deepEqual(
    extractFolderContext('D:\\Music\\Pink Floyd\\The Dark Side of the Moon [FLAC]'),
    ['The Dark Side of the Moon', 'Pink Floyd']
  );
});
