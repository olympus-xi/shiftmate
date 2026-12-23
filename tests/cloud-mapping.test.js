'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toRows, fromRows } = require('../cloud.js');

test('toRows แปลงฟิลด์ camelCase ของ state เป็นคอลัมน์ snake_case ของ SQL', () => {
  const rows = toRows({
    employees: [{ id: 'e1', code: 'E1', fullname: 'สมชาย', position: 'พนักงาน', phone: '081' }],
    shifts: [{
      id: 's1', code: 'N', name: 'ดึก', startTime: '22:00', endTime: '07:00',
      color: '#8e44ad', overnight: true, otUntil: '10:00', isOff: false, active: true
    }],
    schedule: { '2026-12-23': { e1: { shiftId: 's1', ot: true } } },
    ownerId: 'e1'
  });

  assert.deepEqual(rows.employees, [
    { id: 'e1', code: 'E1', fullname: 'สมชาย', position: 'พนักงาน', phone: '081' }
  ]);
  assert.deepEqual(rows.shifts, [{
    id: 's1', code: 'N', name: 'ดึก', start_time: '22:00', end_time: '07:00',
    color: '#8e44ad', overnight: true, ot_until: '10:00', is_off: false, active: true
  }]);
  assert.deepEqual(rows.schedule, [
    { date: '2026-12-23', emp_id: 'e1', shift_id: 's1', ot: true }
  ]);
  assert.equal(rows.ownerId, 'e1');
});

test('toRows จัดการค่า falsy/null ของ overnight, otUntil, isOff, active และ schedule ว่าง', () => {
  const rows = toRows({
    employees: [],
    shifts: [{
      id: 's2', code: 'OFF', name: 'หยุด', startTime: '', endTime: '',
      color: '#95a5a6', overnight: false, otUntil: null, isOff: true, active: false
    }],
    schedule: {},
    ownerId: ''
  });

  assert.equal(rows.shifts[0].start_time, '');
  assert.equal(rows.shifts[0].ot_until, null);
  assert.equal(rows.shifts[0].overnight, false);
  assert.equal(rows.shifts[0].is_off, true);
  assert.equal(rows.shifts[0].active, false);
  assert.deepEqual(rows.schedule, []);
});

test('fromRows แปลงกลับเป็น nested schedule สำหรับ 2 วัน × 2 พนักงานโดยไม่ทับกัน', () => {
  const snap = fromRows({
    employees: [
      { id: 'e1', code: 'E1', fullname: 'สมชาย', position: 'พนักงาน', phone: '081', owner_id: 'uid' },
      { id: 'e2', code: 'E2', fullname: 'สมหญิง', position: 'พนักงาน', phone: '082', owner_id: 'uid' }
    ],
    shifts: [{
      id: 's1', code: 'M', name: 'เช้า', start_time: '07:00', end_time: '16:00',
      color: '#f39c12', overnight: false, ot_until: null, is_off: false, active: true, owner_id: 'uid'
    }],
    schedule: {
      '2026-12-23': {
        e1: { shiftId: 's1', ot: true },
        e2: { shiftId: 's1', ot: false }
      },
      '2026-12-24': {
        e1: { shiftId: 's1', ot: false },
        e2: { shiftId: 's1', ot: true }
      }
    },
    ownerId: 'e1',
    updatedAt: '2026-12-23T00:00:00Z'
  });

  assert.equal(snap.employees.length, 2);
  assert.equal(snap.employees[0].owner_id, undefined);
  assert.deepEqual(snap.shifts[0], {
    id: 's1', code: 'M', name: 'เช้า', startTime: '07:00', endTime: '16:00',
    color: '#f39c12', overnight: false, otUntil: null, isOff: false, active: true
  });
  assert.deepEqual(snap.schedule, {
    '2026-12-23': {
      e1: { shiftId: 's1', ot: true },
      e2: { shiftId: 's1', ot: false }
    },
    '2026-12-24': {
      e1: { shiftId: 's1', ot: false },
      e2: { shiftId: 's1', ot: true }
    }
  });
  assert.equal(snap.ownerId, 'e1');
  assert.equal(snap.updatedAt, '2026-12-23T00:00:00Z');
});

test('fromRows คืน null เมื่อไม่มีข้อมูลในระบบเลย', () => {
  assert.equal(fromRows(null), null);
  assert.equal(fromRows({ employees: [], shifts: [], schedule: {}, ownerId: '' }), null);
});
