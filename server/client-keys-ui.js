function tcpPolicyFields(prefix) {
  return `<div class="tcp-fields"><div class="field"><label for="${prefix}Mode" data-i18n="clientTcpMode">TCP allocation</label>
    <select id="${prefix}Mode" class="select" aria-describedby="${prefix}ModeHint ${prefix}Error"><option value="dynamic" data-i18n="clientTcpDynamic">Dynamic</option><option value="reserved" data-i18n="clientTcpReserved">Reserve by count</option><option value="custom" data-i18n="clientTcpCustom">Custom port numbers</option></select>
    <small id="${prefix}ModeHint"></small></div>
    <div class="field" id="${prefix}CountField" hidden><label for="${prefix}Count" data-i18n="clientTcpCountLabel">Total ports to reserve</label>
    <div class="tcp-quantity"><input id="${prefix}Count" type="number" inputmode="numeric" min="0" max="64512" step="1" value="1" required disabled aria-describedby="${prefix}Hint ${prefix}Error">
    <span aria-hidden="true" data-i18n="clientTcpUnit">ports</span></div>
    <small id="${prefix}Hint" data-i18n="clientTcpCountHint">Enter 2 for two ports, or 0 to disable TCP. Select a specific reserved port in the client.</small></div>
    <div class="field" id="${prefix}ListField" hidden><label for="${prefix}List" data-i18n="clientTcpList">TCP port numbers</label>
    <input id="${prefix}List" type="text" required disabled autocomplete="off" spellcheck="false" aria-describedby="${prefix}ListHint ${prefix}Selected ${prefix}ModeHint ${prefix}Error">
    <small id="${prefix}ListHint" data-i18n="clientTcpListHint">Separate numbers with spaces or commas.</small>
    <small id="${prefix}Selected" role="status"></small></div></div>
    <div id="${prefix}Feedback"><p class="key-form-error" id="${prefix}Error" role="alert"></p></div>`;
}

const clientKeysStyles = `
.key-form{border:1px solid var(--line);background:var(--rail);border-radius:8px;padding:clamp(16px,3vw,24px);display:grid;gap:18px;min-width:0}
.key-form h3,.key-list-heading h3{font-size:16px;line-height:1.4;overflow-wrap:anywhere}
.key-form .field{margin:0;min-width:0}.key-form .field label{display:block;margin-bottom:6px}
.key-form .field small{display:block;margin-top:5px;color:var(--muted);line-height:1.5}
.key-form .actions{margin:0}.key-form .select{width:100%;min-height:44px}
.tcp-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));align-items:start;gap:16px}
.tcp-quantity{position:relative;max-width:16rem}.tcp-quantity input{width:100%;min-height:44px;padding-inline-end:5rem;font-variant-numeric:tabular-nums}
.tcp-quantity span{position:absolute;inset-inline-end:12px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
.key-form [aria-invalid="true"]{border-color:var(--danger)}.key-form .key-form-error{color:var(--danger);background:var(--danger-soft);border-inline-start:3px solid var(--danger);padding:10px 12px;margin-top:12px;border-radius:3px}
.key-form-error:empty,#clientKeyStatus:empty{display:none}.key-list-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:24px}
#clientKeysList{display:grid;grid-template-columns:1fr;gap:14px;margin-top:12px}
.key-row{padding:16px;border:1px solid var(--line);border-radius:8px;min-width:0;overflow-wrap:anywhere}
.key-row .actions{margin-top:12px}.key-row [data-tcp-policy],#clientTcpEditCurrent{font-variant-numeric:tabular-nums;color:var(--accent)}
.key-form .btn,.key-row .btn,.key-list-heading .btn{min-height:44px}
`;

