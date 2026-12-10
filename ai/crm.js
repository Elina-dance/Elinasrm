#!/usr/bin/env node
'use strict';
// Команды для работы ИИ с CRM «Движение Океана». Справка: node ai/crm.js help
const fs = require('fs');
const fb = require('./lib/firebase');
const U = require('./lib/util');
const { UserError } = fb;

const ACTOR = process.env.CRM_ACTOR || 'ИИ';
const out = (...a) => console.log(...a);

// ---------- загрузка и поиск карточек ----------
let ALL = null;
async function loadAll() {
  if (!ALL) ALL = (await fb.get('crm/clients')) || {};
  return ALL;
}
function haystack(c) {
  return U.norm([
    ...Object.values(c.students || {}).map(s => s.name),
    ...Object.values(c.contacts || {}).map(x => [x.name, x.channels?.telegram?.username]),
  ].flat().join(' | '));
}
function phonesOf(c) { return Object.values(c.contacts || {}).map(x => fb.normPhone(x.phone)).filter(Boolean); }
function digits(q) { return String(q).replace(/\D/g, ''); }

function search(all, q) {
  q = String(q).trim();
  if (/^\d+$/.test(q) && all[q]) return [[q, all[q]]];
  const d = digits(q);
  if (d.length >= 10 && !/[а-яa-z]/i.test(q.replace(/^@/, ''))) {
    const p = fb.normPhone(q.replace(/[^\d+]/g, '')) || fb.normPhone(d);
    const tail = d.slice(-10);
    return Object.entries(all).filter(([, c]) => phonesOf(c).some(x => x === p || x.endsWith(tail)) || (c.crm?.notes || '').replace(/\D/g, '').includes(tail));
  }
  if (q.startsWith('@')) {
    const u = U.norm(q.slice(1));
    return Object.entries(all).filter(([, c]) => Object.values(c.contacts || {}).some(x => U.norm(x.channels?.telegram?.username) === u || U.norm(x.phone) === '@' + u) || U.norm(c.crm?.notes).includes('@' + u));
  }
  const toks = U.norm(q).split(/[\s,]+/).filter(Boolean);
  return Object.entries(all).filter(([, c]) => { const h = haystack(c); return toks.every(t => h.includes(t)); });
}
function score(c, q) {
  let s = 0;
  const qn = U.norm(q).trim();
  if (Object.values(c.students || {}).some(x => U.norm(x.name).trim() === qn)) s += 3;
  if (c.crm?.status === 'bought') s += 2;
  if (c.crm?.status === 'declined') s -= 2;
  if (/дубль/i.test(c.crm?.notes || '')) s -= 3;
  return s;
}
async function resolve(a, { prefer = 'any' } = {}) {
  const all = await loadAll();
  if (a.id) { const c = all[a.id]; if (!c) throw new UserError('Нет карточки с id ' + a.id); return [String(a.id), c]; }
  const q = a.who || a._.slice(1).join(' ');
  if (!q) throw new UserError('Укажите клиента: --who "Имя Фамилия" / телефон или --id');
  let hits = search(all, q);
  if (!hits.length) {
    // опечатка в имени («Сирафима Пушенко»): пробуем по самому длинному слову (обычно фамилия)
    const lev = (x, y) => { const d = Array.from({ length: x.length + 1 }, (_, i) => [i]); for (let j = 1; j <= y.length; j++) d[0][j] = j;
      for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return d[x.length][y.length]; };
    const all_t = U.norm(q).split(/\s+/).filter(Boolean);
    const toks = all_t.filter(t => t.length >= 4).sort((x, y) => y.length - x.length);
    for (const t of all_t.length > 1 ? toks : []) {
      const rest = all_t.filter(x => x !== t);
      const h = search(all, t).filter(([, c]) => c.crm?.status !== 'declined' && rest.every(r => haystack(c).split(/[^a-zа-я0-9-]+/).some(w => w && lev(w, r) <= 2)));
      if (h.length === 1) { out(`ℹ️ «${q}» точно не нашла — по слову «${t}» одна карточка: ${U.cardTitle(h[0][1])}`); hits = h; break; }
    }
  }
  if (!hits.length) throw new UserError(`Не нашла «${q}». Проверьте написание или создайте карточку командой add.`);
  if (hits.length > 1) {
    // Автовыбор только при точном совпадении имени ребёнка (в любом порядке слов) и единственной «живой» карточке.
    const qt = U.norm(q).split(/\s+/).filter(Boolean).sort().join(' ');
    const exact = hits.filter(([, c]) => Object.values(c.students || {}).some(s => U.norm(s.name).split(/\s+/).filter(Boolean).sort().join(' ') === qt));
    const alive = exact.filter(([, c]) => c.crm?.status !== 'declined' && !/дубль/i.test(c.crm?.notes || ''));
    const pool = prefer === 'bought' && alive.filter(([, c]) => c.crm?.status === 'bought').length === 1 ? alive.filter(([, c]) => c.crm?.status === 'bought') : alive;
    if (qt.includes(' ') && pool.length === 1) return pool[0];
    if (prefer === 'bought') {
      const live = hits.filter(([, c]) => c.crm?.status === 'bought' && !/дубль/i.test(c.crm?.notes || ''));
      if (qt.includes(' ') && live.length === 1) { out(`ℹ️ «${q}»: выбрана единственная действующая карточка ${live[0][0]} · ${U.cardTitle(live[0][1])}`); return live[0]; }
    }
    const scored = hits.map(([id, c]) => [id, c, score(c, q)]).sort((x, y) => y[2] - x[2]);
    throw new UserError(`«${q}» — несколько карточек (${hits.length}), уточните имя+фамилию или --id:\n` + scored.slice(0, 10).map(([id, c]) => `  ${id} · ${U.cardTitle(c)} · ${U.STATUS[c.crm?.status] || c.crm?.status} · ${U.subLine(c.subscriptions?.sub1)}`).join('\n'));
  }
  return hits[0];
}
function pickStudent(c, name) {
  const st = Object.entries(c.students || {});
  if (!st.length) throw new UserError('В карточке нет ребёнка');
  if (!name) return st[0][0];
  const n = U.norm(name);
  const hit = st.find(([, s]) => U.norm(s.name).includes(n));
  if (!hit) throw new UserError(`В карточке нет ребёнка «${name}». Есть: ${st.map(([, s]) => s.name).join(', ')}`);
  return hit[0];
}

