'use strict';
// Доступ к базе CRM по протоколу v3 (см. ai/FOR_CRM_WRITERS.md).
// Вход — переменные окружения CRM_EMAIL и CRM_PASSWORD. Пароли в репозиторий не кладём.
const crypto = require('crypto');

const API_KEY = process.env.CRM_API_KEY || 'AIzaSyBo3gJb9XIuK_12ZSwTvQkk1XQ-tGI5nYY';
const DB = (process.env.CRM_DB || 'https://ocean-crm-c8bcf-default-rtdb.europe-west1.firebasedatabase.app').replace(/\/$/, '');
const SOURCE = process.env.CRM_SOURCE || 'ai_cli';

let token = null;
async function signIn() {
  if (process.env.CRM_TEST_TOKEN) return (token = process.env.CRM_TEST_TOKEN);
  const email = process.env.CRM_EMAIL, password = process.env.CRM_PASSWORD;
  if (!email || !password) throw new UserError('Не заданы CRM_EMAIL и CRM_PASSWORD (переменные окружения).');
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + API_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) throw new UserError('Не удалось войти в Firebase: ' + (j.error?.message || r.status));
  return (token = j.idToken);
}
async function auth() { return token || signIn(); }

class UserError extends Error {}

function url(path, extra = '') {
  const p = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return DB + '/' + p + '.json?auth=' + token + extra;
}

async function get(path, extra = '') {
  await auth();
  let r = await fetch(url(path, extra));
  if (r.status === 401) { await signIn(); r = await fetch(url(path, extra)); }
  if (!r.ok) throw new Error('Чтение ' + path + ': HTTP ' + r.status);
  return r.json();
}

// ---------- индексы (зеркало crm.html / FOR_CRM_WRITERS.md) ----------
function normPhone(value) {
  const p = String(value || '').trim();
  if (!/^\+?[0-9 ()-]+$/.test(p)) return null;
  let d = p.replace(/\D/g, '');
  if (!p.startsWith('+')) {
    if (/^[78]\d{10}$/.test(d)) d = '7' + d.slice(1);
    else if (/^\d{10}$/.test(d)) d = '7' + d;
    else return null;
  }
  if (!/^[1-9]\d{7,14}$/.test(d) || (d.startsWith('7') && d.length !== 11)) return null;
  return '+' + d;
}
function vkey(k) {
  if (!['string', 'number'].includes(typeof k) || !/^[A-Za-z0-9_+:-]{1,128}$/.test(String(k))) throw Error('invalid_key ' + k);
  return String(k);
}
function cardKeys(card) {
  const out = Object.create(null);
  for (const [cid, c] of Object.entries(card?.contacts || {})) {
    vkey(cid);
    const p = normPhone(c.phone);
    if (p) (out['phones/' + p] ||= []).push(cid);
    for (const [ch, v] of Object.entries(c.channels || {})) {
      if (v?.externalId == null || v.externalId === '') continue;
      (out['channels/' + vkey(ch) + '/' + vkey(v.externalId)] ||= []).push(cid);
    }
  }
  return out;
}
function searchNameKeys(value) {
  const n = (String(value || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я0-9]+/g) || []).join(' ');
  return [...new Set([n, ...n.split(' ')].filter(s => s.length >= 2 && Buffer.byteLength(s, 'utf8') <= 60).map(s => Buffer.from(s, 'utf8').toString('hex')))];
}
function searchUsername(value) {
  const n = String(value || '').trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?t\.me\//, '').replace(/^@+/, '');
  return /^[a-z0-9_]{1,64}$/.test(n) ? n : null;
}
function searchKeys(card) {
  const out = Object.create(null), contacts = card?.contacts || {};
  const add = (kind, k, ids) => { if (ids.length) out['search/' + kind + '/' + k] = [...new Set([...(out['search/' + kind + '/' + k] || []), ...ids])]; };
  for (const [cid, c] of Object.entries(contacts)) {
    for (const k of searchNameKeys(c.name)) add('contactNames', k, [cid]);
    const u = searchUsername(c.channels?.telegram?.username); if (u) add('telegramUsernames', u, [cid]);
    const legacy = String(c.phone || '').trim();
    if (legacy.startsWith('@') || legacy.startsWith('https://t.me/') || legacy.startsWith('http://t.me/')) { const old = searchUsername(legacy); if (old) add('telegramUsernames', old, [cid]); }
  }
  for (const s of Object.values(card?.students || {})) {
    const ids = Object.hasOwn(contacts, s.contactId) ? [s.contactId] : Object.keys(contacts);
    for (const k of searchNameKeys(s.name)) add('studentNames', k, ids);
  }
  return out;
}
const allKeys = card => ({ ...cardKeys(card), ...searchKeys(card) });
function refsFromNode(node) {
  if (node == null) return [];
  const rows = node.clientId != null ? [node] : Object.values(node.refs || {});
  return rows.map(r => ({ clientId: vkey(r.clientId), contactId: vkey(r.contactId) }));
}
function refsNode(rows) {
  const out = Object.create(null);
  rows.forEach(r => { const a = vkey(r.clientId), b = vkey(r.contactId); out[a.length + '_' + a + '_' + b] = { clientId: a, contactId: b }; });
  return Object.keys(out).length ? { refs: out } : null;
}

