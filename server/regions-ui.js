'use strict';

const regionPanel = `
<section class="box" aria-labelledby="regionsTitle">
  <h2 id="regionsTitle" data-i18n="regionsTitle">Regional servers</h2>
  <p class="settings-form-note" id="regionsHelp"></p>
  <form id="regionForm" class="key-form" hidden>
    <div class="field"><label for="regionName" data-i18n="regionName">New publish domain</label>
    <input id="regionName" placeholder="sg.example.com" maxlength="100" required autocomplete="off" spellcheck="false"></div>
    <button class="btn primary" data-i18n="regionAdd" id="regionAdd">Add server</button>
  </form>
  <div class="field" id="regionIssued" hidden>
    <label for="regionCode" data-i18n="regionSecret">Save this code now. Use it with npm run setup -- --join on the new server.</label>
    <input type="password" readonly autocomplete="off" id="regionCode">
    <div class="actions"><button class="btn secondary" type="button" id="regionCopy" data-i18n="regionCopy">Copy code</button>
    <button class="btn secondary" type="button" id="regionClear" data-i18n="regionClear">Clear</button></div>
  </div>
  <div id="regionList"></div>
  <div class="actions"><button class="btn secondary" type="button" id="regionRefresh" data-i18n="regionRefresh">Refresh</button>
    <span role="status" id="regionStatus"></span></div>
</section>`;

const regionBehavior = `
Object.assign(I18N.en,{regionsTitle:'Regional servers',regionName:'New publish domain',regionAdd:'Add server',
  regionHelp:'Add trusted servers only. They receive desktop key hashes and port reservations. Each server needs DNS and TLS.',
  regionReplica:'Manage client keys on the primary server.',regionSecret:'Save this code now. Use it with npm run setup -- --join on the new server.',
  regionCopy:'Copy code',regionClear:'Clear',regionRefresh:'Refresh',regionRemove:'Remove',regionSynced:'Last sync',regionPending:'Waiting for sync',regionStale:'Sync expired'});
Object.assign(I18N.th,{regionsTitle:'เซิร์ฟเวอร์หลายภูมิภาค',regionName:'โดเมนสำหรับแชร์ของเครื่องใหม่',regionAdd:'เพิ่มเซิร์ฟเวอร์',
  regionHelp:'เพิ่มเฉพาะเครื่องที่เชื่อถือได้ เครื่องรองจะได้รับแฮชคีย์สำหรับ Desktop และ CLI กับรายการพอร์ตที่จอง แต่ละเครื่องต้องมี DNS และ TLS',
  regionReplica:'จัดการคีย์ไคลเอนต์ที่เครื่องหลัก',regionSecret:'เก็บรหัสนี้ทันที ใช้กับ npm run setup -- --join บนเครื่องใหม่',
  regionCopy:'คัดลอกรหัส',regionClear:'ล้างรหัส',regionRefresh:'รีเฟรช',regionRemove:'นำออก',regionSynced:'ซิงก์ล่าสุด',regionPending:'รอซิงก์',regionStale:'ข้อมูลหมดอายุ'});
const regionApi=()=>currentRoutes.adminApiBasePath+'/regions';
let regionGeneration=0;
function clearRegionCode(){
  regionGeneration++;
  el('regionCode').value='';
  el('regionIssued').hidden=true;
  el('regionAdd').disabled=false;
  el('regionStatus').textContent='';
}
function capacityText(c){
  const status=currentLang==='th'?(c.accepting?'รับงานใหม่':'พักรับงาน'):(c.accepting?'Accepting connections':'Admission paused');
  const free=currentLang==='th'?'พื้นที่ว่าง':'Free disk';
  return status+' · '+free+' '+(c.availableMiB??'?')+' MiB (min '+c.minFreeMiB+') · TCP '+c.tcp+' · P'+c.priority+' · max '+c.limit;
}
async function refreshRegions(){
  try{
    const data=await api(regionApi());
    const list=el('regionList');
    list.replaceChildren();
    if(data.capacity)list.append(create('p','settings-form-note',capacityText(data.capacity)));
    if(data.role==='replica'){
      list.append(create('p','settings-form-note', (data.ready?t('regionSynced'):t('regionStale'))+' · '+fmtTime(data.lastSync)));
      return;
    }
    for(const peer of data.peers){
      const row=create('div','key-row');
      const remove=create('button','btn secondary',t('regionRemove'));
      remove.type='button';
      remove.onclick=async()=>{
        if(!await confirmAction('region',peer.name,currentLang))return;
        try{
          await api(regionApi(),{method:'POST',body:JSON.stringify({action:'revoke',id:peer.id})});
          clearRegionCode();
          await refreshRegions();
        }catch(error){setText('regionStatus',error.message);}
      };
      row.append(create('strong','',peer.name),create('p','settings-form-note',peer.lastSync?t('regionSynced')+' · '+fmtTime(peer.lastSync):t('regionPending')));
      if(peer.capacity)row.append(create('p','settings-form-note',capacityText(peer.capacity)));
      row.append(remove);
      list.append(row);
    }
  }catch(error){setText('regionStatus',error.message);}
}
el('regionForm').onsubmit=async event=>{
  event.preventDefault();
  if(el('regionAdd').disabled)return;
  const generation=regionGeneration;
  el('regionAdd').disabled=true;
  try{
    const name=el('regionName').value.trim().toLowerCase();
    const result=await api(regionApi(),{method:'POST',body:JSON.stringify({action:'issue',name})});
    if(generation!==regionGeneration)return;
    el('regionCode').value=result.join;
    el('regionIssued').hidden=false;
    el('regionName').value='';
    el('regionStatus').textContent='';
    await refreshRegions();
  }catch(error){setText('regionStatus',error.message);el('regionAdd').disabled=false;}
};
el('regionRefresh').onclick=refreshRegions;
el('regionClear').onclick=clearRegionCode;
el('regionCopy').onclick=async()=>{
  try{await navigator.clipboard.writeText(el('regionCode').value);setText('regionStatus',t('clientKeyCopied'));}
  catch{el('regionCode').select();setText('regionStatus',t('clientKeyCopyFailed'));}
};
const beforeRegionSettings=renderSettings;
renderSettings=function(){
  beforeRegionSettings();
  const replica=overview.snippets.regionReplica;
  el('clientKeysHeading').closest('section').hidden=replica;
  el('regionForm').hidden=replica;
  setText('regionsHelp',t(replica?'regionReplica':'regionHelp'));
};
const beforeRegionTab=switchTab;
switchTab=async function(name){
  await beforeRegionTab(name);
  if(name==='settings')await refreshRegions();
  else if(!el('pSettings').classList.contains('active'))clearRegionCode();
};
window.addEventListener('pagehide',clearRegionCode);
`;

module.exports = { regionPanel, regionBehavior };