// ---------- вывод ----------
function brief(id, c) {
  const s = c.subscriptions?.sub1;
  return `${id} · ${U.cardTitle(c)} · ${U.STATUS[c.crm?.status] || c.crm?.status || '—'}${s ? ' · абонемент ' + U.subLine(s) : ''}`;
}
function full(id, c) {
  const L = [];
  L.push(`Карточка ${id} · ${U.STATUS[c.crm?.status] || c.crm?.status}`);
  for (const s of Object.values(c.students || {})) L.push('  Ребёнок: ' + U.studentLine(s));
  for (const x of Object.values(c.contacts || {})) {
    const tg = x.channels?.telegram; const tgs = tg ? ` · тг ${tg.username ? '@' + tg.username : ''}${tg.externalId ? ' id ' + tg.externalId : ''}` : '';
    L.push(`  Контакт: ${x.name || '?'}${x.role ? ' (' + x.role + ')' : ''} ${x.phone || ''}${tgs}`);
  }
  if (c.crm?.source) L.push('  Канал/источник: ' + c.crm.source);
  if (c.crm?.nextCall) L.push('  Следующий звонок: ' + c.crm.nextCall.replace('T', ' '));
  if (c.crm?.notes) L.push('  Заметки: ' + c.crm.notes.replace(/\n/g, ' / '));
  if (c.uiExtras?.noShowReason) L.push('  Не дошли на пробное: ' + c.uiExtras.noShowReason);
  for (const t of Object.values(c.trials || {}).sort((a, b) => (a.scheduledAt || '').localeCompare(b.scheduledAt || ''))) L.push(`  Пробное: ${t.scheduledAt?.slice(0, 16).replace('T', ' ')} (${c.students?.[t.studentId]?.name || t.studentId})`);
  L.push('  Абонемент: ' + U.subLine(c.subscriptions?.sub1));
  for (const s of (c.subscriptionHistory || []).slice(-4)) L.push('    раньше: ' + U.subLine(s));
  for (const t of (c.crm?.tasks || []).filter(t => !t.done)) L.push(`  Задача ${t.date?.replace('T', ' ')}: ${t.comment}`);
  for (const t of (c.crm?.msgTasks || []).filter(t => !t.sent)) L.push(`  Написать: ${t.text}`);
  L.push('  История:');
  for (const h of c.crmHistory || []) L.push(`    ${h.date} · ${h.result}`);
  return L.join('\n');
}
function printPlan(id, before, after, lines) {
  out(`Карточка ${id} · ${U.cardTitle(after || before)}`);
  for (const l of lines) out('  ' + l);
}

// ---------- запись ----------
async function commit(a, id, mutate, { newCard = null } = {}) {
  // mutate(card) меняет карточку и возвращает строки отчёта, либо {skip:'причина'}.
  // Для новой карточки передаётся newCard (mutate получает её копию).
  const all = await loadAll();
  if (newCard && all[id]) throw new UserError('Карточка с id ' + id + ' уже есть');
  const base = newCard ?? all[id];
  if (!base) throw new UserError('Нет карточки ' + id);
  const preview = structuredClone(base);
  const res = mutate(preview);
  if (res && res.skip) { out(`⏭ ${id} · ${U.cardTitle(preview)}: ${res.skip}`); return false; }
  printPlan(id, base, preview, res);
  if (!a.apply) { out('  (предпросмотр — ничего не записано; чтобы записать, повторите с --apply)'); return false; }
  let why = null;
  const r = await fb.write([id], async fresh => {
    let card;
    if (newCard) { if (fresh[id]) { why = 'карточка с таким id уже появилась'; return null; } card = structuredClone(newCard); }
    else { card = fresh[id]; if (!card) { why = 'карточка исчезла из базы'; return null; } }
    const res2 = mutate(card);
    if (res2 && res2.skip) { why = res2.skip; return null; }
    card.updatedAt = new Date().toISOString();
    return { [id]: card };
  });
  if (r.skipped) { out('  ⏭ Не записано: ' + why); return false; }
  out(`  ✅ Записано (ревизия ${r.revision}).`);
  ALL = null;
  return true;
}
function hist(c, result, extra = {}) {
  c.crmHistory = c.crmHistory || [];
  c.crmHistory.push({ date: U.nowStamp(), newStatus: c.crm.status, nextCall: c.crm.nextCall || '', result: result + ` [${ACTOR}]`, ...extra });
}
function ensureCrm(c) { c.crm = c.crm || { status: 'new', source: '', notes: '' }; return c.crm; }

