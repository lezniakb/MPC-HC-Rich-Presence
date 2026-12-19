'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_HEADER_BYTES = 256 * 1024; // 256 KB is plenty for text metadata frames
const tagCache = new Map();

function isUsableTag(value) {
  if (!value) return false;
  const trimmed = String(value).replace(/\0/g, '').trim();
  if (trimmed.length < 2) return false;
  if (/^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed)) return false;
  if (/^(unknown|track\s*\d+|audiotrack\s*\d+|untitled)$/i.test(trimmed)) return false;
  return true;
}

function cleanTag(value) {
  const trimmed = String(value || '').replace(/\0/g, '').trim();
  return isUsableTag(trimmed) ? trimmed : '';
}

function decodeId3Text(buf) {
  if (!buf || buf.length < 2) return '';
  const encoding = buf[0];
  const data = buf.subarray(1);

  if (encoding === 0) {
    // ISO-8859-1 (Latin-1)
    return data.toString('latin1').replace(/\0.*$/, '').trim();
  }
  if (encoding === 3) {
    // UTF-8
    return data.toString('utf8').replace(/\0.*$/, '').trim();
  }
  if (encoding === 1 || encoding === 2) {
    // UTF-16 with BOM (1) or UTF-16BE without BOM (2)
    let start = 0;
    let isBE = encoding === 2;
    if (data.length >= 2) {
      if (data[0] === 0xff && data[1] === 0xfe) {
        isBE = false;
        start = 2;
      } else if (data[0] === 0xfe && data[1] === 0xff) {
        isBE = true;
        start = 2;
      }
    }
    const slice = data.subarray(start);
    if (!isBE) {
      return slice.toString('utf16le').replace(/\0.*$/, '').trim();
    }
    // Swap bytes for UTF-16BE -> UTF-16LE
    const swapped = Buffer.allocUnsafe(slice.length - (slice.length % 2));
    for (let i = 0; i < swapped.length; i += 2) {
      swapped[i] = slice[i + 1];
      swapped[i + 1] = slice[i];
    }
    return swapped.toString('utf16le').replace(/\0.*$/, '').trim();
  }
  return '';
}

function readSynchsafeInt(buf, offset) {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

function parseId3v2(buf) {
  if (buf.length < 10 || buf.toString('ascii', 0, 3) !== 'ID3') return null;

  const majorVersion = buf[3];
  if (majorVersion !== 3 && majorVersion !== 4) return null;

  const flags = buf[5];
  const tagSize = readSynchsafeInt(buf, 6);
  const endOffset = Math.min(buf.length, 10 + tagSize);

  let offset = 10;
  // Skip extended header if present
  if ((flags & 0x40) !== 0 && offset + 4 <= endOffset) {
    const extSize = majorVersion === 4 ? readSynchsafeInt(buf, offset) : buf.readUInt32BE(offset);
    offset += majorVersion === 4 ? extSize : extSize + 4;
  }

  const tags = { title: '', artist: '', album: '' };

  while (offset + 10 <= endOffset) {
    const frameId = buf.toString('ascii', offset, offset + 4);
    if (frameId === '\0\0\0\0' || !/^[A-Z0-9]{4}$/.test(frameId)) break;

    const frameSize =
      majorVersion === 4 ? readSynchsafeInt(buf, offset + 4) : buf.readUInt32BE(offset + 4);
    if (frameSize <= 0 || offset + 10 + frameSize > endOffset) break;

    const payload = buf.subarray(offset + 10, offset + 10 + frameSize);
    if (frameId === 'TIT2' && !tags.title) {
      tags.title = cleanTag(decodeId3Text(payload));
    } else if ((frameId === 'TPE1' || frameId === 'TPE2') && !tags.artist) {
      tags.artist = cleanTag(decodeId3Text(payload));
    } else if (frameId === 'TALB' && !tags.album) {
      tags.album = cleanTag(decodeId3Text(payload));
    }

    if (tags.title && tags.artist && tags.album) break;
    offset += 10 + frameSize;
  }

  return tags.title || tags.artist || tags.album ? tags : null;
}

function parseFlacVorbis(buf) {
  if (buf.length < 8 || buf.toString('ascii', 0, 4) !== 'fLaC') return null;

  let offset = 4;
  while (offset + 4 <= buf.length) {
    const header = buf[offset];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen = (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3];
    offset += 4;

    if (offset + blockLen > buf.length) break;

    // Block type 4 = VORBIS_COMMENT
    if (blockType === 4) {
      const block = buf.subarray(offset, offset + blockLen);
      let pos = 0;
      if (pos + 4 > block.length) return null;
      const vendorLen = block.readUInt32LE(pos);
      pos += 4 + vendorLen;
      if (pos + 4 > block.length) return null;
      const count = block.readUInt32LE(pos);
      pos += 4;

      const tags = { title: '', artist: '', album: '' };
      for (let i = 0; i < count && pos + 4 <= block.length; i++) {
        const len = block.readUInt32LE(pos);
        pos += 4;
        if (pos + len > block.length) break;
        const entry = block.toString('utf8', pos, pos + len);
        pos += len;

        const eq = entry.indexOf('=');
        if (eq === -1) continue;
        const key = entry.slice(0, eq).toUpperCase();
        const val = cleanTag(entry.slice(eq + 1));
        if (!val) continue;

        if (key === 'TITLE' && !tags.title) tags.title = val;
        else if ((key === 'ARTIST' || key === 'ALBUMARTIST') && !tags.artist) tags.artist = val;
        else if (key === 'ALBUM' && !tags.album) tags.album = val;
      }

      return tags.title || tags.artist || tags.album ? tags : null;
    }

    offset += blockLen;
    if (isLast) break;
  }

  return null;
}

function readAudioTags(filepath) {
  if (!filepath) return null;
  const ext = path.extname(filepath).toLowerCase();
  if (ext !== '.mp3' && ext !== '.flac') return null;

  try {
    const stat = fs.statSync(filepath);
    const cacheKey = `${filepath}|${stat.mtimeMs}|${stat.size}`;
    if (tagCache.has(cacheKey)) {
      return tagCache.get(cacheKey);
    }

    const readLen = Math.min(stat.size, MAX_HEADER_BYTES);
    if (readLen < 16) return null;

    const buf = Buffer.allocUnsafe(readLen);
    const fd = fs.openSync(filepath, 'r');
    try {
      fs.readSync(fd, buf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }

    const parsed = ext === '.mp3' ? parseId3v2(buf) : parseFlacVorbis(buf);

    if (tagCache.size > 200) {
      tagCache.clear();
    }
    tagCache.set(cacheKey, parsed);
    return parsed;
  } catch {
    return null;
  }
}

module.exports = {
  readAudioTags,
  parseId3v2,
  parseFlacVorbis
};
