'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html');
const css = read('style.css');
const app = read('app.js');

test('มีหน้าล็อกอินและปุ่มออกจากระบบในหน้าตั้งค่าภาษาไทย', () => {
  for (const id of ['loginOverlay', 'loginEmail', 'loginPassword', 'loginSubmit', 'loginError', 'signOutBtn', 'syncStatus']) {
    assert.ok(html.includes('id="' + id + '"'), 'ไม่พบ #' + id);
  }
  assert.match(html, /เข้าสู่ระบบ/);
  assert.match(html, /อีเมล/);
  assert.match(html, /รหัสผ่าน/);
  assert.match(html, /ออกจากระบบ/);
  assert.ok(css.includes('#loginOverlay') || css.includes('.login-overlay'), 'ต้องมีสไตล์หน้าล็อกอิน');
});

test('โหลดสคริปต์ตามลำดับ config.js → cloud.js → app.js', () => {
  const iConfig = html.indexOf('src="config.js"');
  const iCloud = html.indexOf('src="cloud.js"');
  const iApp = html.indexOf('src="app.js"');
  assert.ok(iConfig > -1 && iCloud > iConfig && iApp > iCloud, 'ลำดับสคริปต์ไม่ถูกต้อง');
});

test('ไม่ฝัง service_role key หรือรหัสผ่านในไฟล์หน้าเว็บ', () => {
  for (const content of [html, css, app]) {
    assert.doesNotMatch(content, /service_role|sb_secret_/i);
  }
});

test('init() ตรวจสถานะล็อกอินกับ ShiftMateCloud ก่อนเริ่มแอป', () => {
  assert.match(app, /function init\(\)[\s\S]*?ShiftMateCloud\.isSignedIn\(\)/);
});