// ---------- команды чтения ----------
const R = {};
R.find = async a => {
  const q = a.who || a._.slice(1).join(' ');
  if (!q) throw new UserError('Что искать? Пример: node ai/crm.js find "Кос Кира" / 89184088102 / @nick');
  const hits = search(await loadAll(), q);
  if (!hits.length) return out(`Ничего не найдено по «${q}».`);
  out(`Найдено ${hits.length}:`);
  hits.slice(0, 30).forEach(([id, c]) => out('  ' + brief(id, c)));
  if (hits.length > 30) out('  … уточните запрос');
};
R.show = async a => { const [id, c] = await resolve(a); out(full(id, c)); };
R.expired = async a => {
  const all = await loadAll(), t = a.date ? U.parseDate(a.date) : U.today();
  const rows = [], nosub = [];
  for (const [id, c] of Object.entries(all)) {
    if (c.crm?.status !== 'bought') continue;
    const s = c.subscriptions?.sub1;
    if (!s?.end) { nosub.push(id + ' ' + U.cardTitle(c)); continue; }
    if (s.end < t) rows.push([s.end, id, c]);
  }
  rows.sort((x, y) => y[0].localeCompare(x[0]));
  out(`Не продлили (статус «Действующий», абонемент закончился до ${U.ru(t)}): ${rows.length}`);
  for (const [end, id, c] of rows) out(`  ${U.ru(end)} · ${id} · ${U.cardTitle(c)} · ${Object.values(c.students || {})[0]?.group || ''} · ${U.subLine(c.subscriptions.sub1)}`);
  if (nosub.length) out(`Без абонемента (${nosub.length}): ` + nosub.join('; '));
};
R.ending = async a => {
  const all = await loadAll(), t = U.today(), lim = U.addDays(t, +(a.days || 7));
  const rows = Object.entries(all).filter(([, c]) => c.crm?.status === 'bought' && c.subscriptions?.sub1?.end >= t && c.subscriptions.sub1.end <= lim)
    .sort((x, y) => x[1].subscriptions.sub1.end.localeCompare(y[1].subscriptions.sub1.end));
  out(`Абонемент заканчивается ${U.ru(t)}–${U.ru(lim)}: ${rows.length}`);
  rows.forEach(([id, c]) => out(`  ${U.ru(c.subscriptions.sub1.end)} · ${brief(id, c)}`));
};
R.trials = async a => {
  const all = await loadAll();
  const from = a.from ? U.parseDate(a.from) : a.date ? U.parseDate(a.date) : U.today();
  const to = a.to ? U.parseDate(a.to, from) : from;
  const rows = [];
  for (const [id, c] of Object.entries(all)) for (const t of Object.values(c.trials || {})) {
    const d = (t.scheduledAt || '').slice(0, 10);
    if (d >= from && d <= to) rows.push([t.scheduledAt.slice(0, 16), id, c, t]);
  }
  rows.sort((x, y) => x[0].localeCompare(y[0]));
  out(`Пробные ${U.ru(from)}${to !== from ? '–' + U.ru(to) : ''}: ${rows.length}`);
  for (const [at, id, c, t] of rows) {
    const s = c.students?.[t.studentId] || Object.values(c.students || {})[0] || {};
    const res = ['arrived', 'bought'].includes(c.crm?.status) ? '✅ дошли' : c.uiExtras?.noShowReason ? '❌ не дошли: ' + c.uiExtras.noShowReason : at.slice(0, 10) < U.today() ? '⚪ не отмечено' : '';
    out(`  ${U.ru(at.slice(0, 10))} ${at.slice(11, 16)} · ${id} · ${U.studentLine(s)} · ${Object.values(c.contacts || {}).map(x => x.name + ' ' + (x.phone || '')).join(', ')} · ${U.STATUS[c.crm?.status] || c.crm?.status} ${res}`);
  }
};
R.calls = async a => {
  const all = await loadAll(), t = a.date ? U.parseDate(a.date) : U.today();
  const since = a.all ? '0000' : U.addDays(t, -30); // как в CRM: просроченные за последние 30 дней
  const rows = [];
  for (const [id, c] of Object.entries(all)) {
    if (c.crm?.status === 'declined' && !a.all) continue;
    const nc = c.crm?.nextCall && c.crm.nextCall.slice(0, 10) >= since ? c.crm.nextCall : null;
    if (nc && nc.slice(0, 10) <= t) rows.push([nc.slice(0, 16), id, c, '📞 звонок']);
    for (const k of (c.crm?.tasks || []).filter(k => !k.done && k.date && k.date.slice(0, 10) <= t && k.date.slice(0, 10) >= since && k.date !== c.crm?.nextCall)) rows.push([k.date.slice(0, 16), id, c, '📌 ' + k.comment]);
  }
  rows.sort((x, y) => y[0].localeCompare(x[0]));
  const over = rows.filter(r => r[0].slice(0, 10) < t), now = rows.filter(r => r[0].slice(0, 10) === t);
  const line = ([at, id, c, what]) => `  ${U.ru(at.slice(0, 10))} ${at.slice(11, 16)} · ${id} · ${U.cardTitle(c)} · ${phonesOf(c).join(', ')} · ${U.STATUS[c.crm?.status] || c.crm?.status} · ${what} · последнее: ${(c.crmHistory || []).slice(-1)[0]?.result || '—'}`;
  out(`На ${U.ru(t)}: ${now.length}`); now.forEach(r => out(line(r)));
  out(`Просрочено${a.all ? '' : ' (за 30 дней, без «не актуальных»; все — --all)'}: ${over.length}`); over.forEach(r => out(line(r)));
};
R.stats = async a => {
  const all = await loadAll();
  const month = a.month || U.today().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new UserError('Месяц в формате ГГГГ-ММ, например 2026-11');
  const fresh = [], renew = [];
  for (const [id, c] of Object.entries(all)) {
    const subs = [...(c.subscriptionHistory || []), c.subscriptions?.sub1].filter(s => s?.start).sort((x, y) => x.start.localeCompare(y.start));
    subs.forEach((s, i) => { if (s.start.slice(0, 7) === month) (i === 0 ? fresh : renew).push([id, c, s]); });
  }
  const sum = l => l.reduce((t, [, , s]) => t + (+s.amount || 0), 0);
  out(`${month}: новых покупок ${fresh.length} (${sum(fresh)} ₽), продлений ${renew.length} (${sum(renew)} ₽), всего ${sum(fresh) + sum(renew)} ₽`);
  out('Новые:'); fresh.forEach(([id, c, s]) => out(`  ${id} · ${U.cardTitle(c)} · ${U.subLine(s)}`));
  out('Продления:'); renew.forEach(([id, c, s]) => out(`  ${id} · ${U.cardTitle(c)} · ${U.subLine(s)}`));
  out('(считается по датам начала абонементов в карточках)');
};

