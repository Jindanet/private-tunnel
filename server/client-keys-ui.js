function tcpPolicyFields(prefix) {
  return `<div class="field"><label for="${prefix}Mode" data-i18n="clientTcpMode">TCP allocation</label>
    <select id="${prefix}Mode" class="select"><option value="dynamic" data-i18n="clientTcpDynamic">Dynamic</option><option value="reserved" data-i18n="clientTcpReserved">Reserve ports</option></select></div>
    <div class="field" id="${prefix}CountField" hidden><label for="${prefix}Count" data-i18n="clientTcpCount">Number of ports</label>
    <input id="${prefix}Count" type="number" min="0" max="64512" step="1" value="1" required disabled aria-describedby="${prefix}Hint">
    <small id="${prefix}Hint" data-i18n="clientTcpCountHint">The server picks the ports. Set 0 to disable TCP for this key.</small></div>`;
}

const clientKeysPanel = `
<section class="box" aria-labelledby="clientKeysHeading">
  <h2 id="clientKeysHeading" data-i18n="clientKeysHeading">Client access keys</h2>
  <p class="settings-form-note" data-i18n="clientKeysIntro">Create a separate key for each person. Their apps keep their own reserved public addresses.</p>
  <form id="clientKeyForm">
    <div class="field"><label for="clientKeyType" data-i18n="clientKeyType">Client type</label><select id="clientKeyType"><option value="desktop" data-i18n="clientKeyDesktop">Desktop / CLI</option><option value="device" data-i18n="clientKeyDevice">ESP32 / ESP8266 device</option></select><small data-i18n="clientKeyDeviceHint">Device keys work only with device firmware. Rotation replaces both its connection key and visitor password.</small></div>
    <div id="clientKeyVisitorChoice" class="field" hidden><label for="clientKeyVisitorAuth"><input id="clientKeyVisitorAuth" type="checkbox" checked style="width:auto;min-height:0"> <span data-i18n="deviceVisitorRequired">Require visitor password</span></label><small data-i18n="deviceVisitorPolicyHint">Turn off when your firmware handles sign-in. The public URL then opens directly; your firmware controls access.</small></div>
    <div class="field"><label for="clientKeyName" data-i18n="clientKeyName">Person or device name</label><input id="clientKeyName" name="client-name" maxlength="100" required autocomplete="off" data-i18n-placeholder="clientKeyNamePlaceholder" placeholder="For example, Alice's laptop"><small data-i18n="clientKeySetupHint">Send the new key and this server's address to its owner. They save both in the desktop app or CLI.</small></div>
    <div id="clientTcpIssue" style="margin-top:12px">${tcpPolicyFields('clientTcpIssue')}</div>
    <div class="actions"><button type="submit" class="btn primary" id="clientKeyIssue" data-i18n="clientKeyIssue">Create client key</button><button type="button" class="btn secondary" id="clientKeysRefresh" data-i18n="clientKeysRefresh">Refresh list</button></div>
  </form>
  <div id="clientKeySecretPanel" class="field" hidden style="margin-top:24px">
    <label for="clientKeySecret" data-i18n="clientKeySecretLabel">New access key</label>
    <p class="sub" id="clientKeySecretOwner" style="overflow-wrap:anywhere"></p>
    <input id="clientKeySecret" type="password" readonly autocomplete="off" spellcheck="false" aria-describedby="clientKeySecretHint">
    <small id="clientKeySecretHint" data-i18n="clientKeySecretHint">Copy and send it now. The server stores only a hash and cannot show this key again. Dismiss or leave Settings to clear it.</small>
    <div class="actions"><button type="button" class="btn secondary" id="clientKeyShow" aria-controls="clientKeySecret" aria-pressed="false" data-i18n="showKey">Show</button><button type="button" class="btn primary" id="clientKeyCopy" data-i18n="clientKeyCopy">Copy key</button><button type="button" class="btn secondary" id="clientKeyDismiss" data-i18n="clientKeyDismiss">Dismiss</button></div>
    <div id="deviceVisitorPanel" hidden><label for="deviceVisitorSecret" data-i18n="deviceVisitorLabel">Device visitor password</label><input id="deviceVisitorSecret" type="password" readonly autocomplete="off" spellcheck="false"><small data-i18n="deviceVisitorHint">Used when Require visitor password is enabled. Username: device. Scripts can use this as a Bearer token.</small><div class="actions"><button type="button" class="btn secondary" id="deviceVisitorShow" aria-controls="deviceVisitorSecret" aria-pressed="false" data-i18n="showKey">Show</button><button type="button" class="btn secondary" id="deviceVisitorCopy" data-i18n="clientKeyCopy">Copy key</button></div></div>
  </div>
  <p id="clientKeyStatus" class="status" role="status" aria-live="polite" style="margin-top:16px"></p>
  <form id="clientTcpEditForm" hidden aria-labelledby="clientTcpEditTitle" style="margin-top:16px">
    <strong id="clientTcpEditTitle" style="overflow-wrap:anywhere"></strong>
    ${tcpPolicyFields('clientTcpEdit')}
    <div class="actions"><button type="submit" class="btn primary" id="clientTcpEditSave" data-i18n="clientTcpSave">Save TCP settings</button><button type="button" class="btn secondary" id="clientTcpEditCancel" data-i18n="clientTcpCancel">Cancel</button></div>
  </form>
  <div id="clientKeysList" class="form-grid" style="margin-top:20px"></div>
  <p class="sub" style="margin-top:20px" data-i18n="clientKeyRevokeHint">Rotating or revoking a key disconnects all apps using it. Revocation is permanent. Reserved TCP ports stay assigned until you release them.</p>
</section>`;

