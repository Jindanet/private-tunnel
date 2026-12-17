'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Prompt } = require('../client/cli');
const { createAccessKeyStore } = require('../server/access-keys');
const { parseTcpAllowedPorts } = require('../server/tcp-ports');
const { parseServices } = require('../server/services');

async function addService(env, prompt, print = console.log) {
  if (env.REGION_JOIN) throw new Error('Add services on the primary gateway.');
  const directory = env.DATA_DIR || path.join(__dirname, '..', 'data');
  const file = env.SERVICES_FILE || path.join(directory, 'services.json');
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const rows = previous === null ? [] : JSON.parse(previous);
  parseServices(rows);
  const store = createAccessKeyStore({ dataDir:directory, tcpAllowedPorts:env.TCP_ALLOWED_PORTS });
  const keys = store.list().filter(key => !key.revokedAt && key.type !== 'device');
  if (!keys.length) throw new Error('Create Desktop / CLI keys in Admin Settings first.');
  const name = await prompt.ask('ชื่อบริการ / Service name');
  const protocol = await prompt.ask('ชนิด / peer-tcp, peer-udp, tcp, udp', 'peer-tcp');
  if (!['tcp','udp','peer-tcp','peer-udp'].includes(protocol)) throw new Error('Unknown protocol.');
  if (protocol.startsWith('peer-') && keys.length < 2) throw new Error('Private services need two different Desktop / CLI keys.');
  keys.forEach((key, i) => print(`${i + 1}. ${key.name} (${key.id.slice(0,8)})`));
  function select(number) {
    const key = /^[1-9]\d*$/.test(number) && keys[Number(number) - 1];
    if (!key) throw new Error('Choose a key number from the list.');
    if (protocol === 'tcp' && key.tcpPorts) throw new Error('Set the publisher TCP policy to Dynamic first.');
    return key.id;
  }
  const peer = protocol.startsWith('peer-');
  const choices = await prompt.ask(peer ? 'เลขคีย์ผู้แชร์ / Publisher number' : 'เลขคีย์หลัก,สำรอง / Publisher numbers in priority order');
  const row = { name, protocol, publishers:choices.split(',').map(s => select(s.trim())) };
  if (peer) {
    row.joiner = select(await prompt.ask('เลขคีย์ผู้เชื่อมต่อ / Joiner number'));
  } else {
    row.port = Number(await prompt.ask('พอร์ตที่เปิดไว้แล้ว / Preopened public port'));
    row.visitors = await prompt.ask('IP ที่อนุญาต / Trusted visitor IPs or CIDRs, comma separated');
    if (protocol === 'tcp' && (store.getTcpPortOwner(row.port)
      || !parseTcpAllowedPorts(env.TCP_ALLOWED_PORTS).some(([a,b]) => a <= row.port && row.port <= b))) {
      throw new Error('Choose an unreserved port in TCP_ALLOWED_PORTS.');
    }
    if (protocol === 'udp' && row.port === Number(env.PEER_DISCOVERY_PORT)) throw new Error('UDP discovery already uses this port.');
  }
  rows.push(row);
  parseServices(rows);
  if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null) !== previous) throw new Error('Settings changed. Try again.');
  const temp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(rows, null, 2) + '\n', { flag:'wx', mode:0o600 });
  try { fs.renameSync(temp, file); } finally { fs.rmSync(temp, { force:true }); }
  print('บันทึกแล้ว / Saved ' + file);
  if (!env.SERVICES_FILE) print('เพิ่มใน .env / Add to .env\nSERVICES_FILE=' + JSON.stringify(path.relative(process.cwd(), file).replaceAll('\\','/')));
  print('รีสตาร์ต Gateway เมื่อพร้อม / Restart the gateway during maintenance.');
  print(peer ? `ptunnel share ${name} <local-port>\nptunnel join ${name} <local-port>` : `ptunnel ${protocol} <local-port> --service ${name}`);
}

if (require.main === module) {
  require('dotenv').config({ quiet:true });
  const prompt = new Prompt();
  addService(process.env, prompt).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(() => prompt.close());
}

module.exports = { addService };
