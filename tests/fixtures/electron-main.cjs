const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { app, BrowserWindow, safeStorage } = require('electron');

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ptunnel-real-main-'));
process.env.PTUNNEL_CONFIG_PATH=path.join(directory,'profile.json');
app.setPath('userData',path.join(directory,'electron'));
app.commandLine.appendSwitch('disable-gpu');
if(process.platform==='linux'&&process.env.CI==='true')app.commandLine.appendSwitch('no-sandbox');
// Exercise the production entry point without showing a test window or changing the user's profile.
BrowserWindow.prototype.show=function(){};
BrowserWindow.prototype.focus=function(){};
require('../../app/main');

(async()=>{
  await app.whenReady();
  const win=BrowserWindow.getAllWindows()[0];
  if(win.webContents.isLoading())await once(win.webContents,'did-finish-load');
  const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise((resolve)=>probe.close(resolve));
  const result=await win.webContents.executeJavaScript(`(async()=>{
    const config=await window.api.getConfig();
    const blocked=await window.api.openExternal('file:///C:/test-only-never-open');
    const profile=await window.api.saveServerProfile({serverUrl:'ws://localhost:9000',token:'test-only-key'});
    const tunnel=await window.api.addTunnel({type:'http',port:${port},name:'Isolated smoke test'});
    const started=await window.api.startTunnel(tunnel.id);
    await window.api.deleteTunnel(tunnel.id);
    return {configPath:config.configPath,blocked,profile,started,title:document.title};
  })()`);
  assert.equal(result.configPath,process.env.PTUNNEL_CONFIG_PATH);
  assert.equal(result.blocked,false);
  const secureStorage = safeStorage.isEncryptionAvailable()
    && (process.platform !== 'linux' || ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(safeStorage.getSelectedStorageBackend()));
  assert.equal(result.profile.ok,secureStorage);
  if (secureStorage) assert.equal(result.started.ok,true, 'A stopped local app should wait for startup');
  else {
    assert.match(result.profile.errors.token,/credential storage|keyring/i);
    assert.match(result.started.error,/server profile first/i);
  }
  const saved=JSON.parse(fs.readFileSync(process.env.PTUNNEL_CONFIG_PATH,'utf8'));
  assert.equal(Object.hasOwn(saved,'token'),false);
  assert.equal(Boolean(saved.credential),secureStorage);
  assert.match(result.title,/PrivateTunnel/);
  console.log('Production Electron entry/preload/IPC/credential-storage checks passed.');
  app.quit();
})().catch((error)=>{console.error(error);app.exit(1);});