// ---------- команды записи ----------
R.add = async a => {
  const all = await loadAll();
  const phone = a.phone ? fb.normPhone(a.phone) : null;
  if (a.phone && !phone) throw new UserError('Не понимаю телефон: ' + a.phone);
  const kids = [].concat(a.child || []).filter(x => x !== true);
  if (!kids.length && !a.parent) throw new UserError('Нужны --parent "Имя мамы" и/или --child "Имя:возраст"');
  // дубли
  const dups = new Map();
  if (phone) search(all, phone).forEach(([id, c]) => dups.set(id, c));
  for (const k of kids) {
    const nm = k.split(':')[0].trim();
    if (a.parent) search(all, nm + ' ' + a.parent).forEach(([id, c]) => dups.set(id, c));
  }
  if (dups.size && !a.force) {
    out('⚠️ Похоже, клиент уже есть в базе — новую карточку не создаю:');
    for (const [id, c] of dups) out('  ' + brief(id, c));
    out('Если это точно другой человек — повторите с --force.');
    return;
  }
  const id = String(Date.now() * 1000 + Math.floor(Math.random() * 1000));
  const t = U.today();
  const students = {};
  kids.forEach((k, i) => {
    const [nm, age] = k.split(':').map(x => x.trim());
    const ag = U.parseAge(age);
    const group = [].concat(a.group || [])[i] || U.groupByAge(ag);
    students['s' + (i + 1)] = { name: nm, type: 'child', group, ...(ag ? { ageObservation: { ...ag, observedAt: t } } : {}) };
  });
  const contacts = {};
  if (a.parent || phone) contacts.c1 = { name: a.parent === true ? '' : (a.parent || ''), ...(phone ? { phone } : {}), role: a.role || 'mother' };
  if (a.tg) contacts.c1.channels = { telegram: { username: String(a.tg).replace(/^@/, '') } };
  if (a.status && !U.STATUS[a.status]) throw new UserError('Неизвестный статус ' + a.status);
  const card = {
    id: Number(id), schemaVersion: 2, contacts, students,
    crm: { status: a.status || 'new', source: a.channel && a.channel !== true ? a.channel : '', nextCall: '', notes: a.note && a.note !== true ? a.note : '' },
    crmHistory: [],
  };
  const kidsTxt = Object.values(students).map(s => s.name + (s.ageObservation ? ' ' + s.ageObservation.years + (s.ageObservation.months ? ',' + s.ageObservation.months : '') + ' л.' : '')).join(', ');
  const desc = [`Клиент добавлен.`, a.parent && a.parent !== true ? (a.role === 'father' ? 'Папа ' : a.role && a.role !== 'mother' ? '' : 'Мама ') + a.parent + '.' : '',
    kidsTxt ? kidsTxt.replace(/\.$/, '') + '.' : '', card.crm.source ? 'Связь: ' + card.crm.source + '.' : '', card.crm.notes || ''].filter(Boolean).join(' ');
  await commit(a, id, c => {
    hist(c, desc);
    return [
      'Новая карточка:', ...Object.values(students).map(s => '  ребёнок: ' + U.studentLine(s) + (s.group ? '' : ' (группа не определена — укажите --group)')),
      ...(contacts.c1 ? ['  контакт: ' + (contacts.c1.name || '?') + ' ' + (phone || '') + (a.tg ? ' тг @' + String(a.tg).replace(/^@/, '') : '')] : []),
      '  статус: ' + U.STATUS[c.crm.status], ...(c.crm.source ? ['  канал: ' + c.crm.source] : []), ...(c.crm.notes ? ['  заметка: ' + c.crm.notes] : []),
    ];
  }, { newCard: card });
};

