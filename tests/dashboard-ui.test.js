'use strict';

// Exercises the real dashboard over loopback with a temporary SQLite database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function browserRun() {
  const assert = require('node:assert/strict');
  const { app, BrowserWindow, nativeTheme } = require('electron');
  // The product stays dark even when the operating system requests a light theme.
  nativeTheme.themeSource = 'light';
  if (process.env.PT_ADMIN_USER_DATA) app.setPath('userData', process.env.PT_ADMIN_USER_DATA);
  if (process.platform === 'linux' && process.env.CI === 'true') app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('no-proxy-server');
  await app.whenReady();
  const win = new BrowserWindow({show:false,width:1280,height:960,useContentSize:true,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,offscreen:true,backgroundThrottling:false,partition:'dashboard-ui-' + process.pid}});
  const failures = [];
  const errors = [];
  const evaluate = (fn) => win.webContents.executeJavaScript('(' + fn.toString() + ')()');
  const key = async (name, code) => {
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    const params={key:name,code:name===' '?'Space':name,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code};
    const text=name==='Enter'?'\r':name.length===1?name:'';
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',text,unmodifiedText:text,...params});
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',...params});
  };
  const pause = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (predicate) => {
    for (let attempt=0; attempt<100; attempt+=1) {
      if (await evaluate(predicate)) return;
      await pause(30);
    }
    assert.fail('The dashboard did not reach the expected state');
  };
  const approve = async (name) => {
    await until(() => Swal.isVisible());
    assert.equal(await evaluate(() => Swal.getConfirmButton().disabled),true);
    await win.webContents.executeJavaScript(`(()=>{
      const input=Swal.getInput();
      input.value=${JSON.stringify(name)};
      input.dispatchEvent(new Event('input'));
      if(Swal.getConfirmButton().disabled)throw new Error('Exact name must enable confirmation');
      Swal.getConfirmButton().click();
    })()`);
    await until(() => !Swal.isVisible());
  };
  const capture = async (name) => {
    if (!process.env.PT_ADMIN_CAPTURE_DIR) return;
    await pause();
    fs.mkdirSync(process.env.PT_ADMIN_CAPTURE_DIR,{recursive:true});
    fs.writeFileSync(path.join(process.env.PT_ADMIN_CAPTURE_DIR,name), (await win.webContents.capturePage()).toPNG());
  };
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3 && !String(message).includes('favicon')) errors.push(message);
  });
  try {
    const url = process.env.PT_DASHBOARD_PREVIEW_URL;
    await win.loadURL(url + '/_private-tunnel/admin/login');
    win.webContents.setZoomFactor(1);
    const login = await evaluate(() => ({
      title:document.title, label:document.querySelector('label[for="passwordInput"]')?.textContent,
      masked:document.getElementById('passwordInput').type === 'password',
      errors:document.getElementById('loginError').textContent,
      body:document.body.scrollWidth, viewport:innerWidth,
    }));
    assert.ok(login.title && login.label && login.masked, JSON.stringify(login));
    assert.ok(login.body <= login.viewport + 1);
    const theme = await evaluate(() => {
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      const context=canvas.getContext('2d',{willReadFrequently:true});
      const luminance=(color)=>{context.fillStyle=color;context.fillRect(0,0,1,1);const rgb=[...context.getImageData(0,0,1,1).data].slice(0,3).map((value)=>{const channel=value/255;return channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
      const contrast=(a,b)=>{const aa=luminance(a),bb=luminance(b);return (Math.max(aa,bb)+.05)/(Math.min(aa,bb)+.05);};
      const body=getComputedStyle(document.body),button=getComputedStyle(document.getElementById('loginButton')),input=getComputedStyle(document.getElementById('passwordInput')),hint=getComputedStyle(document.getElementById('loginHint'));
      return {scheme:body.colorScheme,bodyLuminance:luminance(body.backgroundColor),bodyContrast:contrast(body.color,body.backgroundColor),hintContrast:contrast(hint.color,body.backgroundColor),actionContrast:contrast(button.color,button.backgroundColor),inputBorderContrast:contrast(input.borderTopColor,input.backgroundColor)};
    });
    assert.equal(theme.scheme,'dark');
    assert.ok(theme.bodyLuminance<.05,'Login stays dark with the system in light mode');
    assert.ok(theme.bodyContrast>=4.5 && theme.hintContrast>=4.5 && theme.actionContrast>=4.5,JSON.stringify(theme));
    assert.ok(theme.inputBorderContrast>=3,JSON.stringify(theme));
    await capture('admin-login-preview.png');
    const rejectedLogin = new Promise((resolve) => win.webContents.once('did-finish-load',resolve));
    await evaluate(() => {document.getElementById('passwordInput').value='wrong-dashboard-password';document.getElementById('loginButton').click();});
    await rejectedLogin;
    assert.equal(await evaluate(() => document.getElementById('loginError').textContent),'Invalid password');
    await capture('admin-login-error-preview.png');
    const loaded = new Promise((resolve) => win.webContents.once('did-finish-load',resolve));
    await evaluate(() => {
      document.getElementById('passwordInput').value = 'dashboard-ui-test-password';
      document.getElementById('loginButton').click();
    });
    await loaded;
    await pause(180);
    assert.equal(new URL(win.webContents.getURL()).pathname,'/_private-tunnel/admin');
    const state = await evaluate(() => ({
      steps:document.querySelectorAll('.setup-progress li').length,
      panels:document.querySelectorAll('.panel.active').length,
      tabs:[...document.querySelectorAll('.tab')].map((tab)=>tab.tagName),
      tokenType:document.getElementById('tunnel-token').type,
      advancedClosed:!document.getElementById('control-root').closest('details').open,
      initialized:document.getElementById('serverLabel').textContent === '127.0.0.1',
    }));
    assert.deepEqual(state,{steps:3,panels:1,tabs:['BUTTON','BUTTON','BUTTON','BUTTON','BUTTON'],tokenType:'password',advancedClosed:true,initialized:true});
    const addresses = await evaluate(() => [...document.querySelector('#tTunnels').rows].map((row) => ({
      publicAddress:row.cells[0].textContent,
      link:row.cells[0].querySelector('a')?.getAttribute('href') || null,
      localPort:row.cells[4].textContent,
    })));
    assert.deepEqual(addresses,[
      {publicAddress:'team-site.apps.example.test',link:'https://team-site.apps.example.test/',localPort:'3000'},
      {publicAddress:'apps.example.test:30001',link:null,localPort:'22'},
      {publicAddress:'apps.example.test:30002',link:null,localPort:'8022'},
    ]);
    assert.deepEqual(await evaluate(() => {
      const search = document.getElementById('tunnelSearch');
      search.value = 'apps.example.test:30002';
      search.dispatchEvent(new Event('input',{bubbles:true}));
      const addresses = [...document.querySelector('#tTunnels').rows].map((row) => row.cells[0].textContent);
      search.value = '';
      search.dispatchEvent(new Event('input',{bubbles:true}));
      return addresses;
    }),['apps.example.test:30002']);
    await evaluate(() => document.querySelector('[data-lang="th"]').click());
    assert.equal(await evaluate(() => /\{(?:to|end)\}/.test(document.getElementById('tunnelRange').textContent)),false,'Pager values interpolate in Thai');
    const requestMetric = await evaluate(() => ({
      label:document.querySelector('[data-i18n="statTotalRequests"]').textContent,
      count:document.getElementById('sRequests').textContent,
      hint:document.getElementById('sRequests').closest('.stat').title,
    }));
    assert.equal(requestMetric.label,'คำขอที่บันทึก');
    assert.equal(requestMetric.count,'24','The logged-request metric uses real persisted fixture logs');
    assert.match(requestMetric.hint,/7/);
    await capture('admin-preview.png');

    await evaluate(() => document.querySelector('[data-tab="settings"]').click());
    await until(() => !document.getElementById('clientKeysRefresh').disabled);
    await evaluate(() => {
      document.getElementById('regionName').value='sg.example.test';
      document.getElementById('regionForm').requestSubmit();
    });
    await until(() => document.querySelector('#regionList button'));
    assert.ok(await evaluate(() => {
      const code=document.getElementById('regionCode');
      return code.type==='password' && code.value.startsWith('connect.example.test|https://test.example.ts.net|sg.example.test|ptk_');
    }));
    await evaluate(() => document.querySelector('#regionList button').click());
    await approve('sg.example.test');
    await until(() => !document.querySelector('#regionList button') && !document.getElementById('regionCode').value);
    assert.equal(await evaluate(() => document.getElementById('clientTcpIssueMode').value),'dynamic');
    await evaluate(() => {
      document.querySelector('[data-lang="en"]').click();
      document.getElementById('clientKeyName').value='<img src=x onerror="window.keyNameExecuted=true">';
      const mode=document.getElementById('clientTcpIssueMode');
      mode.value='custom';mode.dispatchEvent(new Event('change'));
      const list=document.getElementById('clientTcpIssueList');
      list.value='30001, 30003 30005';list.dispatchEvent(new Event('input'));
    });
    assert.match(await evaluate(() => document.getElementById('clientTcpIssueSelected').textContent),/3 ports/);
    assert.match(await evaluate(() => document.getElementById('clientTcpIssueModeHint').textContent),/30000–30009/);
    await evaluate(() => {
      document.getElementById('clientTcpIssueList').value='30001 30001';
      document.getElementById('clientKeyForm').requestSubmit();
    });
    await until(() => document.activeElement.id==='clientTcpIssueList'&&document.activeElement.getAttribute('aria-invalid')==='true');
    assert.match(await evaluate(() => document.getElementById('clientTcpIssueError').textContent),/30001 appears twice/);
    await evaluate(() => {
      const mode=document.getElementById('clientTcpIssueMode');mode.value='reserved';mode.dispatchEvent(new Event('change'));
      document.getElementById('clientTcpIssueCount').value='30002';
      document.getElementById('clientKeyForm').requestSubmit();
    });
    await until(() => document.getElementById('clientTcpIssueCount').getAttribute('aria-invalid')==='true');
    assert.match(await evaluate(() => document.getElementById('clientTcpIssueError').textContent),/requested 30,002 ports.*reserve up to 10/);
    await evaluate(() => {
      document.getElementById('clientTcpIssueCount').value='6';
      document.getElementById('clientTcpIssueCount').dispatchEvent(new Event('input'));
      document.getElementById('clientKeyForm').requestSubmit();
    });
    await until(() => !document.getElementById('clientKeySecretPanel').hidden && !document.getElementById('clientKeyIssue').disabled);
    const issuedKey = await evaluate(() => ({
      id:document.querySelector('[data-client-key-id]').dataset.clientKeyId,
      token:document.getElementById('clientKeySecret').value,
      masked:document.getElementById('clientKeySecret').type==='password',
      name:document.querySelector('#clientKeysList strong').textContent,
      injected:document.querySelectorAll('#clientKeysList img').length,
      executed:Boolean(window.keyNameExecuted),
    }));
    assert.ok(issuedKey.masked && issuedKey.token.startsWith('ptk_'));
    assert.equal(issuedKey.name,'<img src=x onerror="window.keyNameExecuted=true">');
    assert.equal(issuedKey.injected,0);
    assert.equal(issuedKey.executed,false);
    assert.equal(await evaluate(() => document.querySelector('[data-tcp-policy]').textContent),'TCP: 6 reserved (30000–30005)');
    await capture('admin-client-key-preview.png');
    await evaluate(() => {
      document.getElementById('clientKeyShow').click();
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value)=>{window.copiedClientKey=value;}}});
      document.getElementById('clientKeyCopy').click();
    });
    await until(() => document.getElementById('clientKeyStatus').textContent==='Key copied.');
    assert.equal(await evaluate(() => document.getElementById('clientKeySecret').type),'text');
    assert.equal(await evaluate(() => window.copiedClientKey),issuedKey.token);
    await evaluate(() => {window.copiedClientKey='';document.getElementById('clientKeyDismiss').click();});
    await approve(issuedKey.name);
    assert.equal(await evaluate(() => document.getElementById('clientKeySecret').value),'');
    assert.equal(await evaluate(() => document.getElementById('clientKeySecretPanel').hidden),true);
    await evaluate(() => {
      document.querySelector('button[id^="clientTcpEdit-"]').click();
      document.getElementById('clientTcpEditCount').value='30002';
      document.getElementById('clientTcpEditForm').requestSubmit();
    });
    await until(() => document.activeElement.id==='clientTcpEditCount' && document.activeElement.getAttribute('aria-invalid')==='true');
    assert.equal(await evaluate(() => document.getElementById('clientKeyForm').hidden),true);
    assert.match(await evaluate(() => document.getElementById('clientTcpEditModeHint').textContent),/4 ports/);
    assert.match(await evaluate(() => document.getElementById('clientTcpEditCurrent').textContent),/30000–30005/);
    assert.match(await evaluate(() => document.getElementById('clientTcpEditCountField').textContent),/use port 30002.*already reserves it/);
    await evaluate(() => document.querySelector('[data-lang="th"]').click());
    assert.match(await evaluate(() => document.getElementById('clientTcpEditError').textContent),/30,002.*สูงสุด 10/);
    await evaluate(() => document.getElementById('clientTcpEditForm').scrollIntoView({block:'center'}));
    await capture('admin-tcp-ports-preview.png');
    win.setContentSize(380,820);
    await until(() => innerWidth<=380);
    const mobileEditor=await evaluate(()=>{
      const rect=document.getElementById('clientTcpEditError').getBoundingClientRect();
      return {visible:rect.width>0,fits:rect.left>=0&&rect.right<=innerWidth,createHidden:document.getElementById('clientKeyForm').hidden};
    });
    assert.deepEqual(mobileEditor,{visible:true,fits:true,createHidden:true});
    win.setContentSize(1280,960);
    await evaluate(() => {
      document.querySelector('[data-lang="en"]').click();
      const count=document.getElementById('clientTcpEditCount');count.value='4';count.dispatchEvent(new Event('input'));
    });
    assert.equal(await evaluate(() => document.getElementById('clientTcpEditError').textContent),'');
    await evaluate(() => document.getElementById('clientTcpEditForm').requestSubmit());
    await approve(issuedKey.name);
    await until(() => document.getElementById('clientTcpEditForm').hidden);
    assert.equal(await evaluate(() => document.querySelector('[data-tcp-policy]').textContent),'TCP: 4 reserved (30000–30003)');
    await evaluate(() => {
      document.querySelector('button[id^="clientTcpEdit-"]').click();
      const mode=document.getElementById('clientTcpEditMode');mode.value='dynamic';mode.dispatchEvent(new Event('change'));
      document.getElementById('clientTcpEditForm').requestSubmit();
    });
    await approve(issuedKey.name);
    await until(() => document.getElementById('clientTcpEditForm').hidden);
    assert.equal(await evaluate(() => document.querySelector('[data-tcp-policy]').textContent),'TCP: Dynamic');
    await evaluate(() => {
      document.querySelector('button[id^="clientTcpEdit-"]').click();
      const mode=document.getElementById('clientTcpEditMode');mode.value='reserved';mode.dispatchEvent(new Event('change'));
      document.getElementById('clientTcpEditCount').value='2';
      document.getElementById('clientTcpEditForm').requestSubmit();
    });
    await approve(issuedKey.name);
    await until(() => document.getElementById('clientTcpEditForm').hidden);
    await evaluate(() => {
      const fetch=window.fetch.bind(window);
      window.sentMutations=[];
      window.fetch=(url,options)=>{if(options?.method==='POST')window.sentMutations.push(String(url));return fetch(url,options);};
      document.querySelector('#clientKeysList [data-key-action="rotate"]').click();
    });
    await until(() => Swal.isVisible());
    assert.match(await evaluate(() => Swal.getHtmlContainer().textContent),/disconnect/);
    assert.equal(await evaluate(() => document.querySelector('.swal2-input-label').textContent.includes(document.querySelector('#clientKeysList strong').textContent)),true);
    assert.equal(await evaluate(() => !!document.querySelector('.swal2-popup img[src=x]')||!!window.keyNameExecuted),false);
    await evaluate(() => {const input=Swal.getInput();input.value='wrong key';input.dispatchEvent(new Event('input'));input.focus();});
    assert.equal(await evaluate(() => Swal.getConfirmButton().disabled),true);
    await key('Enter',13);
    assert.equal(await evaluate(() => Swal.isVisible()),true);
    await key('Escape',27);
    await until(() => !Swal.isVisible());
    assert.equal(await evaluate(() => window.sentMutations.length),0);
    await evaluate(() => document.querySelector('#clientKeysList [data-key-action="rotate"]').click());
    await approve(issuedKey.name);
    await until(() => !document.getElementById('clientKeySecretPanel').hidden && !document.getElementById('clientKeyIssue').disabled);
    assert.equal(await evaluate(() => window.sentMutations.filter((url)=>url.endsWith('/rotate')).length),1);
    assert.notEqual(await evaluate(() => document.getElementById('clientKeySecret').value),issuedKey.token);
    assert.equal(await evaluate(() => document.querySelector('[data-client-key-id]').dataset.clientKeyId),issuedKey.id);
    await evaluate(() => document.querySelector('[data-tab="logs"]').click());
    await approve(issuedKey.name);
    assert.equal(await evaluate(() => document.getElementById('clientKeySecret').value),'');
    await evaluate(() => document.querySelector('[data-tab="settings"]').click());
    await until(() => !document.getElementById('clientKeysRefresh').disabled);
    await evaluate(() => document.querySelector('#clientKeysList [data-key-action="revoke"]').click());
    await approve(issuedKey.name);
    await until(() => !document.getElementById('clientKeyIssue').disabled && Boolean(document.querySelector('[data-key-action="release-tcp-ports"]')));
    assert.match(await evaluate(() => document.querySelector('#clientKeysList small').textContent),/^Revoked/);
    assert.equal(await evaluate(() => document.querySelector('[data-tcp-policy]').textContent),'TCP: 2 reserved (30000–30001)');
    assert.equal(await evaluate(() => document.getElementById('clientKeySecret').value),'');
    await evaluate(() => document.querySelector('[data-key-action="release-tcp-ports"]').click());
    await until(() => Swal.isVisible());
    assert.match(await evaluate(() => Swal.getHtmlContainer().textContent),/30000–30001/);
    await evaluate(() => Swal.clickCancel());
    assert.equal(await evaluate(() => window.sentMutations.filter((url)=>url.endsWith('/release-tcp-ports')).length),0);
    await evaluate(() => document.querySelector('[data-key-action="release-tcp-ports"]').click());
    await approve(issuedKey.name);
    await until(() => document.getElementById('clientKeyStatus').textContent==='Reserved TCP ports released.');
    assert.equal(await evaluate(() => document.querySelectorAll('#clientKeysList [data-key-action],[data-tcp-policy]').length),0);

    await evaluate(() => {
      const originalFetch=window.fetch;
      window.fetch=(url,options)=>String(url).endsWith('/client-keys')&&options?.method==='POST'
        ? originalFetch(url,options).then((response)=>new Promise((resolve)=>{window.releaseClientKeyResponse=()=>{window.fetch=originalFetch;resolve(response);};}))
        : originalFetch(url,options);
      document.getElementById('clientKeyName').value='Delayed response owner';
      document.getElementById('clientKeyForm').requestSubmit();
    });
    await until(() => typeof window.releaseClientKeyResponse==='function');
    await evaluate(() => document.querySelector('[data-tab="logs"]').click());
    await approve('Delayed response owner');
    await evaluate(() => {window.releaseClientKeyResponse();delete window.releaseClientKeyResponse;});
    await until(() => !document.getElementById('clientKeyIssue').disabled);
    assert.equal(await evaluate(() => document.getElementById('clientKeySecret').value),'');
    assert.equal(await evaluate(() => document.getElementById('clientKeySecretPanel').hidden),true);
    assert.match(await evaluate(() => document.getElementById('clientKeyStatus').textContent),/cleared/);
    await evaluate(() => {document.querySelector('[data-tab="settings"]').click();document.querySelector('[data-lang="th"]').click();});
    await until(() => !document.getElementById('clientKeysRefresh').disabled);
    assert.equal(await evaluate(() => document.getElementById('clientKeysHeading').textContent),'รหัสเชื่อมต่อแยกผู้ใช้');
    assert.equal(await evaluate(() => document.querySelector('#clientKeysList [data-key-action="rotate"]').textContent),'เปลี่ยนรหัส');
    assert.equal(await evaluate(() => document.getElementById('tunnel-token').closest('details').open),false);

    await evaluate(() => {
      const type=document.getElementById('clientKeyType');type.value='device';type.dispatchEvent(new Event('change'));
      document.getElementById('clientKeyVisitorAuth').checked=false;
      document.getElementById('clientKeyName').value='ESP with its own login';
      document.getElementById('clientKeyForm').requestSubmit();
    });
    await approve('ESP with its own login');
    await until(() => !document.getElementById('clientKeyIssue').disabled && !!document.querySelector('[data-visitor-auth-id]'));
    assert.equal(await evaluate(() => document.querySelector('[data-visitor-auth-id]').checked),false);
    assert.equal(await evaluate(() => document.querySelector('[data-visitor-auth-id]').labels[0].textContent.trim()),'ให้ผู้ชมกรอกรหัสผ่านก่อนเข้าเว็บ');
    await evaluate(() => document.querySelector('[data-visitor-auth-id]').closest('.field').scrollIntoView({block:'center'}));
    await capture('admin-device-access-th.png');
    await evaluate(() => document.querySelector('[data-visitor-auth-id]').click());
    await approve('ESP with its own login');
    await until(() => !document.getElementById('clientKeyIssue').disabled && document.querySelector('[data-visitor-auth-id]').checked);
    await evaluate(() => document.getElementById('clientKeysRefresh').click());
    await until(() => !document.getElementById('clientKeysRefresh').disabled);
    assert.equal(await evaluate(() => document.querySelector('[data-visitor-auth-id]').checked),true);
    await evaluate(() => document.querySelector('[data-visitor-auth-id]').click());
    await until(() => Swal.isVisible());
    await evaluate(() => Swal.clickCancel());
    assert.equal(await evaluate(() => document.querySelector('[data-visitor-auth-id]').checked),true);
    await evaluate(() => document.querySelector('[data-lang="en"]').click());
    assert.equal(await evaluate(() => document.querySelector('[data-visitor-auth-id]').labels[0].textContent.trim()),'Require visitor password');
    assert.equal(await evaluate(() => !document.getElementById('clientKeySecretPanel').hidden),true);
    await evaluate(() => document.getElementById('clientKeyDismiss').click());
    await approve('ESP with its own login');
    await evaluate(() => document.querySelector('[data-visitor-auth-id]').closest('.field').scrollIntoView({block:'center'}));
    await capture('admin-device-access-en.png');
    await evaluate(() => {
      document.getElementById('admin-password').value='test-only-password-change';
      document.getElementById('passwordForm').requestSubmit();
    });
    await until(() => Swal.isVisible());
    await evaluate(() => Swal.clickCancel());
    assert.equal(await evaluate(() => window.sentMutations.filter((url)=>url.endsWith('/password')).length),0);

    const unsaved = await evaluate(() => {
      document.querySelector('[data-onboard="settings"]').click();
      const primary = document.getElementById('primary-domain');
      primary.value = 'draft.example.test';
      primary.dispatchEvent(new Event('input',{bubbles:true}));
      document.getElementById('addPublishDomain').click();
      const rows = document.querySelectorAll('.publish-row');
      const last = rows[rows.length-1];
      last.querySelector('.publish-domain').value = 'draft-apps.example.test';
      last.querySelector('.publish-root').checked = true;
      last.querySelector('.publish-root').dispatchEvent(new Event('change',{bubbles:true}));
      const token = document.getElementById('tunnel-token');
      token.value = 'unsaved-test-key';
      token.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('[data-lang="en"]').click();
      return {
        primary:primary.value, token:token.value,
        count:document.querySelectorAll('.publish-row').length,
        last:document.querySelectorAll('.publish-domain')[rows.length-1].value,
        root:document.querySelectorAll('.publish-root')[rows.length-1].checked,
        remove:[...document.querySelectorAll('.remove-publish')].map((item)=>item.textContent),
        checkLabels:[...document.querySelectorAll('.publish-subdomain-label')].map((item)=>item.textContent),
      };
    });
    assert.equal(unsaved.primary,'draft.example.test');
    assert.equal(unsaved.token,'unsaved-test-key');
    assert.equal(unsaved.count,2);
    assert.equal(unsaved.last,'draft-apps.example.test');
    assert.equal(unsaved.root,true);
    await evaluate(() => document.getElementById('settingsForm').requestSubmit());
    await until(() => Swal.isVisible());
    assert.match(await evaluate(() => Swal.getHtmlContainer().textContent),/draft\.example\.test/);
    assert.doesNotMatch(await evaluate(() => Swal.getPopup().textContent),/unsaved-test-key/);
    await evaluate(() => Swal.clickCancel());
    assert.equal(await evaluate(() => window.sentMutations.filter((url)=>url.endsWith('/settings')).length),0);
    if (unsaved.remove.some((value)=>value !== 'Remove')) failures.push('Draft publish-domain rows keep their old language after switching to English: ' + JSON.stringify(unsaved.remove));
    await capture('admin-settings-preview.png');

    await evaluate(() => document.querySelector('[data-tab="logs"]').focus());
    await key('Enter',13);
    await pause();
    assert.equal(await evaluate(() => document.querySelector('.panel.active').id),'pLogs');
    await capture('admin-activity-preview.png');
    await evaluate(() => {document.getElementById('logSearch').value='no-matching-request';document.getElementById('logSearch').dispatchEvent(new Event('input',{bubbles:true}));});
    assert.match(await evaluate(() => document.querySelector('#tLogs .empty').textContent),/No matching results/);
    await capture('admin-empty-preview.png');
    await evaluate(() => document.querySelector('[data-tab="settings"]').focus());
    await key(' ',32);
    await pause();
    assert.equal(await evaluate(() => document.querySelector('.panel.active').id),'pSettings');
    win.setContentSize(380,800);
    await pause();
    const reflow = await evaluate(() => ({
      viewport:innerWidth,body:document.body.scrollWidth,
      controls:[...document.querySelectorAll('#settingsForm input,#settingsForm button')].filter((item)=>item.getClientRects().length).map((item)=>({id:item.id||item.className,right:item.getBoundingClientRect().right,width:item.getBoundingClientRect().width})),
      badNodes:[...document.querySelectorAll('body *')].filter((item)=>item.getClientRects().length && item.getBoundingClientRect().right>innerWidth+1 && !item.closest('pre,.table-wrap,.tabs')).slice(0,10).map((item)=>({tag:item.tagName,cls:item.className,width:item.getBoundingClientRect().width,right:item.getBoundingClientRect().right})),
    }));
    if (reflow.body > reflow.viewport + 1) failures.push('380px settings overflow: ' + JSON.stringify(reflow));
    await evaluate(() => document.getElementById('primary-domain').scrollIntoView({block:'start'}));
    await capture('admin-mobile-preview.png');
    assert.deepEqual(errors,[],'No page script/CSP errors');
    console.log(JSON.stringify({theme,login:true,realOriginLogin:true,gettingStartedSteps:3,maskedToken:true,draftPreserved:true,nativeKeyboardButtons:true,reflow,failures,scriptErrors:errors}));
    if (failures.length) throw new Error(failures.join('\n'));
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error.stack);
    win.destroy();
    app.exit(1);
  }
}

