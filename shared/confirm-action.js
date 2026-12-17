'use strict';

// Loaded locally by the dashboard and the desktop renderer. Only static labels
// go into SweetAlert's HTML-capable button options. Names are always plain text.
(() => {
  const actions = {
    region: ['Remove server', 'นำเซิร์ฟเวอร์ออก', 'This stops key sync. Remove its IP from the shared DNS records and stop the server too.', 'ระบบจะหยุดซิงก์คีย์ ให้นำ IP ออกจาก DNS ที่ใช้ร่วมกันและหยุดเซิร์ฟเวอร์ด้วย'],
    rotate: ['Rotate key', 'เปลี่ยนคีย์', 'The current key stops working immediately. Connected apps disconnect and need the replacement key.', 'คีย์เดิมจะใช้ไม่ได้ทันที แอปที่เชื่อมอยู่จะหลุดและต้องใส่คีย์ใหม่'],
    rotateDevice: ['Rotate device credentials', 'เปลี่ยนรหัสอุปกรณ์', 'The device disconnects. Both its connection key and visitor password are replaced.', 'อุปกรณ์จะหลุด ทั้งคีย์เชื่อมต่อและรหัสผ่านผู้เข้าชมจะถูกเปลี่ยน'],
    revoke: ['Revoke key', 'เพิกถอนคีย์', 'All apps using this key disconnect. Revocation is permanent.', 'ทุกแอปที่ใช้คีย์นี้จะหลุด การเพิกถอนมีผลถาวร'],
    release: ['Release TCP ports', 'คืนพอร์ต TCP', 'Other keys can take the released ports and serve traffic at those addresses.', 'คีย์อื่นอาจรับพอร์ตที่คืนและให้บริการแทนที่อยู่เดิม'],
    tcp: ['Change TCP allocation', 'เปลี่ยนการจัดสรร TCP', 'This changes which public TCP ports the key can use.', 'การตั้งค่านี้จะเปลี่ยนพอร์ต TCP สาธารณะที่คีย์ใช้ได้'],
    privateDevice: ['Require visitor password', 'เปิดใช้รหัสผ่านผู้เข้าชม', 'Visitors will need the device visitor password to open its address.', 'ผู้เข้าชมจะต้องมีรหัสผ่านผู้เข้าชมของอุปกรณ์เพื่อเปิดที่อยู่นี้'],
    publicDevice: ['Disable visitor password', 'เปิดให้เข้าชมโดยไม่ถามรหัสผ่าน', 'The tunnel will forward visitors without checking a visitor password. Access then depends on the device firmware.', 'ทุกคนที่มี URL จะเข้าถึงอุปกรณ์ผ่าน tunnel ได้ การตรวจสิทธิ์จะขึ้นอยู่กับเฟิร์มแวร์'],
    password: ['Change administrator password', 'เปลี่ยนรหัสผ่านแอดมิน', 'Other administrator sessions will be signed out. Use the new password for future sign-ins.', 'แอดมินในเซสชันอื่นจะออกจากระบบ การเข้าสู่ระบบครั้งถัดไปต้องใช้รหัสผ่านใหม่'],
    settings: ['Apply server changes', 'เปลี่ยนค่าเซิร์ฟเวอร์', 'These changes affect existing access or published routes.', 'การเปลี่ยนแปลงนี้มีผลต่อการเข้าถึงหรือเส้นทางที่เปิดใช้งานอยู่'],
    discard: ['Clear new credentials', 'ล้างรหัสที่เพิ่งสร้าง', 'These credentials are shown only once. To keep them, cancel and copy the key as soon as it appears.', 'ระบบจะแสดงรหัสชุดนี้เพียงครั้งเดียว หากต้องการเก็บรหัส ให้กดยกเลิกแล้วคัดลอกเมื่อรหัสปรากฏ'],
    stop: ['Stop sharing', 'หยุดแชร์', 'Active connections to this service will close.', 'การเชื่อมต่อที่กำลังใช้บริการนี้จะถูกตัด'],
    quit: ['Quit PrivateTunnel', 'ออกจาก PrivateTunnel', 'Quitting will interrupt sharing managed by this app. Close the window to keep sharing in the background.', 'การออกจากแอปจะหยุด tunnel ที่แอปกำลังรัน หากต้องการแชร์ต่อในพื้นหลังให้ปิดเฉพาะหน้าต่าง'],
    delete: ['Delete service', 'ลบบริการ', 'Sharing stops and the saved service and its boot configuration are removed.', 'การแชร์จะหยุด รายการบริการและการตั้งค่าเริ่มตอนบูตของบริการนี้จะถูกลบ'],
    bootOn: ['Enable sharing at boot', 'เปิดแชร์ตอนบูต', 'Current app connections will close during setup. The service can share before sign-in using a separate saved credential.', 'การเชื่อมต่อที่แอปรันอยู่จะถูกตัดระหว่างติดตั้ง จากนั้นเครื่องจะเริ่มแชร์ได้ก่อนล็อกอินด้วยคีย์ที่เก็บแยกไว้'],
    bootOff: ['Remove boot startup', 'ปิดแชร์ตอนบูต', 'The startup worker stops and this service will no longer start at boot.', 'ตัวทำงานตอนบูตจะหยุด และบริการนี้จะไม่เริ่มเองตอนบูตครั้งถัดไป'],
    profile: ['Change connection profile', 'เปลี่ยนโปรไฟล์เชื่อมต่อ', 'Future connections use the new server or key. Installed boot workers use their own saved settings.', 'การเชื่อมต่อครั้งถัดไปจะใช้เซิร์ฟเวอร์หรือคีย์ใหม่ งานที่ติดตั้งให้เริ่มตอนบูตมีค่าที่บันทึกไว้แยกกัน'],
  };
  let pending = false;
  window.confirmAction = async (action, target, lang, detail = '') => {
    if (pending || !actions[action] || !target) return false;
    pending = true;
    const th = lang === 'th';
    const label = actions[action][th ? 1 : 0];
    try {
      const result = await Swal.fire({
        target: document.querySelector('dialog:modal') || document.body,
        theme: 'dark', icon: 'warning', titleText: label, text: [actions[action][th ? 3 : 2], detail].filter(Boolean).join(' '),
        input: 'text', inputAutoTrim: false, inputLabel: th ? 'พิมพ์ “' + target + '” เพื่อยืนยัน' : 'Type “' + target + '” to confirm',
        inputAttributes: { autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' },
        showCancelButton: true, cancelButtonText: th ? 'ยกเลิก' : 'Cancel', confirmButtonText: label,
        confirmButtonColor: '#a62832', reverseButtons: true, allowOutsideClick: false, animation: false,
        willOpen() {
          const input = Swal.getInput();
          const button = Swal.getConfirmButton();
          button.disabled = true;
          input.addEventListener('input', () => { button.disabled = input.value !== target; });
        },
        preConfirm: (value) => value === target,
      });
      return result.isConfirmed && result.value === true;
    } finally { pending = false; }
  };
})();