R.trial = async a => {
  const [id] = await resolve(a);
  const date = U.parseDate(a.date); const time = U.parseTime(a.time);
  if (!date || !time) throw new UserError('Нужны --date и --time, пример: --date 14.12 --time 19:00');
  const at = `${date}T${time}:00+03:00`;
  await commit(a, id, c => {
    const sid = pickStudent(c, a.child);
    c.trials = c.trials || {};
    const existing = Object.entries(c.trials).find(([, t]) => t.studentId === sid && (t.scheduledAt || '').slice(0, 10) >= U.today());
    if (existing && existing[1].scheduledAt === at) return { skip: 'уже записаны на это время' };
    const crm = ensureCrm(c);
    let tid;
    if (existing && !a.add) tid = existing[0];
    else { let n = 1; while (c.trials['t' + n]) n++; tid = 't' + n; }
    const was = existing && !a.add ? U.ru(existing[1].scheduledAt.slice(0, 10)) + ' ' + existing[1].scheduledAt.slice(11, 16) : null;
    c.trials[tid] = { scheduledAt: at, studentId: sid };
    if (!['bought'].includes(crm.status)) crm.status = 'trial';
    if (c.uiExtras) { delete c.uiExtras.noShowReason; delete c.uiExtras.noShowAt; }
    const nm = c.students[sid].name;
    hist(c, `${was ? 'Перенесли пробное с ' + was + ' на' : 'Записали на пробное'} ${U.ru(date)} в ${time} (${nm}).${a.note ? ' ' + a.note : ''}`);
    return [`${was ? 'Перенос пробного: было ' + was + ', станет' : 'Пробное:'} ${U.ru(date)} (${U.DN[U.wd(date)]}) в ${time} · ${U.studentLine(c.students[sid])}`, 'Статус: ' + U.STATUS[crm.status]];
  });
};

R.outcome = async a => {
  const [id] = await resolve(a);
  const came = String(a.came || '').toLowerCase();
  if (!['yes', 'no', 'да', 'нет'].includes(came)) throw new UserError('--came yes (дошли) или --came no --reason ignore|sick|busy|changedmind|away');
  await commit(a, id, c => {
    const crm = ensureCrm(c);
    const lastTrial = Object.values(c.trials || {}).sort((x, y) => (y.scheduledAt || '').localeCompare(x.scheduledAt || ''))[0];
    const td = lastTrial ? U.ru(lastTrial.scheduledAt.slice(0, 10)) : '';
    if (came === 'yes' || came === 'да') {
      if (crm.status === 'arrived') return { skip: 'уже отмечены «дошли»' };
      if (crm.status !== 'bought') crm.status = 'arrived';
      if (c.uiExtras) { delete c.uiExtras.noShowReason; delete c.uiExtras.noShowAt; }
      crm.tasks = (crm.tasks || []).filter(t => t.done || !String(t.comment || '').startsWith('❌'));
      hist(c, `Дошли на пробное${td ? ' ' + td : ''}.${a.note ? ' ' + a.note : ''}`);
      return ['Дошли на пробное ' + td, 'Статус: ' + U.STATUS[crm.status]];
    }
    const r = U.NO_SHOW[a.reason];
    if (!r) throw new UserError('Причина --reason: ignore (игнор), sick (заболели), busy (не успели), changedmind (передумали), away (уехали)');
    if (['arrived', 'bought'].includes(crm.status)) return { skip: 'уже отмечено «дошли/купили» — сначала смените статус' };
    const d = U.addDays(U.today(), r.days) + 'T09:00';
    const comment = ((r.taskText ? `❌ ${r.taskText} (${r.label}). ` : `❌ Не дошли на пробное (${r.label}). `) + (a.note || '')).trim();
    crm.tasks = (crm.tasks || []).filter(t => t.done || !String(t.comment || '').startsWith('❌'));
    crm.tasks.push({ id: Date.now(), date: d, comment, done: false });
    crm.nextCall = d;
    c.uiExtras = { ...(c.uiExtras || {}), noShowReason: r.label, noShowAt: new Date().toISOString() };
    hist(c, `❌ Не дошли на пробное — причина: ${r.label}. Задача на ${U.ru(d.slice(0, 10))}.`);
    return [`Не дошли на пробное${td ? ' ' + td : ''}: ${r.label}`, `Задача на ${U.ru(d.slice(0, 10))} 09:00: ${comment}`];
  });
};

