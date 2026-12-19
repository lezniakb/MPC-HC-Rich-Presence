'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const entryScript = path.join(rootDir, 'src', 'index.js');

const child = spawn(process.execPath, [entryScript], {
  cwd: rootDir,
  detached: true,
  stdio: 'ignore',
  windowsHide: true
});

child.unref();