// ---------- атомарная запись с повтором при конфликте ----------
// build(fresh) получает свежие карточки {id: card|null} и возвращает {id: newCard} (null/{} — ничего не писать).
async function write(ids, build, { attempts = 5 } = {}) {
  await auth();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const state = await get('crm/_sync');
    if (state?.protocol !== 3 || !Number.isSafeInteger(state.revision)) throw new Error('В базе не включён протокол v3');
    const fresh = {};
    for (const id of ids) fresh[id] = await get('crm/clients/' + id);
    const replacements = await build(structuredClone(fresh));
    if (!replacements || !Object.keys(replacements).length) return { ok: true, skipped: true };
    for (const [id, card] of Object.entries(replacements)) {
      if (!card || typeof card !== 'object') throw new Error('Удаление карточек командами запрещено');
      vkey(id);
    }
    const patch = {};
    const touched = new Set();
    for (const [id, card] of Object.entries(replacements)) {
      patch['clients/' + id] = card;
      [...Object.keys(allKeys(fresh[id])), ...Object.keys(allKeys(card))].forEach(k => touched.add(k));
    }
    for (const k of touched) {
      const rows = refsFromNode(await get('crm/indexes/' + k)).filter(r => !Object.hasOwn(replacements, r.clientId));
      for (const [id, card] of Object.entries(replacements)) for (const cid of (allKeys(card)[k] || [])) rows.push({ clientId: id, contactId: cid });
      patch['indexes/' + k] = refsNode(rows);
    }
    const revision = state.revision + 1;
    const op = 'ai_' + crypto.randomUUID().replaceAll('-', '');
    patch._sync = { protocol: 3, revision };
    patch.savedAt = new Date().toISOString();
    patch['_ops/' + op] = { source: SOURCE, revision, createdAt: { '.sv': 'timestamp' } };
    let resp;
    try {
      resp = await fetch(url('crm'), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    } catch (e) {
      if (await get('crm/_ops/' + op)) return { ok: true, revision };
      throw new Error('Запись не подтверждена (сеть). Проверьте карточку перед повтором.');
    }
    if (resp.ok) return { ok: true, revision };
    if (await get('crm/_ops/' + op)) return { ok: true, revision };
    if (resp.status === 401 || resp.status === 403) {
      const now = await get('crm/_sync');
      if (now?.revision !== state.revision) continue; // кто-то записал раньше — перечитать и пересобрать
      throw new Error('База отклонила запись (нет прав). Проверьте вход CRM_EMAIL/CRM_PASSWORD.');
    }
    throw new Error('Запись: HTTP ' + resp.status + ' ' + (await resp.text()).slice(0, 200));
  }
  throw new Error('Не удалось записать: база всё время меняется, попробуйте ещё раз.');
}

module.exports = { get, write, auth, normPhone, allKeys, UserError, SOURCE };