function subscriptionCommand(kind) {
  return async a => {
    const [id] = await resolve(a, { prefer: 'bought' });
    const days = U.parseDays(a.days);
    if (!days) throw new UserError('Укажите дни: --days "Пн/Пт" (не угадываю по прошлому абонементу).');
    if (!a.from || !a.to) throw new UserError('Укажите период: --from 05.12 --to 06.01');
    const [from, to] = U.parsePeriod(a.from, a.to);
    const amount = Number(String(a.sum || '').replace(/\D/g, ''));
    if (!amount) throw new UserError('Укажите сумму: --sum 5800 (не угадываю).');
    await commit(a, id, c => {
      const crm = ensureCrm(c);
      c.subscriptions = c.subscriptions || {};
      const old = c.subscriptions.sub1;
      const same = s => s && s.start === from && s.end === to;
      if (same(old) || (c.subscriptionHistory || []).some(same)) return { skip: `период ${U.ru(from)}–${U.ru(to)} уже внесён` };
      const type = a.type || old?.type || 'classic';
      if (!U.TYPE[type]) throw new UserError('--type classic | monthly | freeze');
      const sid = a.child ? pickStudent(c, a.child) : (old?.studentId || Object.keys(c.students || {})[0] || 's1');
      const lessons = a.lessons ? +a.lessons : U.countLessons(from, to, days);
      const notes = a.note && a.note !== true ? a.note : '';
      const warn = [];
      if (old?.end && from <= old.end) warn.push(`начало ${U.ru(from)} не позже конца прошлого абонемента ${U.ru(old.end)} — проверьте`);
      if (type !== 'monthly' && !days.includes(U.wd(from))) warn.push(`${U.ru(from)} — ${U.DN[U.wd(from)]}, не день занятий (вношу как есть)`);
      if (old) c.subscriptionHistory = [...(c.subscriptionHistory || []), old];
      c.subscriptions.sub1 = {
        amount, days, end: to, ...(type === 'monthly' && !a.lessons ? {} : { lessonsTotal: lessons }), notes,
        notifyDate: U.addDays(to, 1), renewalPaid: false, start: from, studentId: sid, type,
      };
      crm.status = 'bought';
      if (crm.nextCall && !a['keep-call']) crm.nextCall = '';
      const verb = kind === 'buy' || !old ? '🩷 Купили абонемент' : '💳 Продлили';
      const lessonsTxt = type === 'monthly' && !a.lessons ? '' : `, ${lessons} занятий`;
      hist(c, `${verb} ${U.ru(from)}–${U.ru(to)}, ${U.daysRu(days)}${lessonsTxt}, ${amount}₽, ${U.TYPE[type]}.${notes ? ' ' + notes : ''}`);
      return [
        'Было:   ' + U.subLine(old),
        `Станет: ${U.ru(from)}–${U.ru(to)}, ${U.daysRu(days)}${lessonsTxt}, ${amount} ₽, ${U.TYPE[type]}${notes ? ' · ' + notes : ''}`,
        `Напоминание о продлении: ${U.ru(U.addDays(to, 1))} · статус: ${U.STATUS.bought}`,
        ...warn.map(w => '⚠️ ' + w),
      ];
    });
  };
}
R.renew = subscriptionCommand('renew');
R.buy = subscriptionCommand('buy');

R.task = async a => {
  const [id] = await resolve(a);
  const text = a.text;
  if (!text || text === true) throw new UserError('Текст задачи: --text "..."');
  if (a.msg) {
    return commit(a, id, c => {
      const crm = ensureCrm(c);
      crm.msgTasks = [...(crm.msgTasks || []), { id: Date.now(), text, createdAt: new Date().toISOString(), sent: false, sentAt: null }];
      hist(c, `✉️ Задача написать: ${text}`);
      return ['Задача во вкладку «Задачи» (написать): ' + text];
    });
  }
  const date = U.parseDate(a.date); const time = U.parseTime(a.time || '10:00');
  if (!date) throw new UserError('Дата задачи: --date 15.12 [--time 10:00] (или --msg для задачи «написать» без даты)');
  const at = `${date}T${time}`;
  await commit(a, id, c => {
    const crm = ensureCrm(c);
    if ((crm.tasks || []).some(t => !t.done && t.date === at && t.comment === text)) return { skip: 'такая задача уже есть' };
    if (a.status) { if (!U.STATUS[a.status]) throw new UserError('Неизвестный статус ' + a.status); crm.status = a.status; }
    crm.nextCall = at;
    crm.tasks = [...(crm.tasks || []), { date: at, comment: text, done: false, id: Date.now() }];
    hist(c, `📌 Задача на ${U.ruY(date)} в ${time}: ${text}`, { taskComment: text });
    return [`Задача на ${U.ru(date)} (${U.DN[U.wd(date)]}) ${time}: ${text}`, 'Статус: ' + U.STATUS[crm.status]];
  });
};

R.status = async a => {
  const [id] = await resolve(a);
  const to = a.to;
  if (!U.STATUS[to]) throw new UserError('--to один из: ' + Object.keys(U.STATUS).join(', '));
  const at = a.date ? `${U.parseDate(a.date)}T${U.parseTime(a.time || '10:00')}` : null;
  await commit(a, id, c => {
    const crm = ensureCrm(c);
    const was = crm.status;
    if (was === to && !at && !a.text) return { skip: 'статус уже ' + U.STATUS[to] };
    crm.status = to;
    if (at) { crm.nextCall = at; crm.tasks = [...(crm.tasks || []), { date: at, comment: a.text || U.STATUS[to], done: false, id: Date.now() }]; }
    else if (['declined'].includes(to)) crm.nextCall = '';
    hist(c, `Статус: ${U.STATUS[was] || was} → ${U.STATUS[to]}.${a.text && a.text !== true ? ' ' + String(a.text).replace(/\.?$/, '.') : ''}${at ? ' Задача на ' + U.ru(at.slice(0, 10)) + '.' : ''}`);
    return [`Статус: ${U.STATUS[was] || was} → ${U.STATUS[to]}`, ...(at ? ['Звонок/задача: ' + at.replace('T', ' ')] : []), ...(a.text ? ['Комментарий: ' + a.text] : [])];
  });
};

