'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Prompt } = require('../client/cli');
const { domain, regionConfig, checkRegionalDomains } = require('../server/regions');
const { buildNginxConfig } = require('../server/nginx');

async function setup(directory, mode, prompt) {
  const filename = path.join(directory, '.env');
  if (fs.existsSync(filename)) throw new Error('Existing .env left unchanged. See docs/en/server.md or docs/th/server.md for advanced settings.');
  if (mode && !['--primary', '--join'].includes(mode)) throw new Error('Use npm run setup, or append -- --primary or -- --join.');
  const env = {};
  const primaryDomain = env.PRIMARY_DOMAIN = domain((await prompt.ask('โดเมนแอดมิน / Admin domain (admin.example.com)')).toLowerCase());
  if (mode === '--join') {
    env.REGION_JOIN = await prompt.ask('รหัสจากเครื่องหลัก / Region code (hidden)', '', true);
    if (!env.REGION_JOIN) throw new Error('Region code required.');
  } else if (mode === '--primary') {
    env.REGION_HOST = await prompt.ask('โดเมนรวม / Shared connection domain (connect.example.com)');
    env.REGION_SYNC_URL = (await prompt.ask('URL ภายใน / Tailscale Serve URL (https://control.example.ts.net)')).replace(/\/$/, '');
    if (!env.REGION_HOST || !env.REGION_SYNC_URL) throw new Error('Shared domain and private sync URL required.');
  }
  if (mode) {
    env.TCP_ALLOWED_PORTS = '30001-40000';
    env.REGION_TCP_ALLOWED_PORTS = await prompt.ask('พอร์ตสาธารณะที่เปิดแล้วบนเครื่องนี้ / Preopened TCP ports here (30001-40000)', 'off');
  }
  const config = regionConfig(env);
  const tunnelDomain = env.TUNNEL_DOMAIN = config?.name || domain((await prompt.ask('โดเมนสำหรับแชร์ / Publish domain (apps.example.com)')).toLowerCase());
  if (tunnelDomain === primaryDomain) throw new Error('Use separate admin and publish domains.');
  const publishDomains = [{ domain: tunnelDomain, allowSubdomain: true }];
  const settings = { primaryDomain, tunnelDomain, publishDomains, regionHost: config?.host };
  checkRegionalDomains(settings, config);
  const nginx = buildNginxConfig(settings);
  fs.writeFileSync(filename, Object.entries(env).map(([name, value]) => name + '=' + value + '\n').join(''), { flag: 'wx', mode: 0o600 });
  const template = path.join(directory, 'data', 'nginx.example.conf');
  fs.mkdirSync(path.dirname(template), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(template)) fs.writeFileSync(template, nginx, { flag: 'wx', mode: 0o600 });
  console.log('สร้าง .env แล้ว / Created .env');
  console.log('DNS → ' + [primaryDomain, tunnelDomain, '*.' + tunnelDomain, config?.host].filter(Boolean).join(', '));
  console.log('ตั้งค่า HTTPS / Review certificates and Nginx in ' + template);
  console.log('เริ่มเซิร์ฟเวอร์ / Start with npm run server');
  console.log('Admin → https://' + primaryDomain + '/_private-tunnel/admin');
  console.log('Client → wss://' + (config?.host || primaryDomain) + '/_private-tunnel/' + (config ? 'auto' : 'ws'));
}

if (require.main === module) {
  const prompt = new Prompt();
  setup(process.cwd(), process.argv[2], prompt).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(() => prompt.close());
}

module.exports = { setup };
