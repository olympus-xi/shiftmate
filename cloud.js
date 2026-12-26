/* =====================================================================
 * cloud.js — เชื่อม ShiftMate กับ Supabase (Auth + PostgREST RPC)
 * ไม่มี dependency ภายนอก ใช้ fetch ของเบราว์เซอร์โดยตรง
 * ===================================================================== */
(function (root) {
  'use strict';

  // แปลง state ของแอป → ข้อมูลสำหรับ shiftmate_save_snapshot
  function toRows(snapshot) {
    const src = snapshot || {};
    const employees = (src.employees || []).map(function (e) {
      return {
        id: String(e.id || ''),
        code: e.code || '',
        fullname: e.fullname || '',
        position: e.position || '',
        phone: e.phone || ''
      };
    });

    const shifts = (src.shifts || []).map(function (s) {
      return {
        id: String(s.id || ''),
        code: s.code || '',
        name: s.name || '',
        start_time: s.startTime || s.start_time || '',
        end_time: s.endTime || s.end_time || '',
        color: s.color || '#3498db',
        overnight: Boolean(s.overnight),
        ot_until: s.otUntil || s.ot_until || null,
        is_off: Boolean(s.isOff || s.is_off),
        active: s.active !== false
      };
    });

    const schedule = [];
    const rawSchedule = src.schedule || {};
    Object.keys(rawSchedule).forEach(function (date) {
      const byEmp = rawSchedule[date] || {};
      Object.keys(byEmp).forEach(function (empId) {
        const item = byEmp[empId] || {};
        schedule.push({
          date: date,
          emp_id: empId,
          shift_id: item.shiftId || item.shift_id || '',
          ot: Boolean(item.ot)
        });
      });
    });

    return {
      employees: employees,
      shifts: shifts,
      schedule: schedule,
      ownerId: src.ownerId || ''
    };
  }

  // แปลงผลลัพธ์ของ shiftmate_load_snapshot → state ของแอป
  function fromRows(rows) {
    if (!rows) return null;
    const employees = Array.isArray(rows.employees) ? rows.employees : [];
    const shifts = Array.isArray(rows.shifts) ? rows.shifts : [];
    const schedule = rows.schedule && typeof rows.schedule === 'object' ? rows.schedule : {};

    if (employees.length === 0 && shifts.length === 0 && Object.keys(schedule).length === 0) {
      return null;
    }

    return {
      employees: employees.map(function (e) {
        return {
          id: String(e.id || ''),
          code: e.code || '',
          fullname: e.fullname || '',
          position: e.position || '',
          phone: e.phone || ''
        };
      }),
      shifts: shifts.map(function (s) {
        return {
          id: String(s.id || ''),
          code: s.code || '',
          name: s.name || '',
          startTime: s.startTime || s.start_time || '',
          endTime: s.endTime || s.end_time || '',
          color: s.color || '#3498db',
          overnight: Boolean(s.overnight),
          otUntil: s.otUntil || s.ot_until || null,
          isOff: Boolean(s.isOff || s.is_off),
          active: s.active !== false
        };
      }),
      schedule: schedule,
      ownerId: rows.ownerId || rows.ownerid || '',
      updatedAt: rows.updatedAt || rows.updatedat || null
    };
  }

  const SESSION_KEY = 'wk_supabase_session';

  function getConfig() {
    const cfg = root.SHIFTMATE_CONFIG;
    if (!cfg || !cfg.supabaseUrl || !cfg.supabasePublishableKey) {
      throw new Error('ไม่พบการตั้งค่าการเชื่อมต่อฐานข้อมูล');
    }
    return {
      url: String(cfg.supabaseUrl).replace(/\/+$/, ''),
      key: cfg.supabasePublishableKey
    };
  }

  function readSession() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      return s && s.access_token ? s : null;
    } catch (err) {
      return null;
    }
  }

  function writeSession(session) {
    try {
      if (session) root.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else root.localStorage.removeItem(SESSION_KEY);
    } catch (err) {
      throw new Error('บันทึกข้อมูลการล็อกอินไม่สำเร็จ (พื้นที่เก็บข้อมูลถูกปิดใช้งาน)');
    }
  }

  function normalizeAuth(data) {
    const now = Math.floor(Date.now() / 1000);
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || '',
      expires_at: typeof data.expires_at === 'number'
        ? data.expires_at
        : now + (typeof data.expires_in === 'number' ? data.expires_in : 3600)
    };
  }

  async function apiFetch(path, body, token) {
    const cfg = getConfig();
    const headers = {
      apikey: cfg.key,
      'Content-Type': 'application/json'
    };
    if (token) headers.Authorization = 'Bearer ' + token;

    let res;
    try {
      res = await root.fetch(cfg.url + path, {
        method: 'POST',
        headers: headers,
        body: typeof body === 'string' ? body : JSON.stringify(body)
      });
    } catch (err) {
      throw new Error('เชื่อมต่ออินเทอร์เน็ตไม่สำเร็จ กรุณาลองใหม่');
    }

    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      const authCode = data && (data.error_code || data.error || '');
      const authText = data && (data.msg || data.message || '');
      // GoTrue ตอบ 400 เมื่อ refresh token หมดอายุ/ไม่ถูกต้อง ไม่ใช่ 401
      const isAuthFailure = res.status === 401 || res.status === 403 ||
        (path.indexOf('/auth/v1/') === 0 && (res.status === 400 || res.status === 422) &&
          (authCode === 'validation_failed' || authCode === 'invalid_grant' ||
           authCode === 'refresh_token_not_found' || /refresh token|jwt/i.test(authText)));
      if (isAuthFailure) {
        const err = new Error('เข้าสู่ระบบไม่สำเร็จ กรุณาล็อกอินใหม่');
        err.isAuthError = true;
        throw err;
      }
      const detail = data && (data.message || data.msg);
      throw new Error('เชื่อมต่อฐานข้อมูลไม่สำเร็จ (รหัส ' + res.status +
        (detail ? ': ' + detail : '') + ')');
    }
    return res.json();
  }

  async function signIn(credentials) {
    if (!credentials || !credentials.email || !credentials.password) {
      throw new Error('กรุณากรอกอีเมลและรหัสผ่านให้ครบ');
    }
    const data = await apiFetch('/auth/v1/token?grant_type=password', {
      email: String(credentials.email).trim(),
      password: credentials.password
    });
    if (!data || !data.access_token) {
      throw new Error('เข้าสู่ระบบไม่สำเร็จ กรุณาตรวจสอบอีเมลและรหัสผ่าน');
    }
    const session = normalizeAuth(data);
    writeSession(session);
    return session;
  }

  function signOut() {
    writeSession(null);
  }

  function isSignedIn() {
    return !!readSession();
  }

  async function getSession() {
    const session = readSession();
    if (!session) return null;
    if (session.expires_at > Math.floor(Date.now() / 1000) + 60) return session;

    if (!session.refresh_token) {
      const err = new Error('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      err.isAuthError = true;
      throw err;
    }
    const data = await apiFetch('/auth/v1/token?grant_type=refresh_token', {
      refresh_token: session.refresh_token
    });
    if (!data || !data.access_token) {
      const err = new Error('ต่ออายุการล็อกอินไม่สำเร็จ กรุณาเข้าสู่ระบบใหม่');
      err.isAuthError = true;
      throw err;
    }
    const fresh = normalizeAuth(data);
    writeSession(fresh);
    return fresh;
  }

  async function loadSnapshot() {
    const session = await getSession();
    if (!session) throw new Error('กรุณาเข้าสู่ระบบก่อนโหลดข้อมูล');
    const data = await apiFetch('/rest/v1/rpc/shiftmate_load_snapshot', {}, session.access_token);
    return fromRows(data);
  }

  async function saveSnapshot(snapshot) {
    const session = await getSession();
    if (!session) throw new Error('กรุณาเข้าสู่ระบบก่อนบันทึกข้อมูล');

    const rows = toRows(snapshot);
    const nestedSchedule = {};
    rows.schedule.forEach(function (r) {
      if (!nestedSchedule[r.date]) nestedSchedule[r.date] = {};
      nestedSchedule[r.date][r.emp_id] = { shiftId: r.shift_id, ot: r.ot };
    });

    const data = await apiFetch('/rest/v1/rpc/shiftmate_save_snapshot', {
      p_employees: rows.employees,
      p_shifts: rows.shifts,
      p_schedule: nestedSchedule,
      p_owner_id: rows.ownerId
    }, session.access_token);
    return fromRows(data) || snapshot;
  }

  const api = {
    toRows: toRows,
    fromRows: fromRows,
    signIn: signIn,
    signOut: signOut,
    isSignedIn: isSignedIn,
    getSession: getSession,
    loadSnapshot: loadSnapshot,
    saveSnapshot: saveSnapshot
  };

  root.ShiftMateCloud = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