R.note = async a => {
  const [id] = await resolve(a);
  await commit(a, id, c => {
    const crm = ensureCrm(c); const L = [], H = [];
    c.contacts = c.contacts || {};
    const cid = a.contact ? (Object.entries(c.contacts).find(([, x]) => U.norm(x.name).includes(U.norm(a.contact)))?.[0]) : Object.keys(c.contacts)[0];
    if (a.contact && !cid) throw new UserError('Нет контакта «' + a.contact + '»');
    if (a.text && a.text !== true) { crm.notes = (crm.notes ? crm.notes + '\n' : '') + a.text; L.push('Заметка: ' + a.text); H.push(a.text); }
    if (a.channel && a.channel !== true) { crm.source = a.channel; L.push('Канал/источник: ' + a.channel); H.push('Связь/канал: ' + a.channel + '.'); }
    if (a.tg && a.tg !== true) {
      const u = String(a.tg).replace(/^@/, ''); const k = cid || 'c1'; c.contacts[k] = c.contacts[k] || { name: '' };
      c.contacts[k].channels = { ...(c.contacts[k].channels || {}), telegram: { ...(c.contacts[k].channels?.telegram || {}), username: u } };
      L.push(`Телеграм @${u} → контакт ${c.contacts[k].name || k}`); H.push(`Телеграм @${u}.`);
    }
    if (a['contact-name'] && a['contact-name'] !== true) {
      const k = cid || 'c1'; c.contacts[k] = c.contacts[k] || {}; const was = c.contacts[k].name;
      c.contacts[k].name = a['contact-name']; L.push(`Имя контакта: ${was || '—'} → ${a['contact-name']}`); H.push(`Имя контакта: ${a['contact-name']}.`);
    }
    if (a['add-contact'] && a['add-contact'] !== true) {
      const [nm, ph, role] = String(a['add-contact']).split(':').map(x => x.trim());
      const p = ph ? fb.normPhone(ph) : null; if (ph && !p) throw new UserError('Не понимаю телефон ' + ph);
      if (p && Object.values(c.contacts).some(x => fb.normPhone(x.phone) === p)) return { skip: 'такой телефон уже есть в карточке' };
      let n = 1; while (c.contacts['c' + n]) n++;
      c.contacts['c' + n] = { name: nm, ...(p ? { phone: p } : {}), ...(role ? { role } : {}) };
      L.push(`Новый контакт: ${nm} ${p || ''}`); H.push(`Добавлен контакт: ${nm} ${p || ''}.`);
    }
    if (a.phone && a.phone !== true) {
      const p = fb.normPhone(a.phone); if (!p) throw new UserError('Не понимаю телефон ' + a.phone);
      const k = cid || 'c1'; c.contacts[k] = c.contacts[k] || { name: '' }; const was = c.contacts[k].phone;
      c.contacts[k].phone = p; L.push(`Телефон ${c.contacts[k].name || k}: ${was || '—'} → ${p}`); H.push(`Телефон: ${p}.`);
    }
    if (a.group && a.group !== true) {
      const sid = pickStudent(c, a.child); const was = c.students[sid].group;
      c.students[sid].group = a.group; L.push(`Группа ${c.students[sid].name}: ${was || '—'} → ${a.group}`); H.push(`Группа: ${a.group}.`);
    }
    if (a.age && a.age !== true) {
      const sid = pickStudent(c, a.child); const ag = U.parseAge(a.age);
      c.students[sid].ageObservation = { ...ag, observedAt: U.today() }; L.push(`Возраст ${c.students[sid].name}: ${a.age}`); H.push(`Возраст: ${a.age}.`);
    }
    if (a.birth && a.birth !== true) {
      const sid = pickStudent(c, a.child); const b = U.parseDate(a.birth);
      c.students[sid].birthDate = b; L.push(`Дата рождения ${c.students[sid].name}: ${U.ruY(b)}`); H.push(`Дата рождения: ${U.ruY(b)}.`);
    }
    if (a['add-child'] && a['add-child'] !== true) {
      const [nm, age] = String(a['add-child']).split(':').map(x => x.trim()); const ag = U.parseAge(age);
      let n = 1; c.students = c.students || {}; while (c.students['s' + n]) n++;
      c.students['s' + n] = { name: nm, type: 'child', group: U.groupByAge(ag), ...(ag ? { ageObservation: { ...ag, observedAt: U.today() } } : {}) };
      L.push('Добавлен ребёнок: ' + U.studentLine(c.students['s' + n])); H.push('Добавлен ребёнок: ' + nm + '.');
    }
    if (!L.length) throw new UserError('Что изменить? --text, --channel, --tg, --phone, --contact-name, --add-contact "Имя:+7...:роль", --group, --age, --birth, --add-child "Имя:возраст"');
    hist(c, H.join(' '));
    return L;
  });
};