if (process.argv.includes('--dashboard-ui-browser')) {
  browserRun().catch((error) => {console.error(error.stack);process.exit(1);});
} else {
  const {test} = require('node:test');
  const assert = require('node:assert/strict');
  const {spawn} = require('node:child_process');
  test('real administrator UI login, drafts, keyboard and responsive layout', {timeout:45000}, async (context) => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(),'ptunnel-admin-ui-'));
    Object.assign(process.env,{DATA_DIR:testDir,SQLITE_PATH:path.join(testDir,'preview.db'),DB_PROVIDER:'sqlite',DB_SYNC_TARGETS:'',DB_BOOTSTRAP_SYNC:'false',
      PRIMARY_DOMAIN:'127.0.0.1',TUNNEL_DOMAIN:'apps.example.test',TUNNEL_TOKEN:'admin-ui-test-key-at-least-32-characters',DASHBOARD_PASSWORD:'dashboard-ui-test-password'});
    const db = require('../server/db');
    const {createDashboard} = require('../server/dashboard');
    await db.initDatabase();
    const config = await db.getServerSettings();
    // Populate the retained request counter through the real temporary database.
    for (let index=0; index<24; index+=1) {
      await db.logRequest({subdomain:'team-site',clientId:'dashboard-preview-device',
        visitorIp:'192.0.2.34',method:'GET',path:index%3===0?'/':'/assets/app.js',
        host:'team-site.apps.example.test',userAgent:'PrivateTunnel UI verification',
        statusCode:200,latencyMs:12+index,createdAt:new Date().toISOString()});
    }
    const tunnel = {tunnelType:'http',label:'team-site',publicHost:'team-site.apps.example.test',localPort:3000,clientIp:'127.0.0.1',
      hostname:'Team computer',os:'Windows',connectedAt:new Date().toISOString(),
      stats:{connections:24,bytesIn:18420,bytesOut:223400},pendingRequests:new Map(),requestLog:[]};
    const tcpTunnel = {...tunnel, tunnelType:'tcp', label:'ssh', publicHost:'apps.example.test', publishDomain:'apps.example.test',
      publicUrl:'apps.example.test:30001', tcpPort:30001, localPort:22};
    const tunnels = [tunnel, tcpTunnel, {...tcpTunnel, label:'ssh-alt', publicUrl:'', tcpPort:30002, localPort:8022}];
    const { createPublisher, regionConfig } = require('../server/regions');
    config.regionHost = 'connect.example.test';
    const regions = createPublisher(regionConfig({REGION_HOST:config.regionHost,REGION_SYNC_URL:'https://test.example.ts.net'}),config,
      {dataDir:testDir,tcpAllowedPorts:'30000-30009'});
    const server = createDashboard({getLiveTunnels:()=>tunnels},config,{regions,accessKeyStore:regions.keys,ports:{wsPort:8080,dashboardPort:8081,proxyPort:8082}});
    await new Promise((resolve)=>server.listen(0,'127.0.0.1',resolve));
    let observedLoginOrigin='';
    server.on('request',(req)=>{if(req.method==='POST'&&req.url.endsWith('/login'))observedLoginOrigin=req.headers.origin;});
    context.after(async()=>{
      await new Promise((resolve)=>server.close(resolve));
      await db.closeDatabase();
      if(path.dirname(testDir)===os.tmpdir()&&path.basename(testDir).startsWith('ptunnel-admin-ui-'))fs.rmSync(testDir,{recursive:true,force:true});
    });
    const previewUrl='http://127.0.0.1:'+server.address().port;
    const browserProfile=path.join(testDir,'browser');fs.mkdirSync(browserProfile,{recursive:true});
    const environment={...process.env,PT_DASHBOARD_PREVIEW_URL:previewUrl,PT_ADMIN_USER_DATA:browserProfile};
    delete environment.ELECTRON_RUN_AS_NODE;
    const args=[...(process.platform==='linux'&&process.env.CI==='true'?['--no-sandbox']:[]),__filename,'--dashboard-ui-browser'];
    const child=spawn(require('electron'),args,{env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
    context.after(()=>{if(child.exitCode===null)child.kill();});
    let output='';
    child.stdout.on('data',(chunk)=>{output+=chunk;});
    child.stderr.on('data',(chunk)=>{output+=chunk;});
    const code=await new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    assert.equal(code,0,output);
    assert.equal(observedLoginOrigin,previewUrl,'Native form sends the exact Origin required by the server');
    console.log(output.trim());
  });
}