const clientKeysBehavior = String.raw`
Object.assign(I18N.en,{
  clientTcpMode:'TCP allocation',clientTcpDynamic:'Dynamic',clientTcpReserved:'Reserve ports',clientTcpCount:'Number of ports',
  clientTcpCountHint:'The server picks the ports. Set 0 to disable TCP for this key.',clientTcpEdit:'Edit TCP ports',clientTcpEditNamed:'Edit TCP ports for {name}',
  clientTcpSave:'Save TCP settings',clientTcpCancel:'Cancel',clientTcpSaving:'Saving TCP settings…',clientTcpSaved:'TCP settings saved.',
  clientTcpStatusDynamic:'TCP: Dynamic',clientTcpStatusReserved:'TCP: {count} reserved ({ports})',clientTcpStatusDisabled:'TCP disabled',
  clientTcpInvalidCount:'Enter a TCP port count from 0 to 64512, or choose Dynamic.',clientTcpInsufficient:'There are not enough free TCP ports to reserve that count.',
  clientTcpActive:'Stop the active TCP tunnels for this key before changing its port policy.',
  clientTcpRelease:'Release reserved TCP ports',clientTcpReleaseNamed:'Release reserved TCP ports for {name}',
  clientTcpReleaseConfirm:'Release the reserved TCP ports for {name}? Other keys can use these ports after release.',
  clientTcpReleasing:'Releasing reserved TCP ports…',clientTcpReleased:'Reserved TCP ports released.',
  clientTcpReleaseBusy:'Wait for the revoked key to disconnect before releasing its TCP ports.',
  deviceVisitorRequired:'Require visitor password',deviceVisitorPolicyHint:'Turn off when your firmware handles sign-in. The public URL then opens directly; your firmware controls access.',deviceVisitorSaving:'Saving visitor access…',deviceVisitorSaved:'Visitor access saved. The change applies immediately; the board does not need a new connection key.',deviceVisitorNamed:'Require visitor password for {name}',
  clientKeyType:'Client type',clientKeyDesktop:'Desktop / CLI',clientKeyDevice:'ESP32 / ESP8266 device',clientKeyDeviceHint:'Device keys work only with device firmware. Rotation replaces both its connection key and visitor password.',deviceVisitorLabel:'Device visitor password',deviceVisitorHint:'Used when Require visitor password is enabled. Username: device. Scripts can use this as a Bearer token.',
  clientKeysHeading:'Client access keys',clientKeysIntro:'Create a separate key for each person. Their apps keep their own reserved public addresses.',
  clientKeyName:'Person or device name',clientKeyNamePlaceholder:"For example, Alice's laptop",clientKeySetupHint:'Send the new key and this server\'s address to its owner. They save both in the desktop app or CLI.',
  clientKeyIssue:'Create client key',clientKeysRefresh:'Refresh list',clientKeySecretLabel:'New access key',
  clientKeySecretHint:'Copy and send it now. The server stores only a hash and cannot show this key again. Dismiss or leave Settings to clear it.',
  clientKeyCopy:'Copy key',clientKeyDismiss:'Dismiss',clientKeyRevokeHint:'Rotating or revoking a key disconnects all apps using it. Revocation is permanent. Reserved TCP ports stay assigned until you release them.',
  clientKeysEmpty:'No client keys yet. Create one for the first person who will connect.',clientKeysLoading:'Loading client keys…',clientKeysReady:'Client keys are managed separately from server settings.',
  clientKeyActive:'Active',clientKeyRevoked:'Revoked',clientKeyCreated:'Created {date}',clientKeyRotate:'Rotate key',clientKeyRevoke:'Revoke & disconnect',
  clientKeyRotateNamed:'Rotate key for {name}',clientKeyRevokeNamed:'Revoke key and disconnect apps for {name}',
  clientKeyCreating:'Creating client key…',clientKeyRotating:'Rotating key and disconnecting apps…',clientKeyRevoking:'Revoking key and disconnecting apps…',
  clientKeyIssued:'Key created. Copy it below and send it to its owner.',clientKeyRotated:'Key rotated. Send the new key to its owner so they can reconnect.',clientKeyRevokedDone:'Key revoked. Its apps have been disconnected.',
  clientKeySecretCleared:'The new key was cleared when you left Settings. Rotate that key to receive another secret.',clientKeyCopied:'Key copied.',clientKeyCopyFailed:'Copy is unavailable. Select Show, then select the key and copy it manually.',
  clientKeyLoadFailed:'Could not load client keys. Select Refresh list to try again.',clientKeySaveFailed:'Could not update client keys. Check the server and try again.',
  clientKeyNameError:'Enter a name of 1–100 characters without line breaks.',clientKeyUnavailable:'Client key management is unavailable on this server.',
  fieldTunnelToken:'Legacy shared key',legacySharedAccess:'Advanced: shared-key compatibility',legacySharedHint:'Unused by default. ALLOW_SHARED_TUNNEL_TOKEN=true enables this key for migration. Everyone using it shares one owner; use separate client keys above for new connections.'
});
Object.assign(I18N.th,{
  clientTcpMode:'การจัดสรรพอร์ต TCP',clientTcpDynamic:'Dynamic',clientTcpReserved:'จองพอร์ต',clientTcpCount:'จำนวนพอร์ต',
  clientTcpCountHint:'เซิร์ฟเวอร์เลือกพอร์ตให้เอง กรอก 0 เพื่อปิด TCP สำหรับคีย์นี้',clientTcpEdit:'แก้พอร์ต TCP',clientTcpEditNamed:'แก้พอร์ต TCP ของ {name}',
  clientTcpSave:'บันทึกการตั้งค่า TCP',clientTcpCancel:'ยกเลิก',clientTcpSaving:'กำลังบันทึกการตั้งค่า TCP…',clientTcpSaved:'บันทึกการตั้งค่า TCP แล้ว',
  clientTcpStatusDynamic:'TCP แบบ Dynamic',clientTcpStatusReserved:'จอง TCP {count} พอร์ต ({ports})',clientTcpStatusDisabled:'ปิด TCP',
  clientTcpInvalidCount:'กรอกจำนวนพอร์ต TCP ตั้งแต่ 0 ถึง 64512 หรือเลือก Dynamic',clientTcpInsufficient:'พอร์ต TCP ว่างไม่พอตามจำนวนที่ขอจอง',
  clientTcpActive:'หยุด TCP tunnel ที่ใช้งานด้วยคีย์นี้ก่อนเปลี่ยนการจัดสรรพอร์ต',
  clientTcpRelease:'คืนพอร์ต TCP ที่จองไว้',clientTcpReleaseNamed:'คืนพอร์ต TCP ที่จองไว้ของ {name}',
  clientTcpReleaseConfirm:'คืนพอร์ต TCP ที่จองไว้ของ {name} หรือไม่? คีย์อื่นจะใช้พอร์ตเหล่านี้ได้หลังคืน',
  clientTcpReleasing:'กำลังคืนพอร์ต TCP…',clientTcpReleased:'คืนพอร์ต TCP ที่จองไว้แล้ว',
  clientTcpReleaseBusy:'รอให้ tunnel ของคีย์ที่เพิกถอนตัดการเชื่อมต่อก่อนคืนพอร์ต TCP',
  deviceVisitorRequired:'ให้ผู้ชมกรอกรหัสผ่านก่อนเข้าเว็บ',deviceVisitorPolicyHint:'ปิดเมื่อเฟิร์มแวร์มีหน้าเข้าสู่ระบบเอง ที่อยู่สาธารณะจะเปิดตรงไปที่บอร์ด และเฟิร์มแวร์เป็นผู้ควบคุมสิทธิ์เข้าถึง',deviceVisitorSaving:'กำลังบันทึกการเข้าถึงของผู้ชม…',deviceVisitorSaved:'บันทึกแล้ว มีผลทันที บอร์ดไม่ต้องเปลี่ยนกุญแจเชื่อมต่อ',deviceVisitorNamed:'ให้ผู้ชมกรอกรหัสผ่านก่อนเข้าเว็บของ {name}',
  clientKeyType:'ประเภทไคลเอนต์',clientKeyDesktop:'เดสก์ท็อป / CLI',clientKeyDevice:'อุปกรณ์ ESP32 / ESP8266',clientKeyDeviceHint:'รหัสอุปกรณ์ใช้กับเฟิร์มแวร์อุปกรณ์เท่านั้น การเปลี่ยนรหัสจะเปลี่ยนทั้งรหัสเชื่อมต่อและรหัสผ่านเข้าชมเว็บ',deviceVisitorLabel:'รหัสผ่านเข้าชมเว็บอุปกรณ์',deviceVisitorHint:'ใช้เมื่อเปิดการยืนยันผู้ชม ชื่อผู้ใช้คือ device สคริปต์ใช้รหัสนี้เป็น Bearer token ได้',
  clientKeysHeading:'รหัสเชื่อมต่อแยกผู้ใช้',clientKeysIntro:'สร้างรหัสแยกให้แต่ละคน แอปของแต่ละคนจะมีที่อยู่สาธารณะที่สงวนไว้เป็นของตัวเอง',
  clientKeyName:'ชื่อผู้ใช้หรืออุปกรณ์',clientKeyNamePlaceholder:'เช่น แล็ปท็อปของคุณเอ',clientKeySetupHint:'ส่งรหัสใหม่และที่อยู่เซิร์ฟเวอร์นี้ให้เจ้าของ เพื่อนำไปบันทึกในแอปเดสก์ท็อปหรือ CLI',
  clientKeyIssue:'สร้างรหัสเชื่อมต่อ',clientKeysRefresh:'โหลดรายการใหม่',clientKeySecretLabel:'รหัสเชื่อมต่อใหม่',
  clientKeySecretHint:'คัดลอกและส่งให้เจ้าของตอนนี้ เซิร์ฟเวอร์เก็บเฉพาะค่าแฮช จึงแสดงรหัสนี้ซ้ำไม่ได้ เมื่อกดปิดหรือออกจากหน้าตั้งค่า รหัสจะถูกล้าง',
  clientKeyCopy:'คัดลอกรหัส',clientKeyDismiss:'ปิดและล้างรหัส',clientKeyRevokeHint:'การเปลี่ยนหรือเพิกถอนรหัสจะตัดการเชื่อมต่อทุกแอปที่ใช้รหัสนั้น การเพิกถอนมีผลถาวร พอร์ต TCP ที่จองไว้จะยังเป็นของคีย์นั้นจนกว่าคุณจะคืนพอร์ต',
  clientKeysEmpty:'ยังไม่มีรหัสเชื่อมต่อ สร้างรหัสให้ผู้ใช้คนแรกที่จะเชื่อมต่อ',clientKeysLoading:'กำลังโหลดรหัสเชื่อมต่อ…',clientKeysReady:'จัดการรหัสเชื่อมต่อแยกจากการตั้งค่าเซิร์ฟเวอร์',
  clientKeyActive:'ใช้งานได้',clientKeyRevoked:'เพิกถอนแล้ว',clientKeyCreated:'สร้างเมื่อ {date}',clientKeyRotate:'เปลี่ยนรหัส',clientKeyRevoke:'เพิกถอนและตัดการเชื่อมต่อ',
  clientKeyRotateNamed:'เปลี่ยนรหัสของ {name}',clientKeyRevokeNamed:'เพิกถอนรหัสและตัดการเชื่อมต่อแอปของ {name}',
  clientKeyCreating:'กำลังสร้างรหัสเชื่อมต่อ…',clientKeyRotating:'กำลังเปลี่ยนรหัสและตัดการเชื่อมต่อแอป…',clientKeyRevoking:'กำลังเพิกถอนรหัสและตัดการเชื่อมต่อแอป…',
  clientKeyIssued:'สร้างรหัสแล้ว คัดลอกรหัสด้านล่างและส่งให้เจ้าของ',clientKeyRotated:'เปลี่ยนรหัสแล้ว ส่งรหัสใหม่ให้เจ้าของเพื่อเชื่อมต่ออีกครั้ง',clientKeyRevokedDone:'เพิกถอนรหัสและตัดการเชื่อมต่อแอปที่ใช้รหัสนี้แล้ว',
  clientKeySecretCleared:'ล้างรหัสใหม่แล้วเมื่อออกจากหน้าตั้งค่า หากต้องการรหัสใหม่ ให้กดเปลี่ยนรหัสของรายการนั้น',clientKeyCopied:'คัดลอกรหัสแล้ว',clientKeyCopyFailed:'คัดลอกอัตโนมัติไม่ได้ กดแสดง จากนั้นเลือกรหัสและคัดลอกด้วยตัวเอง',
  clientKeyLoadFailed:'โหลดรหัสเชื่อมต่อไม่ได้ กดโหลดรายการใหม่เพื่อลองอีกครั้ง',clientKeySaveFailed:'อัปเดตรหัสเชื่อมต่อไม่ได้ ตรวจสอบเซิร์ฟเวอร์แล้วลองอีกครั้ง',
  clientKeyNameError:'กรอกชื่อ 1–100 ตัวอักษร โดยไม่ขึ้นบรรทัดใหม่',clientKeyUnavailable:'เซิร์ฟเวอร์นี้ยังไม่พร้อมให้จัดการรหัสเชื่อมต่อ',
  fieldTunnelToken:'รหัสร่วมแบบเดิม',legacySharedAccess:'ขั้นสูง: รองรับรหัสร่วมแบบเดิม',legacySharedHint:'ค่าเริ่มต้นไม่ใช้รหัสนี้ เปิด ALLOW_SHARED_TUNNEL_TOKEN=true เพื่อย้ายจากระบบเดิม ผู้ที่ใช้รหัสร่วมจะถือเป็นเจ้าของเดียวกัน สำหรับการเชื่อมต่อใหม่ให้สร้างรหัสแยกด้านบน'
});
let clientKeysData=[];
let clientKeysLoaded=false;
let clientKeysLoading=false;
let clientKeysBusy=false;
let clientKeysMessage='clientKeysReady';
let clientKeysSecretGeneration=0;
let clientTcpEditId=null;

function updateTcpPolicyFields(prefix,disabled){
  const mode=el(prefix+'Mode');
  const reserved=mode.value==='reserved';
  mode.disabled=disabled;
  el(prefix+'CountField').hidden=!reserved;
  el(prefix+'Count').disabled=disabled||!reserved;
}

function readTcpPortCount(prefix){
  return el(prefix+'Mode').value==='dynamic' ? null : el(prefix+'Count').valueAsNumber;
}

function formatTcpPorts(ports){
  const ranges=[];
  for(const port of [...ports].sort((a,b)=>a-b)){
    const last=ranges.at(-1);
    if(last&&port===last[1]+1) last[1]=port;
    else ranges.push([port,port]);
  }
  return ranges.map(([first,last])=>first===last?String(first):first+'–'+last).join(', ');
}

function openTcpPolicyEditor(key){
  clientTcpEditId=key.id;
  el('clientTcpEditMode').value=key.tcpPorts?'reserved':'dynamic';
  el('clientTcpEditCount').value=key.tcpPorts?.length??1;
  renderClientKeys();
  el('clientTcpEditMode').focus();
}

function closeTcpPolicyEditor(restoreFocus=false){
  const id=clientTcpEditId;
  clientTcpEditId=null;
  el('clientTcpEditForm').hidden=true;
  if(restoreFocus&&id) el('clientTcpEdit-'+id)?.focus();
}

function clearClientKeySecret(){
  el('deviceVisitorSecret').value='';el('deviceVisitorSecret').type='password';el('deviceVisitorPanel').hidden=true;
  el('deviceVisitorShow').setAttribute('aria-pressed','false');el('deviceVisitorShow').textContent=t('showKey');
  clientKeysSecretGeneration+=1;
  el('clientKeySecret').value='';
  el('clientKeySecret').type='password';
  el('clientKeySecretOwner').textContent='';
  el('clientKeySecretPanel').hidden=true;
  el('clientKeyShow').setAttribute('aria-pressed','false');
  el('clientKeyShow').textContent=t('showKey');
}
function clientKeyErrorMessage(error,fallback){
  const message=String(error&&error.message||'');
  if(message.startsWith('Client name must'))return 'clientKeyNameError';
  if(message==='Client key management is unavailable.')return 'clientKeyUnavailable';
  if(message.startsWith('Enter a TCP port count'))return 'clientTcpInvalidCount';
  if(message.startsWith('There are not enough free TCP ports'))return 'clientTcpInsufficient';
  if(message.startsWith('Stop the active TCP tunnels'))return 'clientTcpActive';
  if(message.startsWith('Wait for the revoked key'))return 'clientTcpReleaseBusy';
  return fallback;
}
function renderClientKeys(){
  const target=el('clientKeysList');
  target.replaceChildren();
  if(!clientKeysLoaded){target.appendChild(create('p','sub',t(clientKeysLoading?'clientKeysLoading':'clientKeysEmpty')));}
  else if(!clientKeysData.length){target.appendChild(create('p','sub',t('clientKeysEmpty')));}
  clientKeysData.forEach((key)=>{
    const row=create('div','field');
    row.dataset.clientKeyId=key.id;
    row.style.borderTop='1px solid var(--line)';
    row.style.paddingTop='16px';
    const name=create('strong','',key.name);
    name.style.overflowWrap='anywhere';
    row.appendChild(name);
    if(key.type==='device')row.appendChild(create('small','',t('clientKeyDevice')));
    row.appendChild(create('small','',t(key.revokedAt?'clientKeyRevoked':'clientKeyActive')+' · '+t('clientKeyCreated',{date:new Date(key.createdAt).toLocaleString(currentLang==='th'?'th-TH':'en-US')})));
    if(key.type!=='device'&&(!key.revokedAt||key.tcpPorts?.length)){
      const policy=key.tcpPorts===undefined?t('clientTcpStatusDynamic'):key.tcpPorts.length
        ? t('clientTcpStatusReserved',{count:key.tcpPorts.length,ports:formatTcpPorts(key.tcpPorts)}) : t('clientTcpStatusDisabled');
      const summary=create('small','',policy);summary.dataset.tcpPolicy='';summary.style.overflowWrap='anywhere';row.appendChild(summary);
    }
    if(!key.revokedAt){
      if(key.type==='device'){
        const field=create('div','field');
        const label=create('label');const input=document.createElement('input');
        input.type='checkbox';input.id='device-visitor-'+key.id;input.checked=key.visitorAuth!==false;
        input.style.width='auto';input.style.minHeight='0';input.disabled=clientKeysBusy||clientKeysLoading;
        input.dataset.visitorAuthId=key.id;input.setAttribute('aria-label',t('deviceVisitorNamed',{name:key.name}));
        label.htmlFor=input.id;label.append(input,document.createTextNode(' '+t('deviceVisitorRequired')));
        input.addEventListener('change',()=>changeDeviceVisitorAuth(key.id,input.checked));
        field.append(label,create('small','',t('deviceVisitorPolicyHint')));row.appendChild(field);
      }
      const actions=create('div','actions');
      if(key.type!=='device'){
        const button=create('button','btn secondary',t('clientTcpEdit'));
        button.type='button';button.id='clientTcpEdit-'+key.id;
        button.disabled=clientKeysBusy||clientKeysLoading;
        button.setAttribute('aria-label',t('clientTcpEditNamed',{name:key.name}));
        button.addEventListener('click',()=>openTcpPolicyEditor(key));actions.appendChild(button);
      }
      ['rotate','revoke'].forEach((action)=>{
        const button=create('button',action==='revoke'?'btn danger':'btn secondary',t(action==='revoke'?'clientKeyRevoke':'clientKeyRotate'));
        button.type='button';button.dataset.keyAction=action;
        button.disabled=clientKeysBusy||clientKeysLoading;
        button.setAttribute('aria-label',t(action==='revoke'?'clientKeyRevokeNamed':'clientKeyRotateNamed',{name:key.name}));
        button.addEventListener('click',()=>changeClientKey(key.id,action));
        actions.appendChild(button);
      });
      row.appendChild(actions);
    }else if(key.tcpPorts?.length){
      const actions=create('div','actions');
      const button=create('button','btn danger',t('clientTcpRelease'));
      button.type='button';button.dataset.keyAction='release-tcp-ports';
      button.disabled=clientKeysBusy||clientKeysLoading;
      button.setAttribute('aria-label',t('clientTcpReleaseNamed',{name:key.name}));
      button.addEventListener('click',()=>{
        if(window.confirm(t('clientTcpReleaseConfirm',{name:key.name})))changeClientKey(key.id,'release-tcp-ports');
      });
      actions.appendChild(button);row.appendChild(actions);
    }
    target.appendChild(row);
  });
  el('clientKeyIssue').disabled=clientKeysBusy||clientKeysLoading;
  el('clientKeyName').disabled=clientKeysBusy;
  el('clientKeyType').disabled=clientKeysBusy;
  el('clientKeyVisitorAuth').disabled=clientKeysBusy;
  el('clientKeyVisitorChoice').hidden=el('clientKeyType').value!=='device';
  el('clientTcpIssue').hidden=el('clientKeyType').value==='device';
  updateTcpPolicyFields('clientTcpIssue',clientKeysBusy||el('clientTcpIssue').hidden);
  const editing=clientKeysData.find((key)=>key.id===clientTcpEditId&&!key.revokedAt);
  el('clientTcpEditForm').hidden=!editing;
  if(editing)el('clientTcpEditTitle').textContent=t('clientTcpEditNamed',{name:editing.name});
  updateTcpPolicyFields('clientTcpEdit',clientKeysBusy||!editing);
  el('clientTcpEditSave').disabled=clientKeysBusy||clientKeysLoading;
  el('clientTcpEditCancel').disabled=clientKeysBusy;
  el('clientKeysRefresh').disabled=clientKeysBusy||clientKeysLoading;
  el('clientKeyStatus').textContent=t(clientKeysMessage);
  el('clientKeyShow').textContent=t(el('clientKeySecret').type==='password'?'showKey':'hideKey');
  el('deviceVisitorShow').textContent=t(el('deviceVisitorSecret').type==='password'?'showKey':'hideKey');
}
async function loadClientKeys(){
  if(clientKeysLoading||clientKeysBusy)return;
  clientKeysLoading=true;clientKeysMessage='clientKeysLoading';renderClientKeys();
  try{
    const payload=await api(currentRoutes.adminApiBasePath+'/client-keys');
    clientKeysData=Array.isArray(payload.keys)?payload.keys:[];clientKeysLoaded=true;clientKeysMessage='clientKeysReady';
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeyLoadFailed');}
  finally{clientKeysLoading=false;renderClientKeys();}
}
function revealClientKey(result,generation){
  if(generation!==clientKeysSecretGeneration||!el('pSettings').classList.contains('active')){
    clientKeysMessage='clientKeySecretCleared';return;
  }
  el('clientKeySecret').value=result.token;
  el('deviceVisitorSecret').value=result.visitorToken||'';el('deviceVisitorPanel').hidden=!result.visitorToken;
  el('clientKeySecretOwner').textContent=result.key.name;
  el('clientKeySecretPanel').hidden=false;
}
async function issueClientKey(){
  if(clientKeysBusy||clientKeysLoading)return;
  clearClientKeySecret();
  const generation=clientKeysSecretGeneration;
  clientKeysBusy=true;clientKeysMessage='clientKeyCreating';renderClientKeys();
  try{
    const type=el('clientKeyType').value;
    const fields=type==='device'?{visitorAuth:el('clientKeyVisitorAuth').checked}:{tcpPortCount:readTcpPortCount('clientTcpIssue')};
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys',{method:'POST',body:JSON.stringify({name:el('clientKeyName').value,type,...fields})});
    clientKeysData.push(result.key);clientKeysLoaded=true;el('clientKeyName').value='';clientKeysMessage='clientKeyIssued';
    el('clientTcpIssueMode').value='dynamic';el('clientTcpIssueCount').value='1';
    revealClientKey(result,generation);
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{clientKeysBusy=false;renderClientKeys();}
}

async function saveTcpPolicy(){
  if(clientKeysBusy||clientKeysLoading||!clientTcpEditId)return;
  const id=clientTcpEditId;
  const tcpPortCount=readTcpPortCount('clientTcpEdit');
  clientKeysBusy=true;clientKeysMessage='clientTcpSaving';renderClientKeys();
  try{
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/tcp-ports',
      {method:'POST',body:JSON.stringify({tcpPortCount})});
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);clientKeysMessage='clientTcpSaved';
    closeTcpPolicyEditor();
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{
    clientKeysBusy=false;renderClientKeys();
    if(el('pSettings').classList.contains('active')){
      if(clientTcpEditId===id)el('clientTcpEditMode').focus();
      else el('clientTcpEdit-'+id)?.focus();
    }
  }
}
async function changeClientKey(id,action){
  if(clientKeysBusy||clientKeysLoading)return;
  const releasing=action==='release-tcp-ports';
  clearClientKeySecret();
  const generation=clientKeysSecretGeneration;
  clientKeysBusy=true;clientKeysMessage=releasing?'clientTcpReleasing':action==='rotate'?'clientKeyRotating':'clientKeyRevoking';renderClientKeys();
  try{
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/'+action,{method:'POST',body:'{}'});
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);
    clientKeysMessage=releasing?'clientTcpReleased':action==='rotate'?'clientKeyRotated':'clientKeyRevokedDone';
    if(action==='rotate')revealClientKey(result,generation);
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{clientKeysBusy=false;renderClientKeys();}
}
async function changeDeviceVisitorAuth(id,enabled){
  if(clientKeysBusy||clientKeysLoading)return;
  clearClientKeySecret();clientKeysBusy=true;clientKeysMessage='deviceVisitorSaving';renderClientKeys();
  try{
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/visitor-auth',{method:'POST',body:JSON.stringify({enabled})});
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);clientKeysMessage='deviceVisitorSaved';
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{clientKeysBusy=false;renderClientKeys();}
}
el('clientKeyForm').addEventListener('submit',(event)=>{event.preventDefault();issueClientKey();});
el('clientKeyType').addEventListener('change',renderClientKeys);
el('clientTcpIssueMode').addEventListener('change',()=>updateTcpPolicyFields('clientTcpIssue',clientKeysBusy));
el('clientTcpEditMode').addEventListener('change',()=>updateTcpPolicyFields('clientTcpEdit',clientKeysBusy));
el('clientTcpEditForm').addEventListener('submit',(event)=>{event.preventDefault();saveTcpPolicy();});
el('clientTcpEditCancel').addEventListener('click',()=>closeTcpPolicyEditor(true));
el('clientKeysRefresh').addEventListener('click',()=>loadClientKeys());
el('clientKeyShow').addEventListener('click',()=>{
  const input=el('clientKeySecret');const show=input.type==='password';input.type=show?'text':'password';
  el('clientKeyShow').setAttribute('aria-pressed',String(show));el('clientKeyShow').textContent=t(show?'hideKey':'showKey');
});
el('clientKeyCopy').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(el('clientKeySecret').value);clientKeysMessage='clientKeyCopied';}
  catch{el('clientKeySecret').focus();el('clientKeySecret').select();clientKeysMessage='clientKeyCopyFailed';}
  renderClientKeys();
});
el('clientKeyDismiss').addEventListener('click',()=>{clearClientKeySecret();el('clientKeyName').focus();});
el('deviceVisitorShow').addEventListener('click',()=>{
  const input=el('deviceVisitorSecret');const show=input.type==='password';input.type=show?'text':'password';
  el('deviceVisitorShow').setAttribute('aria-pressed',String(show));el('deviceVisitorShow').textContent=t(show?'hideKey':'showKey');
});
el('deviceVisitorCopy').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(el('deviceVisitorSecret').value);clientKeysMessage='clientKeyCopied';}
  catch{el('deviceVisitorSecret').focus();el('deviceVisitorSecret').select();clientKeysMessage='clientKeyCopyFailed';}
  renderClientKeys();
});
const clientKeysPreviousSwitchTab=switchTab;
switchTab=function(name){
  if(name!=='settings'){clearClientKeySecret();closeTcpPolicyEditor();}
  clientKeysPreviousSwitchTab(name);
  if(name==='settings')loadClientKeys();
};
const clientKeysPreviousRenderSettings=renderSettings;
renderSettings=function(){clientKeysPreviousRenderSettings();renderClientKeys();};
window.addEventListener('pagehide',()=>clearClientKeySecret());
`;

module.exports = { clientKeysPanel, clientKeysBehavior };
