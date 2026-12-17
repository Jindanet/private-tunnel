'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const windows = process.env.GOOS ? process.env.GOOS === 'windows' : process.platform === 'win32';
const output = path.resolve(__dirname, '..', 'dist', windows ? 'ptunnel-peer.exe' : 'ptunnel-peer');
const result = spawnSync('go', ['build', '-mod=readonly', '-trimpath', '-o', output, '.'], {
  cwd: path.resolve(__dirname, '..', 'peer'),
  env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'inherit', windowsHide: true,
});
if (result.error) console.error('Install Go 1.26+ to build the optional peer client.', result.error.message);
if (result.status === 0) console.log('Built', output);
process.exitCode = result.status ?? 1;
