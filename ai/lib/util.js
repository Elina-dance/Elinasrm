'use strict';
const { UserError } = require('./firebase');

const DN = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const DAY_TOKENS = { вс: 0, пн: 1, вт: 2, ср: 3, чт: 4, пт: 5, сб: 6 };
const STATUS = {
  new: '🆕 Новый', trial: '🎯 На пробное', arrived: '👣 Дошедшие', waiting: '📨 Ждём ответа',
  callback: '🔄 Перезвонить', noanswer: '📵 Не дозвонились', reschedule: '🔄 Перезаписать',
  later: '⏳ Вернутся через время', bought: '🎓 Действующий', declined: '❌ Не актуально', negotiating: '💬 Переговоры',
};
const TYPE = { classic: 'классический', monthly: 'помесячный', freeze: 'с заморозкой' };
const NO_SHOW = {
  ignore: { label: 'Игнор', days: 1 },
  sick: { label: 'Заболели', days: 7 },
  busy: { label: 'Не успели', days: 1 },
  changedmind: { label: 'Передумали', days: 1, taskText: 'Закрывать возражения' },
  away: { label: 'Уехали', days: 7 },
};

const pad = n => String(n).padStart(2, '0');
// «Сегодня» по Москве.
function today() { return new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); }
function nowStamp() { const d = new Date(Date.now() + 3 * 3600e3).toISOString(); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}, ${d.slice(11, 16)}`; }
function iso(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function addDays(s, n) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
function wd(s) { return new Date(s + 'T00:00:00Z').getUTCDay(); }
function ru(s) { return s ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : '—'; }
function ruY(s) { return s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '—'; }
function diffDays(a, b) { return Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 864e5); }

// «5.12», «05.12.2026», «5.12.26», «2026-12-05». Без года — ближайший к сегодняшнему дню (±6 мес.).
function parseDate(s, ref = today()) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return s;
  m = s.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/);
  if (!m) throw new UserError('Не понимаю дату: ' + s);
  const dd = +m[1], mm = +m[2];
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) throw new UserError('Неверная дата: ' + s);
  let y;
  if (m[3]) y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  else {
    y = +ref.slice(0, 4);
    const cand = `${y}-${pad(mm)}-${pad(dd)}`, diff = diffDays(cand, ref);
    if (diff > 183) y--; else if (diff < -183) y++;
  }
  const out = `${y}-${pad(mm)}-${pad(dd)}`;
  if (iso(new Date(out + 'T00:00:00Z')) !== out) throw new UserError('Такой даты нет: ' + s);
  return out;
}
// Период: конец не раньше начала (через Новый год — следующий год).
function parsePeriod(from, to) {
  const a = parseDate(from); let b = parseDate(to, a);
  if (b < a) b = parseDate(to + '.' + (+a.slice(0, 4) + 1));
  return [a, b];
}
function parseTime(t) {
  if (!t) return null;
  const m = String(t).trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) throw new UserError('Не понимаю время: ' + t);
  return pad(+m[1]) + ':' + m[2];
}
function parseDays(s) {
  if (s == null || s === '') return null;
  const out = [];
  for (const tok of String(s).toLowerCase().match(/[а-я]{2}/g) || []) if (tok in DAY_TOKENS && !out.includes(DAY_TOKENS[tok])) out.push(DAY_TOKENS[tok]);
  if (!out.length) throw new UserError('Не понимаю дни недели: ' + s + ' (пример: Пн/Пт)');
  return out.sort((a, b) => ((a || 7) - (b || 7)));
}
const daysRu = days => (days || []).map(d => DN[d]).join('/') || '—';
function countLessons(from, to, days) {
  let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) if (days.includes(wd(d))) n++; return n;
}
// «6», «3,8» (3 г. 8 мес.), «3.8»
function parseAge(s) {
  if (s == null || s === '') return null;
  const m = String(s).trim().match(/^(\d{1,2})(?:[.,](\d{1,2}))?$/);
  if (!m) throw new UserError('Не понимаю возраст: ' + s + ' (пример: 6 или 3,8)');
  return { years: +m[1], ...(m[2] ? { months: +m[2] } : {}) };
}
function groupByAge(a) {
  if (!a) return '';
  const m = a.years * 12 + (a.months || 0);
  if (m < 34) return '';
  if (m <= 49) return 'Малыши';
  if (a.years <= 7) return 'Младшие';
  if (a.years <= 11) return 'Средние';
  return 'Подростки';
}
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');

function studentLine(s) {
  const a = s.ageObservation ? ` ${s.ageObservation.years}${s.ageObservation.months ? ',' + s.ageObservation.months : ''} л.` : '';
  const b = s.birthDate ? ` (д.р. ${ruY(s.birthDate)})` : '';
  return `${s.name || '?'}${a}${b}${s.group ? ' · ' + s.group : ''}`;
}
function cardTitle(c) {
  const st = Object.values(c.students || {}).map(s => s.name).filter(Boolean).join(', ');
  const ct = Object.values(c.contacts || {}).map(x => x.name).filter(Boolean).join(', ');
  return (st || '(без ребёнка)') + (ct ? ' — ' + ct : '');
}
function subLine(s) {
  if (!s) return 'нет абонемента';
  const n = s.lessonsTotal ? `, ${s.lessonsTotal} зан.` : '';
  return `${ru(s.start)}–${ru(s.end)}${s.end && s.end.slice(0, 4) !== today().slice(0, 4) ? '.' + s.end.slice(0, 4) : ''}, ${daysRu(s.days)}${n}, ${s.amount ?? '?'} ₽, ${TYPE[s.type] || s.type || ''}${s.notes ? ' · ' + s.notes : ''}`;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2), next = argv[i + 1];
      const v = next === undefined || next.startsWith('--') ? true : (i++, next);
      if (k in out) out[k] = [].concat(out[k], v); else out[k] = v;
    } else out._.push(a);
  }
  return out;
}

module.exports = {
  DN, STATUS, TYPE, NO_SHOW, today, nowStamp, addDays, wd, ru, ruY, diffDays, parseDate, parsePeriod, parseTime,
  parseDays, daysRu, countLessons, parseAge, groupByAge, norm, studentLine, cardTitle, subLine, parseArgs,
};