// ---------- пакетное внесение продлений из таблицы Элины ----------
function parseBatch(text) {
  // склеиваем ячейки в кавычках, разбитые переносом строки
  text = text.replace(/"([^"]*)"/g, (m, inner) => inner.replace(/\s*\n\s*/g, ' '));
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !/\t/.test(raw) && !/\d{1,2}\.\d{1,2}/.test(line)) continue;
    const cols = raw.split('\t').map(x => x.trim());
    const paid = /✔|✅|☑/.test(raw);
    let name = cols[0].replace(/^\d+\.\s*/, '').replace(/\d{1,2}\.\d{1,2}\.\d{4}/, '').replace(/[«»"]/g, '').trim();
    if (!name) continue;
    let from = null, to = null, extra = '', untilOnly = false;
    const pairs = [...line.matchAll(/(\d{1,2}\.\d{1,2})\s*до\s*(\d{1,2}\.\d{1,2})/gi)];
    if (pairs.length) { [, from, to] = pairs[pairs.length - 1]; }
    else { const m = line.match(/до\s*(\d{1,2}\.\d{1,2})/i); if (m) { to = m[1]; untilOnly = true; } }
    const paren = line.match(/\(([^)]*)\)/); if (paren && /пропуск|оплат/i.test(paren[1])) extra = paren[1];
    const daysCol = cols.find((x, i) => i > 0 && /(пн|вт|ср|чт|пт|сб|вс)/i.test(x) && !/\d{1,2}\.\d{1,2}/.test(x));
    const sumCol = cols.find((x, i) => i > 0 && /^\d[\d\s]{2,}$/.test(x) && +x.replace(/\s/g, '') >= 1000);
    const freeze = /заморозк/i.test(line);
    const classic = /классическ/i.test(line);
    const noteCol = cols.find((x, i) => i > 0 && /остаток|сдач|следующ/i.test(x));
    rows.push({ raw: line, name, paid, from, to, untilOnly, days: daysCol || null, sum: sumCol ? +sumCol.replace(/\s/g, '') : null,
      type: freeze ? 'freeze' : untilOnly ? 'monthly' : classic ? 'classic' : null, note: [noteCol, extra].filter(Boolean).join('; ') });
  }
  return rows;
}
R.batch = async a => {
  if (!a.file || a.file === true) throw new UserError('Нужен файл со списком: --file список.txt (строки таблицы как в ваших сообщениях)');
  const rows = parseBatch(fs.readFileSync(a.file, 'utf8'));
  const all = await loadAll();
  const report = { done: [], dup: [], skipped: [], problems: [] };
  for (const r of rows) {
    if (!r.paid) { report.skipped.push(r.name + ' — нет ✔️'); continue; }
    let hit;
    try { hit = await resolve({ who: r.name, _: [] }, { prefer: 'bought' }); }
    catch (e) { report.problems.push(r.name + ' — ' + e.message.split('\n')[0]); continue; }
    const [id, c] = hit; const old = c.subscriptions?.sub1;
    let from, to;
    try {
      if (r.untilOnly) { to = U.parseDate(r.to); from = old?.end && old.end < to ? U.addDays(old.end, 1) : null; if (!from) throw new UserError('нет даты начала'); }
      else if (r.from && r.to) [from, to] = U.parsePeriod(r.from, r.to);
      else throw new UserError('нет периода');
      if (to < from) throw new UserError('конец раньше начала');
    } catch (e) { report.problems.push(`${r.name} — ${e.message}`); continue; }
    const same = s => s && s.start === from && s.end === to;
    if (same(old) || (c.subscriptionHistory || []).some(same) || (r.untilOnly && old?.end === to)) { report.dup.push(`${r.name} (${id}) — ${U.ru(from)}–${U.ru(to)} уже внесено`); continue; }
    const days = r.days ? U.parseDays(r.days) : null;
    if (!days) { report.problems.push(`${r.name} — не указаны дни`); continue; }
    if (!r.sum) { report.problems.push(`${r.name} — не указана сумма`); continue; }
    const args = { id, days: r.days, from: U.ru(from) + '.' + from.slice(0, 4), to: U.ru(to) + '.' + to.slice(0, 4), sum: String(r.sum), type: r.type || old?.type || 'classic', note: r.note || undefined, apply: a.apply, _: [] };
    out('—');
    const ok = await R.renew(args).then(() => true, e => { report.problems.push(`${r.name} — ${e.message}`); return false; });
    if (ok) report.done.push(`${r.name} (${id}) ${U.ru(from)}–${U.ru(to)} ${r.sum} ₽`);
  }
  out('\n===== Итог =====');
  out(`${a.apply ? 'Внесено' : 'К внесению (предпросмотр)'}: ${report.done.length}`); report.done.forEach(x => out('  ' + x));
  out(`Уже были внесены: ${report.dup.length}`); report.dup.forEach(x => out('  ' + x));
  out(`Пропущены (нет ✔️): ${report.skipped.length}`); report.skipped.forEach(x => out('  ' + x));
  out(`Нужна помощь человека: ${report.problems.length}`); report.problems.forEach(x => out('  ' + x));
  if (!a.apply && report.done.length) out('Чтобы записать — повторите с --apply.');
};

R.help = async () => out(fs.readFileSync(__dirname + '/HELP.txt', 'utf8'));

(async () => {
  const a = U.parseArgs(process.argv.slice(2));
  const cmd = a._[0] || 'help';
  if (!R[cmd]) { out('Неизвестная команда: ' + cmd); return R.help(); }
  try { await R[cmd](a); }
  catch (e) {
    if (e instanceof UserError) { console.error('⚠️ ' + e.message); process.exitCode = 2; }
    else { console.error('Ошибка: ' + (e.stack || e.message)); process.exitCode = 1; }
  }
})();