const clientKeysPanel = `
<section class="box" aria-labelledby="clientKeysHeading">
  <h2 id="clientKeysHeading" data-i18n="clientKeysHeading">Client access keys</h2>
  <p id="clientKeyIntro" class="settings-form-note" data-i18n="clientKeysIntro">Create a separate key for each person. Their apps keep their own reserved public addresses.</p>
  <form id="clientKeyForm" class="key-form" aria-labelledby="clientKeyCreateTitle">
    <h3 id="clientKeyCreateTitle" data-i18n="clientKeyIssue">Create client key</h3>
    <div class="field"><label for="clientKeyType" data-i18n="clientKeyType">Client type</label><select id="clientKeyType" class="select"><option value="desktop" data-i18n="clientKeyDesktop">Desktop / CLI</option><option value="device" data-i18n="clientKeyDevice">ESP32 / ESP8266 device</option></select><small id="clientKeyDeviceHint" hidden data-i18n="clientKeyDeviceHint">Device keys work only with device firmware. Rotation replaces both its connection key and visitor password.</small></div>
    <div id="clientKeyVisitorChoice" class="field" hidden><label for="clientKeyVisitorAuth"><input id="clientKeyVisitorAuth" type="checkbox" checked style="width:auto;min-height:0"> <span data-i18n="deviceVisitorRequired">Require visitor password</span></label><small data-i18n="deviceVisitorPolicyHint">Turn off when your firmware handles sign-in. The public URL then opens directly; your firmware controls access.</small></div>
    <div class="field"><label for="clientKeyName" data-i18n="clientKeyName">Person or device name</label><input id="clientKeyName" name="client-name" maxlength="100" required autocomplete="off" data-i18n-placeholder="clientKeyNamePlaceholder" placeholder="For example, Alice's laptop"><small data-i18n="clientKeySetupHint">Send the new key and this server's address to its owner. They save both in the desktop app or CLI.</small></div>
    <div id="clientTcpIssue">${tcpPolicyFields('clientTcpIssue')}</div>
    <div class="actions"><button type="submit" class="btn primary" id="clientKeyIssue" data-i18n="clientKeyIssue">Create client key</button></div>
  </form>
  <form id="clientTcpEditForm" class="key-form" hidden aria-labelledby="clientTcpEditTitle">
    <div><h3 id="clientTcpEditTitle"></h3><p id="clientTcpEditCurrent" class="sub"></p></div>
    <div>${tcpPolicyFields('clientTcpEdit')}</div>
    <div class="actions"><button type="submit" class="btn primary" id="clientTcpEditSave" data-i18n="clientTcpSave">Save TCP settings</button><button type="button" class="btn secondary" id="clientTcpEditCancel" data-i18n="clientTcpCancel">Cancel</button></div>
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
  <div class="key-list-heading"><h3 data-i18n="clientKeyListTitle">Existing keys</h3><button type="button" class="btn secondary" id="clientKeysRefresh" data-i18n="clientKeysRefresh">Refresh list</button></div>
  <div id="clientKeysList"></div>
  <p class="sub" style="margin-top:20px" data-i18n="clientKeyRevokeHint">Rotating or revoking a key disconnects all apps using it. Revocation is permanent. Reserved TCP ports stay assigned until you release them.</p>
</section>`;

