'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function makeElement() {
  return {
    textContent: '', hidden: false, disabled: false, value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, focus() {}
  };
}

function loadApp(cloud, initialStore) {
  const store = new Map(Object.entries(initialStore || {}));
  const elements = new Map();
  const sandbox = {
    console, setTimeout, clearTimeout, Date, Math, JSON, Object,
    Array, String, Number, Boolean, RegExp, Error, Promise,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    ShiftMateCloud: cloud,
    document: {
      addEventListener() {},
      querySelector(sel) {
        if (!elements.has(sel)) elements.set(sel, makeElement());
        return elements.get(sel);
      },
      querySelectorAll() { return []; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(
    APP_SRC + '\n;globalThis.__app = { loadAll, saveAll, migrateLocalToCloud, getSyncChain: () => syncChain, state };',
    sandbox
  );
  return { app: sandbox.__app, store, elements };
}

const localEmp = [{ id: 'local_e', code: 'L1', fullname: 'เครื่องนี้', position: '', phone: '' }];
const cloudEmp = [{ id: 'cloud_e', code: 'C1', fullname: 'ออนไลน์', position: '', phone: '' }];

test('loadAll ใช้ snapshot จาก cloud ทับข้อมูลในเครื่องและตั้ง needsMigration=false', async () => {
  const cloud = {
    isSignedIn: () => true,
    loadSnapshot: async () => ({
      employees: cloudEmp, shifts: [], schedule: {}, ownerId: 'cloud_e'
    })
  };
  const { app, store } = loadApp(cloud, { wk_employees: JSON.stringify(localEmp), wk_shifts: '[]' });

  await app.loadAll();

  assert.equal(app.state.employees[0].id, 'cloud_e');
  assert.equal(app.state.ownerId, 'cloud_e');
  assert.equal(app.state.needsMigration, false);
  assert.equal(JSON.parse(store.get('wk_employees'))[0].id, 'cloud_e');
});

test('loadAll เมื่อ cloud ว่างให้คงข้อมูล local และตั้ง needsMigration=true', async () => {
  const cloud = { isSignedIn: () => true, loadSnapshot: async () => null };
  const { app } = loadApp(cloud, { wk_employees: JSON.stringify(localEmp), wk_shifts: '[]' });

  await app.loadAll();

  assert.equal(app.state.employees[0].id, 'local_e');
  assert.equal(app.state.needsMigration, true);
});

test('loadAll เมื่อเครื่องใหม่และ cloud ว่างไม่ตั้ง needsMigration', async () => {
  const cloud = { isSignedIn: () => true, loadSnapshot: async () => null };
  const { app } = loadApp(cloud, {});

  await app.loadAll();

  assert.equal(app.state.needsMigration, false);
});

test('saveAll ส่ง state ปัจจุบันขึ้น cloud และอัปเดตแคช local', async () => {
  const saved = [];
  const cloud = {
    isSignedIn: () => true,
    saveSnapshot: async (snap) => { saved.push(snap); return snap; }
  };
  const { app, store } = loadApp(cloud, {});
  app.state.employees = localEmp;
  app.state.ownerId = 'local_e';

  app.saveAll();
  await app.getSyncChain();

  assert.equal(saved.length, 1);
  assert.equal(saved[0].employees[0].id, 'local_e');
  assert.equal(saved[0].ownerId, 'local_e');
  assert.equal(JSON.parse(store.get('wk_employees'))[0].id, 'local_e');
});

test('saveSnapshot reject ไม่ทำให้ saveAll throw และยังคงแคช local ไว้', async () => {
  const cloud = {
    isSignedIn: () => true,
    saveSnapshot: async () => { throw new Error('เชื่อมต่ออินเทอร์เน็ตไม่สำเร็จ'); }
  };
  const { app, store } = loadApp(cloud, {});
  app.state.employees = localEmp;

  assert.doesNotThrow(() => app.saveAll());
  await app.getSyncChain();

  assert.equal(JSON.parse(store.get('wk_employees'))[0].id, 'local_e');
});

test('saveAll ที่เรียกซ้อนกันใช้คิวไม่ให้ saveSnapshot ทำงานพร้อมกัน', async () => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  let release;
  const cloud = {
    isSignedIn: () => true,
    saveSnapshot: () => new Promise((resolve) => {
      active++;
      maxActive = Math.max(maxActive, active);
      calls++;
      release = () => { active--; resolve({}); };
    })
  };
  const { app } = loadApp(cloud, {});

  app.saveAll();
  app.saveAll();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
  release();
  await app.getSyncChain();
  assert.equal(maxActive, 1);
});
