'use strict';

const path = require('node:path');

function normalizePath(p) {
  return String(p || '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/g, '')
    .toLowerCase();
}

function checkPrivacy(mpcStatus, privacyConfig) {
  if (!privacyConfig || !privacyConfig.enabled) {
    return { hidden: false, reason: null };
  }

  const fullPathNorm = normalizePath(mpcStatus.filepath || mpcStatus.filename);
  const dirNorm = normalizePath(mpcStatus.filedir || path.dirname(mpcStatus.filepath || ''));
  const nameLower = String(mpcStatus.filename || '').toLowerCase();

  // 1. Check ignored folders
  for (const rawFolder of privacyConfig.ignoredFolders || []) {
    const folder = normalizePath(rawFolder);
    if (!folder) continue;

    // Match full path prefix (e.g. "d:\private\videos") or path segment (e.g. "private")
    if (
      fullPathNorm.startsWith(folder + '\\') ||
      fullPathNorm === folder ||
      dirNorm === folder ||
      dirNorm.startsWith(folder + '\\') ||
      fullPathNorm.includes('\\' + folder + '\\')
    ) {
      return { hidden: true, reason: `Matched ignored folder "${rawFolder}"` };
    }
  }

  // 2. Check ignored keywords
  for (const rawKeyword of privacyConfig.ignoredKeywords || []) {
    const keyword = String(rawKeyword || '').trim().toLowerCase();
    if (!keyword) continue;

    if (fullPathNorm.includes(keyword) || nameLower.includes(keyword)) {
      return { hidden: true, reason: `Matched ignored keyword "${rawKeyword}"` };
    }
  }

  // 3. Check ignored extensions
  const ext = path.extname(nameLower).replace(/^\./, '');
  if (ext) {
    for (const rawExt of privacyConfig.ignoredExtensions || []) {
      const ignored = String(rawExt || '').trim().toLowerCase().replace(/^\./, '');
      if (ignored && ignored === ext) {
        return { hidden: true, reason: `Matched ignored extension ".${ignored}"` };
      }
    }
  }

  return { hidden: false, reason: null };
}

module.exports = {
  checkPrivacy
};