const clientKeysBehavior = String.raw`
Object.assign(I18N.en,{
  clientTcpMode:'TCP allocation',clientTcpDynamic:'Dynamic',clientTcpReserved:'Reserve by count',clientTcpCustom:'Custom port numbers',
  clientTcpList:'TCP port numbers',clientTcpListHint:'Separate numbers with spaces or commas.',clientTcpSelected:'{count} ports selected',
  clientTcpAllowed:'Allowed on this server: {ranges}',clientTcpCustomStatus:'TCP: {count} custom ({ports})',
  clientTcp_invalid:'Enter whole port numbers from 1024 to 65535, separated by spaces or commas.',
  clientTcp_duplicate:'Port {port} appears twice. Enter it once.',clientTcp_outside:'Port {port} is outside TCP_ALLOWED_PORTS. Choose an allowed port or update the server configuration.',
  clientTcp_owned:'Another key reserves port {port}. Choose another port.',clientTcp_busy:'The server cannot bind port {port}. Check its listeners and OS port exclusions, or choose another port.',
  clientTcp_active:'This key is using port {port}. Keep it in the list or stop that tunnel before saving.',
  clientTcpCountHint:'Enter 2 for two ports, or 0 to disable TCP. Select a specific reserved port in the client.',clientTcpEdit:'Edit TCP ports',clientTcpEditNamed:'Edit TCP ports for {name}',
  clientKeyListTitle:'Existing keys',clientTcpUnit:'ports',clientTcpCountLabel:'Total ports to reserve',
  clientTcpDynamicHint:'The server assigns an available port when a tunnel starts.',
  clientTcpPoolHint:'Available for new reservations: {free} ports.',clientTcpReservedHint:'The server selects the port numbers.',
  clientTcpCurrent:'Current allocation · {policy}',clientTcpLimit:'You requested {requested} ports. This key can reserve up to {maximum}. Enter a smaller total.',
  clientTcpAlreadyAssigned:'You requested {requested} ports. This key can reserve up to {maximum}. To use port {port}, select it in the client. This key already reserves it.',
  clientTcpSave:'Save TCP settings',clientTcpCancel:'Cancel',clientTcpSaving:'Saving TCP settings…',clientTcpSaved:'TCP settings saved.',
  clientTcpStatusDynamic:'TCP: Dynamic',clientTcpStatusReserved:'TCP: {count} reserved ({ports})',clientTcpStatusDisabled:'TCP disabled',
  clientTcpInvalidCount:'Enter a TCP port count from 0 to 64512, or choose Dynamic.',clientTcpInsufficient:'There are not enough free TCP ports to reserve that count.',
  clientTcpActive:'Stop the active TCP tunnels for this key before changing its port policy.',
  clientTcpRelease:'Release reserved TCP ports',clientTcpReleaseNamed:'Release reserved TCP ports for {name}',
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
  clientTcpMode:'การจัดสรรพอร์ต TCP',clientTcpDynamic:'Dynamic',clientTcpReserved:'จองตามจำนวน',clientTcpCustom:'กำหนดเลขพอร์ตเอง',
  clientTcpList:'หมายเลขพอร์ต TCP',clientTcpListHint:'คั่นแต่ละเลขด้วยช่องว่างหรือจุลภาค',clientTcpSelected:'เลือกแล้ว {count} พอร์ต',
  clientTcpAllowed:'พอร์ตที่เซิร์ฟเวอร์อนุญาต: {ranges}',clientTcpCustomStatus:'กำหนดเอง {count} พอร์ต ({ports})',
  clientTcp_invalid:'กรอกเลขพอร์ตจำนวนเต็มตั้งแต่ 1024 ถึง 65535 คั่นด้วยช่องว่างหรือจุลภาค',
  clientTcp_duplicate:'กรอกพอร์ต {port} ซ้ำ ให้เก็บเลขนี้ไว้ครั้งเดียว',clientTcp_outside:'พอร์ต {port} อยู่นอกช่วง TCP_ALLOWED_PORTS เลือกพอร์ตในช่วงที่อนุญาต หรือแก้ค่าที่เซิร์ฟเวอร์',
  clientTcp_owned:'คีย์อื่นจองพอร์ต {port} ไว้แล้ว ให้เลือกเลขอื่น',clientTcp_busy:'เซิร์ฟเวอร์เปิดพอร์ต {port} ไม่ได้ ตรวจว่าแอปอื่นใช้อยู่หรือระบบปฏิบัติการกันพอร์ตไว้ หรือเลือกเลขอื่น',
  clientTcp_active:'คีย์นี้กำลังใช้พอร์ต {port} ให้เก็บเลขนี้ไว้ในรายการหรือหยุด tunnel นั้นก่อนบันทึก',
  clientTcpCountHint:'กรอก 2 เพื่อจองสองพอร์ต หรือ 0 เพื่อปิด TCP เลือกหมายเลขพอร์ตที่จองแล้วได้ในไคลเอนต์',clientTcpEdit:'แก้พอร์ต TCP',clientTcpEditNamed:'แก้พอร์ต TCP ของ {name}',
  clientKeyListTitle:'คีย์ที่สร้างแล้ว',clientTcpUnit:'พอร์ต',clientTcpCountLabel:'จำนวนพอร์ตที่ต้องการจองทั้งหมด',
  clientTcpDynamicHint:'เซิร์ฟเวอร์เลือกพอร์ตที่ว่างให้เมื่อเริ่ม tunnel',
  clientTcpPoolHint:'พอร์ตว่างที่จองเพิ่มได้ {free} พอร์ต',clientTcpReservedHint:'เซิร์ฟเวอร์เลือกหมายเลขพอร์ตให้',
  clientTcpCurrent:'การจัดสรรปัจจุบัน · {policy}',clientTcpLimit:'ขอจอง {requested} พอร์ต แต่คีย์นี้จองได้สูงสุด {maximum} พอร์ต กรุณาลดจำนวนที่ขอจอง',
  clientTcpAlreadyAssigned:'ขอจอง {requested} พอร์ต แต่คีย์นี้จองได้สูงสุด {maximum} พอร์ต หากต้องการใช้หมายเลข {port} คีย์นี้จองไว้แล้ว เลือกพอร์ตนี้ในไคลเอนต์ได้เลย',
  clientTcpSave:'บันทึกการตั้งค่า TCP',clientTcpCancel:'ยกเลิก',clientTcpSaving:'กำลังบันทึกการตั้งค่า TCP…',clientTcpSaved:'บันทึกการตั้งค่า TCP แล้ว',
  clientTcpStatusDynamic:'TCP แบบ Dynamic',clientTcpStatusReserved:'จอง TCP {count} พอร์ต ({ports})',clientTcpStatusDisabled:'ปิด TCP',
  clientTcpInvalidCount:'กรอกจำนวนพอร์ต TCP ตั้งแต่ 0 ถึง 64512 หรือเลือก Dynamic',clientTcpInsufficient:'พอร์ต TCP ว่างไม่พอตามจำนวนที่ขอจอง',
  clientTcpActive:'หยุด TCP tunnel ที่ใช้งานด้วยคีย์นี้ก่อนเปลี่ยนการจัดสรรพอร์ต',
  clientTcpRelease:'คืนพอร์ต TCP ที่จองไว้',clientTcpReleaseNamed:'คืนพอร์ต TCP ที่จองไว้ของ {name}',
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
let pendingCredentialName='';
let clientTcpEditId=null;
let freeTcpPortCount=null;
let allowedPortList='';
const tcpFormErrors=new Map();

function renderTcpError(prefix){
  const error=tcpFormErrors.get(prefix);
  const message=el(prefix+'Error');
  const parent=error?.field?el(prefix+error.field).closest('.field'):el(prefix+'Feedback');
  if(parent!==message.parentElement)parent.appendChild(message);
  const text=error?t(error.message,error.values):'';
  if(message.textContent!==text)message.textContent=text;
  for(const field of ['Mode','Count','List']){
    const input=el(prefix+field);
    if(error&&error.field===field)input.setAttribute('aria-invalid','true');
    else input.removeAttribute('aria-invalid');
  }
}

function setTcpFormError(prefix,message,field,values){
  if(message)tcpFormErrors.set(prefix,{message,field,values});
  else tcpFormErrors.delete(prefix);
  renderTcpError(prefix);
}

function reportTcpError(prefix,error){
  if(error.customPortError){
    setTcpFormError(prefix,'clientTcp_'+error.customPortError,'List',{port:error.port});
    return;
  }
  const message=clientKeyErrorMessage(error,'clientKeySaveFailed');
  let field='';
  if(message==='clientTcpInsufficient'||message==='clientTcpInvalidCount')field='Count';
  if(message==='clientTcpActive')field=el(prefix+'Mode').value==='reserved'?'Count':'Mode';
  if(Number.isInteger(error.maxTcpPortCount)){
    freeTcpPortCount=error.freeTcpPortCount;
    const locale=LOCALE_MAP[currentLang]||'en-US';
    const requested=el(prefix+'Count').valueAsNumber;
    const hint=error.requestedPortReserved?'clientTcpAlreadyAssigned':'clientTcpLimit';
    setTcpFormError(prefix,hint,'Count',{requested:requested.toLocaleString(locale),maximum:error.maxTcpPortCount.toLocaleString(locale),port:requested});
  }else setTcpFormError(prefix,message,field);
}

function updateTcpPolicyFields(prefix,disabled){
  const mode=el(prefix+'Mode');
  const reserved=mode.value==='reserved';
  mode.disabled=disabled;
  el(prefix+'CountField').hidden=!reserved;
  el(prefix+'Count').disabled=disabled||!reserved;
  const custom=mode.value==='custom';
  el(prefix+'ListField').hidden=!custom;
  el(prefix+'List').disabled=disabled||!custom;
  const hint=reserved?t('clientTcpReservedHint'):t('clientTcpDynamicHint');
  const modeHint=el(prefix+'ModeHint');
  if(custom)modeHint.textContent=allowedPortList?t('clientTcpAllowed',{ranges:allowedPortList}):'';
  else if(reserved&&Number.isInteger(freeTcpPortCount))modeHint.textContent=hint+' '+t('clientTcpPoolHint',{free:freeTcpPortCount.toLocaleString(LOCALE_MAP[currentLang]||'en-US')});
  else modeHint.textContent=hint;
  if(custom)updateSelectedCount(prefix);
  renderTcpError(prefix);
}

function listedPorts(prefix){
  const value=el(prefix+'List').value.trim();
  return value?value.split(/\s*,\s*|\s+/).map((part)=>/^\d{1,5}$/.test(part)?Number(part):NaN):[];
}
function updateSelectedCount(prefix){
  const ports=listedPorts(prefix);
  const count=new Set(ports.filter((p)=>p>=1024&&p<=65535)).size;
  el(prefix+'Selected').textContent=t('clientTcpSelected',{count});
}
function readTcpPolicy(prefix){
  const mode=el(prefix+'Mode').value;
  if(mode==='custom'){
    const ports=listedPorts(prefix);
    if(!ports.length||ports.some((p)=>!Number.isInteger(p)||p<1024||p>65535)){
      throw Object.assign(new Error('Invalid port list'),{customPortError:'invalid'});
    }
    return {tcpPorts:ports};
  }
  return {tcpPortCount:mode==='dynamic'?null:el(prefix+'Count').valueAsNumber};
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

function tcpPolicySummary(key){
  if(key.tcpPorts===undefined)return t('clientTcpStatusDynamic');
  if(!key.tcpPorts.length)return t('clientTcpStatusDisabled');
  return t(key.tcpPortMode==='custom'?'clientTcpCustomStatus':'clientTcpStatusReserved',{count:key.tcpPorts.length,ports:formatTcpPorts(key.tcpPorts)});
}

function openTcpPolicyEditor(key){
  clientTcpEditId=key.id;
  setTcpFormError('clientTcpEdit');
  el('clientTcpEditMode').value=key.tcpPortMode==='custom'?'custom':key.tcpPorts?'reserved':'dynamic';
  el('clientTcpEditCount').value=key.tcpPorts?.length??1;
  el('clientTcpEditList').value=(key.tcpPorts||[]).join(', ');
  renderClientKeys();
  el(key.tcpPortMode==='custom'?'clientTcpEditList':key.tcpPorts?'clientTcpEditCount':'clientTcpEditMode').focus();
}

function closeTcpPolicyEditor(restoreFocus=false){
  const id=clientTcpEditId;
  clientTcpEditId=null;
  setTcpFormError('clientTcpEdit');
  el('clientTcpEditForm').hidden=true;
  el('clientKeyForm').hidden=false;
  el('clientKeyIntro').hidden=false;
  if(restoreFocus&&id) el('clientTcpEdit-'+id)?.focus();
}

function clearClientKeySecret(){
  delete el('clientKeySecretPanel').dataset.keyId;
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
    const row=create('div','key-row field');
    row.dataset.clientKeyId=key.id;
    const name=create('strong','',key.name);
    name.style.overflowWrap='anywhere';
    row.appendChild(name);
    if(key.type==='device')row.appendChild(create('small','',t('clientKeyDevice')));
    row.appendChild(create('small','',t(key.revokedAt?'clientKeyRevoked':'clientKeyActive')+' · '+t('clientKeyCreated',{date:new Date(key.createdAt).toLocaleString(currentLang==='th'?'th-TH':'en-US')})));
    if(key.type!=='device'&&(!key.revokedAt||key.tcpPorts?.length)){
      const summary=create('small','',tcpPolicySummary(key));summary.dataset.tcpPolicy='';row.appendChild(summary);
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
        const button=create('button','btn danger',t(action==='revoke'?'clientKeyRevoke':'clientKeyRotate'));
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
      button.addEventListener('click',()=>changeClientKey(key.id,'release-tcp-ports'));
      actions.appendChild(button);row.appendChild(actions);
    }
    target.appendChild(row);
  });
  el('clientKeyIssue').disabled=clientKeysBusy||clientKeysLoading;
  el('clientKeyName').disabled=clientKeysBusy;
  el('clientKeyType').disabled=clientKeysBusy;
  el('clientKeyVisitorAuth').disabled=clientKeysBusy;
  el('clientKeyVisitorChoice').hidden=el('clientKeyType').value!=='device';
  el('clientKeyDeviceHint').hidden=el('clientKeyVisitorChoice').hidden;
  el('clientTcpIssue').hidden=el('clientKeyType').value==='device';
  updateTcpPolicyFields('clientTcpIssue',clientKeysBusy||el('clientTcpIssue').hidden);
  const editing=clientKeysData.find((key)=>key.id===clientTcpEditId&&!key.revokedAt);
  el('clientTcpEditForm').hidden=!editing;
  el('clientKeyForm').hidden=Boolean(editing);
  el('clientKeyIntro').hidden=Boolean(editing);
  if(editing){
    el('clientTcpEditTitle').textContent=t('clientTcpEditNamed',{name:editing.name});
    el('clientTcpEditCurrent').textContent=t('clientTcpCurrent',{policy:tcpPolicySummary(editing)});
  }
  updateTcpPolicyFields('clientTcpEdit',clientKeysBusy||!editing);
  el('clientTcpEditSave').disabled=clientKeysBusy||clientKeysLoading;
  el('clientTcpEditCancel').disabled=clientKeysBusy;
  el('clientKeysRefresh').disabled=clientKeysBusy||clientKeysLoading;
  el('clientKeyStatus').textContent=clientKeysMessage==='clientKeysReady'?'':t(clientKeysMessage);
  el('clientKeyShow').textContent=t(el('clientKeySecret').type==='password'?'showKey':'hideKey');
  el('deviceVisitorShow').textContent=t(el('deviceVisitorSecret').type==='password'?'showKey':'hideKey');
}
async function loadClientKeys(){
  if(overview?.snippets?.regionReplica)return;
  if(clientKeysLoading||clientKeysBusy)return;
  clientKeysLoading=true;clientKeysMessage='clientKeysLoading';renderClientKeys();
  try{
    const payload=await api(currentRoutes.adminApiBasePath+'/client-keys');
    freeTcpPortCount=payload.freeTcpPortCount;
    allowedPortList=payload.allowedPortList||'';
    clientKeysData=Array.isArray(payload.keys)?payload.keys:[];clientKeysLoaded=true;clientKeysMessage='clientKeysReady';
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeyLoadFailed');}
  finally{clientKeysLoading=false;renderClientKeys();}
}
function revealClientKey(result,generation){
  if(generation!==clientKeysSecretGeneration||!el('pSettings').classList.contains('active')){
    clientKeysMessage='clientKeySecretCleared';return;
  }
  clearClientKeySecret();
  el('clientKeySecretPanel').dataset.keyId=result.key.id;
  el('clientKeySecret').value=result.token;
  el('deviceVisitorSecret').value=result.visitorToken||'';el('deviceVisitorPanel').hidden=!result.visitorToken;
  el('clientKeySecretOwner').textContent=result.key.name;
  el('clientKeySecretPanel').hidden=false;
}
function credentialToDiscard(){
  return pendingCredentialName||el('clientKeySecretOwner').textContent;
}
async function issueClientKey(){
  if(clientKeysBusy||clientKeysLoading)return;
  const name=el('clientKeyName').value.trim();
  if(!name){clientKeysMessage='clientKeyNameError';renderClientKeys();el('clientKeyName').focus();return;}
  const type=el('clientKeyType').value;
  const visitorAuth=el('clientKeyVisitorAuth').checked;
  if(!el('clientKeySecretPanel').hidden&&!await confirmAction('discard',el('clientKeySecretOwner').textContent,currentLang))return;
  if(type==='device'&&!visitorAuth&&!await confirmAction('publicDevice',name,currentLang))return;
  setTcpFormError('clientTcpIssue');
  const generation=clientKeysSecretGeneration;
  pendingCredentialName=name;clientKeysBusy=true;clientKeysMessage='clientKeyCreating';renderClientKeys();
  try{
    const fields=type==='device'?{visitorAuth}:readTcpPolicy('clientTcpIssue');
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys',{method:'POST',body:JSON.stringify({name,type,...fields})});
    freeTcpPortCount=result.freeTcpPortCount;
    clientKeysData.push(result.key);clientKeysLoaded=true;el('clientKeyName').value='';clientKeysMessage='clientKeyIssued';
    el('clientTcpIssueMode').value='dynamic';el('clientTcpIssueCount').value='1';
    el('clientTcpIssueList').value='';
    revealClientKey(result,generation);
  }catch(error){
    clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');
    if(error.customPortError||clientKeysMessage.startsWith('clientTcp')){
      reportTcpError('clientTcpIssue',error);
      clientKeysMessage='';
    }
  }finally{
    pendingCredentialName='';
    clientKeysBusy=false;renderClientKeys();
    const field=tcpFormErrors.get('clientTcpIssue')?.field;
    if(field&&el('pSettings').classList.contains('active'))el('clientTcpIssue'+field).focus();
  }
}

async function saveTcpPolicy(){
  if(clientKeysBusy||clientKeysLoading||!clientTcpEditId)return;
  const id=clientTcpEditId;
  setTcpFormError('clientTcpEdit');
  clientKeysBusy=true;clientKeysMessage='';renderClientKeys();
  el('clientTcpEditSave').textContent=t('clientTcpSaving');
  try{
    const policy=readTcpPolicy('clientTcpEdit');
    const key=clientKeysData.find((entry)=>entry.id===id);
    if(!key)return;
    const previous=key.tcpPorts||[];
    const retained=new Set(policy.tcpPorts||[]);
    const removed=policy.tcpPorts ? previous.filter((port)=>!retained.has(port))
      : policy.tcpPortCount===null ? previous : [];
    const shrinking=Number.isInteger(policy.tcpPortCount)&&policy.tcpPortCount<previous.length;
    const disabling=policy.tcpPortCount===0&&key.tcpPorts?.length!==0;
    const limiting=key.tcpPorts===undefined&&policy.tcpPortCount!==null;
    if(removed.length||shrinking||disabling||limiting){
      let detail=disabling?(currentLang==='th'?'คีย์นี้จะเปิด TCP tunnel ใหม่ไม่ได้':'This key will no longer be able to open TCP tunnels.'): '';
      if(removed.length)detail+=' '+(currentLang==='th'?'พอร์ตที่จะคืน ':'Ports to release: ')+formatTcpPorts(removed);
      else if(shrinking)detail+=' '+(currentLang==='th'?'จำนวนพอร์ตที่จะคืน ':'Reservations to release: ')+(previous.length-policy.tcpPortCount);
      else if(limiting&&!disabling)detail=(currentLang==='th'?'พอร์ตที่ใช้ได้หลังยืนยัน ':'Available after confirmation: ')+(policy.tcpPorts?formatTcpPorts(policy.tcpPorts):t('clientTcpSelected',{count:policy.tcpPortCount}));
      if(!await confirmAction('tcp',key.name,currentLang,detail))return;
    }
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/tcp-ports',
      {method:'POST',body:JSON.stringify(policy)});
    freeTcpPortCount=result.freeTcpPortCount;
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);clientKeysMessage='clientTcpSaved';
    closeTcpPolicyEditor();
  }catch(error){
    if(clientTcpEditId===id)reportTcpError('clientTcpEdit',error);
  }
  finally{
    clientKeysBusy=false;renderClientKeys();
    el('clientTcpEditSave').textContent=t('clientTcpSave');
    if(el('pSettings').classList.contains('active')){
      if(clientTcpEditId===id)el('clientTcpEdit'+(tcpFormErrors.get('clientTcpEdit')?.field||'Save')).focus();
      else el('clientTcpEdit-'+id)?.focus();
    }
  }
}
async function changeClientKey(id,action){
  if(clientKeysBusy||clientKeysLoading)return;
  const releasing=action==='release-tcp-ports';
  const key=clientKeysData.find((entry)=>entry.id===id);
  if(!key)return;
  const confirmKind=releasing?'release':action==='rotate'&&key.type==='device'?'rotateDevice':action;
  const panel=el('clientKeySecretPanel');
  let detail=releasing?formatTcpPorts(key.tcpPorts||[]):'';
  if(action==='rotate'&&!panel.hidden&&panel.dataset.keyId!==id){
    const owner=el('clientKeySecretOwner').textContent;
    detail=currentLang==='th'?'คัดลอกรหัสของ '+owner+' ก่อนยืนยัน รหัสใหม่จะแสดงแทนที่':'Copy the displayed credentials for '+owner+' first. The new key will replace them on screen.';
  }
  if(!await confirmAction(confirmKind,key.name,currentLang,detail))return;
  const generation=clientKeysSecretGeneration;
  if(action==='rotate')pendingCredentialName=key.name;
  clientKeysBusy=true;clientKeysMessage=releasing?'clientTcpReleasing':action==='rotate'?'clientKeyRotating':'clientKeyRevoking';renderClientKeys();
  try{
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/'+action,{method:'POST',body:'{}'});
    if(releasing)freeTcpPortCount=result.freeTcpPortCount;
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);
    clientKeysMessage=releasing?'clientTcpReleased':action==='rotate'?'clientKeyRotated':'clientKeyRevokedDone';
    if(action==='rotate')revealClientKey(result,generation);
    if(action==='revoke'&&panel.dataset.keyId===id)clearClientKeySecret();
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{pendingCredentialName='';clientKeysBusy=false;renderClientKeys();}
}
async function changeDeviceVisitorAuth(id,enabled){
  if(clientKeysBusy||clientKeysLoading)return;
  const key=clientKeysData.find((entry)=>entry.id===id);
  if(!key)return;
  renderClientKeys();
  if(!await confirmAction(enabled?'privateDevice':'publicDevice',key.name,currentLang))return;
  clientKeysBusy=true;clientKeysMessage='deviceVisitorSaving';renderClientKeys();
  try{
    const result=await api(currentRoutes.adminApiBasePath+'/client-keys/'+encodeURIComponent(id)+'/visitor-auth',{method:'POST',body:JSON.stringify({enabled})});
    clientKeysData=clientKeysData.map((key)=>key.id===id?result.key:key);clientKeysMessage='deviceVisitorSaved';
  }catch(error){clientKeysMessage=clientKeyErrorMessage(error,'clientKeySaveFailed');}
  finally{clientKeysBusy=false;renderClientKeys();}
}
el('clientKeyForm').addEventListener('submit',(event)=>{event.preventDefault();issueClientKey();});
el('clientKeyType').addEventListener('change',()=>{setTcpFormError('clientTcpIssue');renderClientKeys();});
for(const prefix of ['clientTcpIssue','clientTcpEdit']){
  el(prefix+'Mode').addEventListener('change',()=>{setTcpFormError(prefix);updateTcpPolicyFields(prefix,clientKeysBusy);});
  el(prefix+'Count').addEventListener('input',()=>setTcpFormError(prefix));
  el(prefix+'Count').addEventListener('invalid',()=>setTcpFormError(prefix,'clientTcpInvalidCount','Count'));
  el(prefix+'List').addEventListener('input',()=>{setTcpFormError(prefix);updateSelectedCount(prefix);});
  el(prefix+'List').addEventListener('invalid',()=>setTcpFormError(prefix,'clientTcp_invalid','List'));
}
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
el('clientKeyDismiss').addEventListener('click',async()=>{
  if(!await confirmAction('discard',el('clientKeySecretOwner').textContent,currentLang))return;
  clearClientKeySecret();el('clientKeyName').focus();
});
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
switchTab=async function(name){
  const owner=credentialToDiscard();
  if(name!=='settings'&&owner&&!await confirmAction('discard',owner,currentLang))return;
  if(name!=='settings'){clearClientKeySecret();closeTcpPolicyEditor();}
  clientKeysPreviousSwitchTab(name);
  if(name==='settings')loadClientKeys();
};
const clientKeysPreviousRenderSettings=renderSettings;
renderSettings=function(){clientKeysPreviousRenderSettings();renderClientKeys();};
window.addEventListener('pagehide',()=>clearClientKeySecret());
document.querySelector('.logout').addEventListener('click',async(event)=>{
  const owner=credentialToDiscard();
  if(!owner)return;
  event.preventDefault();
  const url=event.currentTarget.href;
  if(await confirmAction('discard',owner,currentLang))location.assign(url);
});
`;

module.exports = { clientKeysPanel, clientKeysBehavior, clientKeysStyles };
