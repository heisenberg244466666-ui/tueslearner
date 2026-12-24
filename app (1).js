(function () {
'use strict';
const P = window.Plan, DB = window.Store;
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const DEFAULTS = { target: 240, intervals: P.DEFAULT_INTERVALS, journalTime: '21:00', revisionTime: '18:00', reminders: true };
const SUBJECTS = ['Physics', 'Chemistry', 'Mathematics', 'English', 'Aptitude'];
const IDLE = { mode: 'p25', phase: 'work', running: false, startedAt: 0, banked: 0, runId: '', date: '', work: 25, rest: 5, custom: 40, customRest: 8, subject: 'Physics', chapter: '', topic: '' };
let S = { journal: [], sessions: [], topics: [], revisions: [], settings: { ...DEFAULTS }, subjects: [...SUBJECTS], timer: { ...IDLE }, lastBackup: 0, sent: {} };
let view = 'home', revTab = 'today', period = 'week', editing = null, draft = null, persistent = true, shownDay = P.today();

/* ---------- storage ---------- */
async function load() {
  const [journal, sessions, topics, revisions, meta] = await Promise.all(['journal', 'sessions', 'topics', 'revisions', 'meta'].map(DB.all));
  const m = Object.fromEntries(meta.map(x => [x.id, x.value]));
  S = { journal, sessions, topics, revisions, settings: { ...DEFAULTS, ...m.settings }, subjects: m.subjects || [...SUBJECTS],
    timer: { ...IDLE, ...m.timer }, lastBackup: m.lastBackup || 0, sent: m.sent || {} };
}
const metaOp = (id, value) => ['meta', 'put', { id, value }];
const setMeta = (id, value) => { S[id] = value; return DB.batch([metaOp(id, value)]); };
async function commit(ops) { await DB.batch(ops); await load(); }

/* ---------- small UI helpers ---------- */
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 4000); }
function sheet(html) { $('#sheet').innerHTML = `<div role="dialog" aria-modal="true">${html}</div>`; $('#sheet').hidden = false; }
const closeSheet = () => { $('#sheet').hidden = true; $('#sheet').innerHTML = ''; };
let pendingConfirm = null;
function ask(message, label, fn) {
  pendingConfirm = fn;
  sheet(`<p>${esc(message)}</p><div class="row"><button class="ghost grow" data-a="close">Cancel</button><button class="danger grow" data-a="confirm">${esc(label)}</button></div>`);
}
const fmt = (d, opt = { day: 'numeric', month: 'short', year: 'numeric' }) =>
  new Intl.DateTimeFormat('en-IN', { ...opt, timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
const dur = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600); return (h ? h + ':' : '') + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const options = (list, sel) => list.map(x => `<option${x === sel ? ' selected' : ''}>${esc(x)}</option>`).join('');
const subjectList = extra => [...new Set([...S.subjects, ...(extra ? [extra] : [])])];
const topicOf = id => S.topics.find(t => t.id === id);

/* ---------- statistics ---------- */
/* Per day and topic, take the larger of timer time and journal time, so studying
   that you both timed and journalled is counted once. */
function studyRows() {
  const map = new Map();
  const add = (date, x, field, sec) => {
    const k = date + P.topicKey(x.subject, x.chapter, x.topic);
    const row = map.get(k) || { date, subject: x.subject, timer: 0, journal: 0 };
    row[field] += sec; map.set(k, row);
  };
  S.sessions.forEach(s => add(s.date, s, 'timer', s.seconds));
  S.journal.forEach(j => add(j.date, j, 'journal', (j.minutes || 0) * 60));
  return [...map.values()].map(r => ({ date: r.date, subject: r.subject, sec: Math.max(r.timer, r.journal) }));
}
const sumBetween = (rows, from, to) => rows.reduce((a, r) => a + (r.date >= from && r.date <= to ? r.sec : 0), 0);
const weekStart = d => P.addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
function weekChart(rows) {
  const t = P.today(), start = weekStart(t);
  const days = [...Array(7)].map((_, i) => P.addDays(start, i));
  const values = days.map(d => sumBetween(rows, d, d));
  const max = Math.max(S.settings.target * 60, ...values, 1);
  return `<div class="chart">${days.map((d, i) => `<div><span>${values[i] ? dur(values[i]) : ''}</span><i class="${values[i] >= S.settings.target * 60 ? 'hit' : ''}" style="height:${values[i] / max * 72}%"></i><span>${d === t ? '<b>Today</b>' : fmt(d, { weekday: 'short' })}</span></div>`).join('')}</div>`;
}

/* ---------- revision cards ---------- */
function revCard(r, actions = true) {
  const t = topicOf(r.topicId); if (!t) return '';
  const now = P.today(), isNext = P.nextPending(S.revisions.filter(x => x.topicId === t.id))?.id === r.id;
  const status = r.status === 'done' ? `<span class="pill done">Completed ${fmt(r.doneOn, { day: 'numeric', month: 'short' })}</span>`
    : r.due < now ? `<span class="pill late">Overdue by ${P.diffDays(r.due, now)}d</span>`
    : r.due === now ? '<span class="pill due">Due today</span>' : '<span class="pill">Upcoming</span>';
  return `<div class="item"><div class="row between"><span class="muted">${esc(t.subject)}${t.chapter ? ' · ' + esc(t.chapter) : ''}</span>${status}</div>
    <b>${esc(t.topic)}</b><div class="muted">Revision ${r.n} of ${t.intervals.length} · Scheduled ${fmt(r.due)}<br>Studied ${fmt(t.studyDate)}</div>
    <div class="row">${actions && r.status === 'pending' && isNext ? `<button class="ok" data-a="done" data-id="${esc(r.id)}">Mark revised</button><button class="ghost" data-a="postpone" data-id="${esc(r.id)}">Postpone</button>` : ''}<button class="link" data-a="history" data-id="${esc(t.id)}">History</button></div></div>`;
}
function revSection(title, list, empty, limit) {
  return `<section class="card"><h2>${title} (${list.length})</h2>${list.length ? list.slice(0, limit).map(r => revCard(r)).join('') : `<div class="muted">${empty}</div>`}${limit && list.length > limit ? '<button class="link" data-a="nav" data-v="revisions">See all</button>' : ''}</section>`;
}

/* ---------- views ---------- */
const views = {
  home() {
    const t = P.today(), rows = studyRows(), done = sumBetween(rows, t, t), target = S.settings.target * 60;
    const b = P.buckets(S.revisions, t), entries = S.journal.filter(j => j.date === t);
    const sessions = S.sessions.filter(s => s.date === t).length, pending = b.today.length + b.overdue.length;
    const hasData = S.journal.length || S.sessions.length;
    return `${!persistent ? '<div class="card notice">This browser is blocking storage, so nothing will be saved after you close the page.</div>' : ''}
    ${pending ? `<div class="card notice"><div class="row between"><span>${pending} revision${pending > 1 ? 's' : ''} pending</span><button data-a="nav" data-v="revisions">Revise</button></div></div>` : ''}
    ${hasData && Date.now() - S.lastBackup > 7 * 864e5 ? '<div class="card"><div class="row between"><span class="muted grow">No backup in the last 7 days.</span><button class="ghost" data-a="settings">Back up</button></div></div>' : ''}
    <section class="card"><div class="muted">Studied today</div><div class="big">${dur(done)}</div><div class="bar"><i class="${done >= target ? 'full' : ''}" style="width:${Math.min(100, done / target * 100)}%"></i></div><div class="muted">${done >= target ? 'Daily target reached' : dur(target - done) + ' left of your ' + dur(target) + ' target'} · ${sessions} session${sessions === 1 ? '' : 's'} today</div></section>
    <section class="card"><div class="row between"><h2>Today's journal</h2><button data-a="nav" data-v="journal">Add entry</button></div>${entries.length ? entries.map(j => `<div class="item"><span class="muted">${esc(j.subject)}</span><b>${esc(j.topic)}</b></div>`).join('') : '<div class="muted">Nothing written yet. Saving a topic here schedules its revisions.</div>'}</section>
    ${revSection("Today's revisions", b.today, 'Nothing due today.')}
    ${revSection('Overdue revisions', b.overdue, 'No overdue revisions.', 5)}
    ${revSection('Upcoming revisions', b.upcoming, 'Save a journal entry to schedule revisions.', 4)}
    <section class="card"><h2>This week: ${dur(sumBetween(rows, weekStart(t), t))}</h2>${weekChart(rows)}</section>`;
  },

  timer() {
    const x = S.timer, idle = !x.running && !x.banked, stop = x.mode === 'sw';
    const modes = [['p25', '25 / 5'], ['p50', '50 / 10'], ['custom', 'Custom'], ['sw', 'Stopwatch']];
    return `<div class="tabs">${modes.map(([m, l]) => `<button data-a="mode" data-v="${m}" aria-pressed="${x.mode === m}">${l}</button>`).join('')}</div>
    ${x.mode === 'custom' && idle && x.phase === 'work' ? `<div class="grid"><label>Study minutes<input id="custom" type="number" min="1" max="300" value="${x.custom}"></label><label>Break minutes<input id="customRest" type="number" min="0" max="60" value="${x.customRest}"></label></div>` : ''}
    <section class="card dial"><div class="muted">${stop ? 'Stopwatch' : x.phase === 'work' ? 'Study' : 'Break'}${x.running ? '' : x.banked ? ' · paused' : ''}</div><div class="time" id="clock">${clock(display())}</div>
    <div class="row" style="justify-content:center">
      ${x.running ? '<button data-a="pause">Pause</button>' : `<button data-a="start">${x.banked ? 'Resume' : x.phase === 'rest' ? 'Start break' : 'Start'}</button>`}
      <button class="ghost" data-a="reset">Reset</button>
      ${x.phase === 'work' && !idle ? '<button class="ok" data-a="finish">Finish and save</button>' : ''}
      ${x.phase === 'rest' ? '<button class="ghost" data-a="skip">Skip break</button>' : ''}</div></section>
    <section class="card"><h2>Studying now</h2><label>Subject<select id="tSubject">${options(subjectList(x.subject), x.subject)}</select></label>
      <label>Chapter<input id="tChapter" value="${esc(x.chapter)}" maxlength="120"></label><label>Topic<input id="tTopic" value="${esc(x.topic)}" maxlength="200"></label></section>
    <section class="card"><h2>Today's sessions</h2>${sessionList(S.sessions.filter(s => s.date === P.today()))}</section>
    <p class="muted">Sessions save when the study time ends. The clock keeps correct time if you close the app, but the end-of-timer sound only plays while the app is running.</p>`;
  },

  journal() {
    const t = P.today();
    const v = draft || (editing && S.journal.find(j => j.id === editing)) || { date: t, subject: S.timer.subject, chapter: '', topic: '' };
    const field = (id, label) => `<label>${label}<textarea id="${id}" maxlength="4000">${esc(v[id])}</textarea></label>`;
    const list = [...S.journal].sort((a, b) => b.date.localeCompare(a.date) || b.updated - a.updated);
    return `<form class="card" id="jform"><h2>${editing ? 'Edit entry' : 'New entry'}</h2>
      <label>Date<input type="date" id="date" value="${esc(v.date)}" max="${t}" required></label>
      <label>Subject<select id="subject">${options(subjectList(v.subject), v.subject)}</select></label>
      <label>Chapter<input id="chapter" value="${esc(v.chapter)}" maxlength="120"></label>
      <label>Topic studied<input id="topic" value="${esc(v.topic)}" maxlength="200" required></label>
      <label>Time spent (minutes)<input type="number" id="minutes" min="0" max="1440" value="${esc(v.minutes)}"></label>
      ${field('learned', 'What I learned')}${field('understood', 'What I understood')}${field('questions', 'Questions solved')}${field('mistakes', 'Mistakes I made')}${field('doubts', 'Doubts I have')}${field('tomorrow', 'What I need to study tomorrow')}
      <div class="row" style="margin-top:12px"><button class="grow">${editing ? 'Save changes' : 'Save entry'}</button>${editing || draft ? '<button type="button" class="ghost" data-a="clearForm">Cancel</button>' : ''}</div></form>
    <section class="card"><h2>Previous entries (${list.length})</h2>${list.length ? '<input id="search" type="search" placeholder="Search entries" aria-label="Search entries">' : '<div class="muted">No entries yet.</div>'}
      ${list.map(j => `<div class="item entry"><span class="muted">${fmt(j.date)} · ${esc(j.subject)}${j.chapter ? ' · ' + esc(j.chapter) : ''}</span><b>${esc(j.topic)}</b>
      <div class="row"><button class="link" data-a="viewEntry" data-id="${esc(j.id)}">View</button><button class="link" data-a="editEntry" data-id="${esc(j.id)}">Edit</button><button class="link" data-a="delEntry" data-id="${esc(j.id)}">Delete</button></div></div>`).join('')}</section>`;
  },

  revisions() {
    const b = P.buckets(S.revisions, P.today());
    const tabs = [['today', 'Today'], ['overdue', 'Overdue'], ['upcoming', 'Upcoming'], ['done', 'Done']];
    const empty = { today: 'Nothing due today.', overdue: 'No overdue revisions.', upcoming: 'No upcoming revisions. Save a topic in your journal to create them.', done: 'No completed revisions yet.' };
    return `<div class="tabs">${tabs.map(([k, l]) => `<button data-a="revTab" data-v="${k}" aria-pressed="${revTab === k}">${l} ${b[k].length}</button>`).join('')}</div>
    <section class="card">${b[revTab].length ? b[revTab].map(r => revCard(r)).join('') : `<div class="muted">${empty[revTab]}</div>`}</section>`;
  },

  stats() {
    const t = P.today(), rows = studyRows(), week = weekStart(t), month = t.slice(0, 8) + '01';
    const from = period === 'week' ? week : period === 'month' ? month : '0000';
    const subjects = {};
    rows.forEach(r => { if (r.date >= from && r.date <= t) subjects[r.subject] = (subjects[r.subject] || 0) + r.sec; });
    const top = Math.max(1, ...Object.values(subjects));
    const active = new Set(rows.filter(r => r.sec > 0).map(r => r.date));
    let streak = 0, d = active.has(t) ? t : P.addDays(t, -1);
    while (active.has(d)) { streak++; d = P.addDays(d, -1); }
    const last30 = [...Array(30)].map((_, i) => P.addDays(t, i - 29));
    const studied = last30.filter(x => active.has(x)).length;
    const done = S.revisions.filter(r => r.status === 'done');
    const tile = (l, v) => `<div class="card"><div class="muted">${l}</div><div class="big">${v}</div></div>`;
    return `<div class="grid">${tile('Today', dur(sumBetween(rows, t, t)))}${tile('This week', dur(sumBetween(rows, week, t)))}${tile('This month', dur(sumBetween(rows, month, t)))}${tile('Day streak', streak)}${tile('Sessions completed', S.sessions.length)}${tile('Revisions completed', done.length)}</div>
    <section class="card"><h2>Daily study time</h2>${weekChart(rows)}</section>
    <section class="card"><h2>By subject</h2><div class="tabs">${[['week', 'Week'], ['month', 'Month'], ['all', 'All time']].map(([k, l]) => `<button data-a="period" data-v="${k}" aria-pressed="${period === k}">${l}</button>`).join('')}</div>
      ${subjectList().concat(Object.keys(subjects).filter(s => !S.subjects.includes(s))).map(s => `<div class="row between"><span>${esc(s)}</span><span class="muted">${dur(subjects[s] || 0)}</span></div><div class="bar"><i style="width:${(subjects[s] || 0) / top * 100}%"></i></div>`).join('')}</section>
    <section class="card"><h2>Consistency: ${studied} of the last 30 days</h2><div class="days">${last30.map(x => { const s = sumBetween(rows, x, x); return `<i class="${s >= S.settings.target * 60 ? 'hit' : s ? 'on' : ''}" title="${fmt(x)}: ${dur(s)}"></i>`; }).join('')}</div><div class="muted" style="margin-top:8px">Oldest first. Blue means you studied, green means you reached your target.</div></section>
    <section class="card"><h2>Recent sessions</h2>${sessionList([...S.sessions].sort((a, b) => b.ended - a.ended).slice(0, 20))}</section>`;
  },

  settings() {
    const s = S.settings, perm = 'Notification' in window ? Notification.permission : 'unsupported';
    return `<section class="card"><h2>Daily target</h2><label>Minutes per day<input id="target" type="number" min="10" max="1200" value="${s.target}"></label><button data-a="saveTarget" style="margin-top:10px">Save target</button></section>
    <section class="card"><h2>Revision intervals</h2><label>Days after the study date, separated by commas<input id="intervals" value="${s.intervals.join(', ')}"></label>
      <label class="row"><input type="checkbox" id="applyAll" style="width:auto"> Also reschedule unfinished revisions of existing topics</label>
      <div class="row" style="margin-top:10px"><button data-a="saveIntervals">Save intervals</button><button class="ghost" data-a="defaultIntervals">Use 1, 3, 7, 14, 30</button></div></section>
    <section class="card"><h2>Reminders</h2><label class="row"><input type="checkbox" id="reminders" style="width:auto"${s.reminders ? ' checked' : ''}> Send reminders</label>
      <label>Journal reminder time<input type="time" id="journalTime" value="${s.journalTime}"></label><label>Revision reminder time<input type="time" id="revisionTime" value="${s.revisionTime}"></label>
      <div class="row" style="margin-top:10px"><button data-a="saveReminders">Save reminders</button><button class="ghost" data-a="notify">Allow notifications</button></div>
      <p class="muted">Permission: ${perm === 'granted' ? 'allowed' : perm === 'denied' ? 'blocked. Change it in Android Settings, Apps, TUESLEARNER (or Chrome), Notifications.' : perm === 'default' ? 'not yet given' : 'not supported here'}</p>
      <p class="muted"><b>Limits on Android:</b> with no server, a web app cannot fire an alarm at an exact time once it is closed. Reminders arrive on time while the app is open or recently in the background. After installing, Chrome may also check now and then when the app is closed, but it chooses when, often hours late or not at all. Force-stopping the app or heavy battery saving stops this. For a reminder you can rely on, also set a daily alarm in your phone's Clock app.</p></section>
    <section class="card"><h2>Subjects</h2>${S.subjects.map(n => `<div class="row between item"><span>${esc(n)}</span><button class="link" data-a="delSubject" data-id="${esc(n)}">Remove</button></div>`).join('')}
      <label>New subject<input id="newSubject" maxlength="40"></label><button data-a="addSubject" style="margin-top:10px">Add subject</button></section>
    <section class="card"><h2>Backup</h2><p class="muted">${S.lastBackup ? 'Last backup: ' + fmt(P.today(new Date(S.lastBackup))) : 'No backup yet.'} Files save to your Downloads folder. Use the Files app to copy them to a USB drive.</p>
      <div class="row"><button data-a="exportJson">Export backup (JSON)</button><button class="ghost" data-a="exportCsv">Export history (CSV)</button></div>
      <label>Restore from a backup file<input type="file" id="import" accept=".json,application/json"></label></section>
    <p class="muted">TUESLEARNER keeps everything on this device. No account, ads or internet needed. Clearing Chrome's site data erases it, so back up weekly.</p>`;
  }
};
function sessionList(list) {
  return list.length ? list.map(s => `<div class="item row between"><div class="grow"><b>${esc(s.topic || s.subject)}</b><span class="muted">${esc(s.subject)} · ${fmt(s.date, { day: 'numeric', month: 'short' })} · ${dur(s.seconds)}</span></div><button class="link" data-a="logSession" data-id="${esc(s.id)}">Journal it</button><button class="link" data-a="delSession" data-id="${esc(s.id)}">Delete</button></div>`).join('') : '<div class="muted">No sessions yet.</div>';
}

const titles = { home: 'TUESLEARNER', timer: 'Timer', journal: 'Journal', revisions: 'Revisions', stats: 'Statistics', settings: 'Settings' };
function render() {
  shownDay = P.today();
  $('#title').textContent = titles[view];
  $('#today').textContent = fmt(shownDay, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#view').innerHTML = views[view]();
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
}
function go(v) { view = v; render(); window.scrollTo(0, 0); }

/* ---------- journal and revision actions ---------- */
function readForm() {
  const f = $('#jform'), o = {};
  ['date', 'subject', 'chapter', 'topic', 'minutes', 'learned', 'understood', 'questions', 'mistakes', 'doubts', 'tomorrow'].forEach(k => o[k] = f.querySelector('#' + k).value.trim());
  return o;
}
/* Recalculate one topic from its journal entries; returns the database operations. */
function syncTopic(topic, entries) {
  const revs = S.revisions.filter(r => r.topicId === topic.id);
  if (!entries.length) return [['topics', 'del', topic.id], ...revs.map(r => ['revisions', 'del', r.id])];
  const t = { ...topic, studyDate: entries.map(e => e.date).sort()[0] };
  const ops = [['topics', 'put', t]];
  if (t.studyDate !== topic.studyDate || !revs.length) {
    const p = P.plan(t, revs);
    p.put.forEach(r => ops.push(['revisions', 'put', r]));
    p.remove.forEach(id => ops.push(['revisions', 'del', id]));
  }
  return ops;
}
let saving = false;
async function saveEntry() {
  if (saving) return; saving = true;
  try {
    const v = readForm();
    if (!P.isDate(v.date) || v.date > P.today()) return toast('Choose today or an earlier date.');
    if (!v.topic) return toast('Enter the topic you studied.');
    const old = editing && S.journal.find(j => j.id === editing);
    const entry = { ...v, minutes: Math.min(1440, Math.max(0, Number(v.minutes) || 0)), id: old ? old.id : uid(), updated: Date.now() };
    const key = P.topicKey(v.subject, v.chapter, v.topic), names = { key, subject: v.subject, chapter: v.chapter, topic: v.topic };
    const oldTopic = old && topicOf(old.topicId), others = oldTopic ? S.journal.filter(j => j.topicId === oldTopic.id && j.id !== old.id) : [];
    let topic = S.topics.find(t => t.key === key), isNew = false;
    if (!topic && oldTopic && !others.length) topic = { ...oldTopic, ...names };           // renamed: keep its history
    else if (!topic) { topic = { id: uid(), ...names, studyDate: v.date, intervals: [...S.settings.intervals] }; isNew = true; }
    else topic = { ...topic, ...names };
    entry.topicId = topic.id;
    const ops = [['journal', 'put', entry]];
    ops.push(...syncTopic(topic, [...S.journal.filter(j => j.topicId === topic.id && j.id !== entry.id), entry]));
    if (oldTopic && oldTopic.id !== topic.id) ops.push(...syncTopic(oldTopic, others));
    await commit(ops);
    editing = draft = null; storeDraft(); render(); window.scrollTo(0, 0);
    const next = P.nextPending(S.revisions.filter(r => r.topicId === topic.id));
    toast(isNew ? `Saved. ${topic.intervals.length} revisions scheduled, first on ${fmt(next.due)}.` : 'Saved. This topic keeps one revision schedule.');
  } catch (e) { toast('Could not save. Your text is still in the form.'); console.error(e); }
  finally { saving = false; }
}
const storeDraft = () => { try { draft ? localStorage.setItem('tl-draft', JSON.stringify({ draft, editing })) : localStorage.removeItem('tl-draft'); } catch (e) {} };

async function markDone(id) {
  const r = S.revisions.find(x => x.id === id); if (!r) return;
  const changed = P.complete(topicOf(r.topicId), S.revisions.filter(x => x.topicId === r.topicId), id, P.today());
  if (!changed.length) return;
  await commit(changed.map(x => ['revisions', 'put', x])); closeSheet(); render();
  const next = P.nextPending(S.revisions.filter(x => x.topicId === r.topicId));
  toast(next ? `Revised. Next one is on ${fmt(next.due)}.` : 'Revised. All revisions of this topic are complete.');
}
async function doPostpone(id, date) {
  const r = S.revisions.find(x => x.id === id); if (!r) return;
  const changed = P.postpone(S.revisions.filter(x => x.topicId === r.topicId), id, date, P.today());
  if (!changed.length) return toast('Pick a date after today and after the current date.');
  await commit(changed.map(x => ['revisions', 'put', x])); closeSheet(); render(); toast('Moved to ' + fmt(date) + '. Later revisions moved with it.');
}
function historySheet(tid) {
  const t = topicOf(tid); if (!t) return;
  const revs = S.revisions.filter(r => r.topicId === tid).sort((a, b) => a.n - b.n);
  const lastDone = revs.filter(r => r.status === 'done').pop();
  const moves = revs.flatMap(r => (r.log || []).map(l => `Revision ${r.n} postponed on ${fmt(l.on)}: ${fmt(l.from)} to ${fmt(l.to)}`));
  sheet(`<h2>${esc(t.topic)}</h2><div class="muted">${esc(t.subject)} · ${esc(t.chapter)} · First studied ${fmt(t.studyDate)}</div>
    ${revs.map(r => `<div class="item row between"><span>Revision ${r.n}<br><span class="muted">${fmt(r.due)}</span></span><span class="pill ${r.status === 'done' ? 'done' : ''}">${r.status === 'done' ? 'Completed ' + fmt(r.doneOn) : 'Pending'}</span>${r === lastDone ? `<button class="link" data-a="undo" data-id="${esc(r.id)}">Undo</button>` : ''}</div>`).join('')}
    ${moves.length ? '<h3>Postponements</h3>' + moves.map(m => `<div class="muted">${m}</div>`).join('') : ''}
    <button class="ghost" data-a="close" style="margin-top:14px;width:100%">Close</button>`);
}

/* ---------- timer ---------- */
const elapsed = () => S.timer.banked + (S.timer.running ? Math.max(0, Date.now() - S.timer.startedAt) : 0);
const length = () => (S.timer.phase === 'work' ? S.timer.work : S.timer.rest) * 60000;
const display = () => S.timer.mode === 'sw' ? elapsed() : length() - elapsed();
const durations = x => x.mode === 'p25' ? [25, 5] : x.mode === 'p50' ? [50, 10] : [x.custom, x.customRest];
const setTimer = patch => setMeta('timer', { ...S.timer, ...patch });
const fresh = (patch = {}) => setTimer({ phase: 'work', running: false, banked: 0, startedAt: 0, runId: '', ...patch });
/* The session id is the run id, so one run can never be saved twice. */
async function saveSession(ms, ended) {
  const x = S.timer, seconds = Math.round(ms / 1000);
  if (seconds < 60) { toast('Sessions under 1 minute are not saved.'); return false; }
  const s = { id: x.runId, date: x.date, subject: x.subject, chapter: x.chapter.trim(), topic: x.topic.trim(), seconds, ended, mode: x.mode };
  await DB.batch([['sessions', 'put', s]]);
  S.sessions = [...S.sessions.filter(a => a.id !== s.id), s];
  return true;
}
let ticking = false, audio = null, lock = null;
function beep() {
  try {
    [0, .35, .7].forEach(at => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.value = .15; o.connect(g).connect(audio.destination); o.start(audio.currentTime + at); o.stop(audio.currentTime + at + .2); });
  } catch (e) {}
  navigator.vibrate?.([300, 150, 300]);
}
async function keepAwake(on) {
  try { if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => lock = null; } else if (!on && lock) { await lock.release(); lock = null; } } catch (e) {}
}
async function tick() {
  if (ticking) return; ticking = true;
  try {
    const x = S.timer;
    if (x.running && x.mode !== 'sw' && elapsed() >= length()) {
      const ended = x.startedAt + length() - x.banked;
      if (x.phase === 'work') {
        await saveSession(length(), ended);
        // the break counts from the moment study ended, even if the app was closed then
        await (x.rest > 0 ? setTimer({ phase: 'rest', banked: 0, startedAt: ended }) : fresh());
        notify('Study session saved', 'Time for a break.', 'timer'); toast('Session saved. Break started.');
      } else { await fresh(); notify('Break over', 'Start the next session when ready.', 'timer'); toast('Break over.'); }
      beep(); if (view !== 'journal' && view !== 'settings') render();
    }
    const c = $('#clock'); if (c) c.textContent = clock(display());
    keepAwake(S.timer.running && !document.hidden);
    if (P.today() !== shownDay && view !== 'journal' && view !== 'settings') render();
  } finally { ticking = false; }
}

/* ---------- reminders ---------- */
async function notify(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, tag, icon: 'icon-192.png', badge: 'icon-192.png' });
    else new Notification(title, { body, tag });
    return true;
  } catch (e) { return false; }
}
async function checkReminders() {
  if (!S.settings.reminders) return;
  const now = new Date(), t = P.today(now), hm = now.toTimeString().slice(0, 5);
  const fire = async (kind, time, title, body) => {
    if (hm < time || S.sent[kind] === t) return;
    await setMeta('sent', { ...S.sent, [kind]: t });
    if (!await notify(title, body, kind)) toast(title + '. ' + body);
  };
  const b = P.buckets(S.revisions, t), n = b.today.length + b.overdue.length;
  if (n) await fire('revision', S.settings.revisionTime, 'Revision due', `${n} topic${n > 1 ? 's' : ''} waiting.`);
  if (!S.journal.some(j => j.date === t)) await fire('journal', S.settings.journalTime, 'Study journal', "Write today's entry.");
}

/* ---------- backup ---------- */
async function saveFile(name, text, type) {
  if (window.claude?.use) {
    const d = await window.claude.use('downloads');
    if (!d) { toast('Saving files is not available in this view. Use the installed app.'); return false; }
    try { await d.save({ filename: name, data: text }); return true; } catch (e) { toast('File was not saved.'); return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); return true;
}
async function exportJson() {
  const data = { app: 'TUESLEARNER', version: 1, exportedAt: new Date().toISOString(), journal: S.journal, sessions: S.sessions, topics: S.topics, revisions: S.revisions, settings: S.settings, subjects: S.subjects };
  if (await saveFile(`tueslearner-backup-${P.today()}.json`, JSON.stringify(data, null, 1), 'application/json')) { await setMeta('lastBackup', Date.now()); render(); toast('Backup exported.'); }
}
async function exportCsv() {
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const head = ['Type', 'Date', 'Subject', 'Chapter', 'Topic', 'Minutes', 'Learned', 'Understood', 'Questions solved', 'Mistakes', 'Doubts', 'Tomorrow'];
  const rows = [...S.journal.map(j => ['Journal', j.date, j.subject, j.chapter, j.topic, j.minutes, j.learned, j.understood, j.questions, j.mistakes, j.doubts, j.tomorrow]),
    ...S.sessions.map(s => ['Timer', s.date, s.subject, s.chapter, s.topic, Math.round(s.seconds / 60)])].sort((a, b) => a[1].localeCompare(b[1]));
  if (await saveFile(`tueslearner-history-${P.today()}.csv`, '\ufeff' + [head, ...rows].map(r => head.map((_, i) => cell(r[i])).join(',')).join('\r\n'), 'text/csv')) toast('CSV exported.');
}
/* Check and rebuild every record, so a damaged file cannot corrupt the app. */
function cleanBackup(d) {
  const need = ok => { if (!ok) throw new Error('invalid'); };
  need(d && d.app === 'TUESLEARNER' && d.version === 1 && ['journal', 'sessions', 'topics', 'revisions', 'subjects'].every(k => Array.isArray(d[k])));
  const str = v => String(v ?? ''), num = v => Number.isFinite(Number(v)) ? Number(v) : 0, id = v => { need(typeof v === 'string' && v); return v; }, date = v => { need(P.isDate(v)); return v; };
  const names = o => ({ subject: str(o.subject), chapter: str(o.chapter), topic: str(o.topic) });
  const topics = d.topics.map(t => ({ id: id(t.id), ...names(t), key: P.topicKey(t.subject, t.chapter, t.topic), studyDate: date(t.studyDate), intervals: P.parseIntervals((t.intervals || []).join(',')) || [...P.DEFAULT_INTERVALS] }));
  need(new Set(topics.map(t => t.key)).size === topics.length);
  const ids = new Set(topics.map(t => t.id));
  const s = d.settings || {}, time = (v, f) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : f;
  return {
    topics,
    journal: d.journal.map(j => ({ id: id(j.id), topicId: str(j.topicId), date: date(j.date), ...names(j), minutes: num(j.minutes), updated: num(j.updated), learned: str(j.learned), understood: str(j.understood), questions: str(j.questions), mistakes: str(j.mistakes), doubts: str(j.doubts), tomorrow: str(j.tomorrow) })),
    sessions: d.sessions.map(x => ({ id: id(x.id), date: date(x.date), ...names(x), seconds: num(x.seconds), ended: num(x.ended), mode: str(x.mode) })),
    revisions: d.revisions.filter(r => ids.has(r.topicId)).map(r => { const n = num(r.n); need(Number.isInteger(n) && n > 0); return { id: `${r.topicId}:${n}`, topicId: r.topicId, n, due: date(r.due), shift: num(r.shift), status: r.status === 'done' ? 'done' : 'pending', doneOn: r.status === 'done' ? date(r.doneOn) : null,
      log: (r.log || []).map(l => ({ on: date(l.on), from: date(l.from), to: date(l.to) })), undo: (r.undo || []).map(u => ({ id: str(u.id), due: date(u.due), shift: num(u.shift) })) }; }),
    subjects: [...new Set(d.subjects.map(str).filter(Boolean))],
    settings: { target: Math.min(1200, Math.max(10, num(s.target) || 240)), intervals: P.parseIntervals((s.intervals || []).join(',')) || [...P.DEFAULT_INTERVALS], journalTime: time(s.journalTime, '21:00'), revisionTime: time(s.revisionTime, '18:00'), reminders: s.reminders !== false }
  };
}
async function importFile(file) {
  let data;
  try { data = cleanBackup(JSON.parse(await file.text())); } catch (e) { return toast('That is not a valid TUESLEARNER backup. Nothing was changed.'); }
  ask(`Replace everything on this device with the backup (${data.journal.length} journal entries, ${data.sessions.length} sessions)?`, 'Replace my data', async () => {
    const ops = ['journal', 'sessions', 'topics', 'revisions'].flatMap(s => [[s, 'clear'], ...data[s].map(r => [s, 'put', r])]);
    ops.push(metaOp('settings', data.settings), metaOp('subjects', data.subjects), metaOp('timer', { ...IDLE }), metaOp('sent', {}));
    try { await commit(ops); editing = draft = null; storeDraft(); render(); toast('Backup restored.'); }
    catch (e) { toast('Restore failed. Your old data is unchanged.'); }
  });
}

/* ---------- events ---------- */
const actions = {
  nav: el => go(el.dataset.v),
  settings: () => go('settings'),
  close: closeSheet,
  confirm: async () => { const f = pendingConfirm; closeSheet(); await f?.(); },
  revTab: el => { revTab = el.dataset.v; render(); },
  period: el => { period = el.dataset.v; render(); },
  done: el => markDone(el.dataset.id),
  history: el => historySheet(el.dataset.id),
  undo: el => {
    const r = S.revisions.find(x => x.id === el.dataset.id), changed = P.undo(S.revisions.filter(x => x.topicId === r.topicId), r.id);
    return commit(changed.map(x => ['revisions', 'put', x])).then(() => { render(); historySheet(r.topicId); });
  },
  postpone: el => {
    const r = S.revisions.find(x => x.id === el.dataset.id), now = P.today(), base = r.due > now ? r.due : now;
    sheet(`<h2>Postpone revision ${r.n}</h2><div class="muted">Now scheduled for ${fmt(r.due)}</div>
      <div class="row" style="margin-top:10px">${[1, 3, 7].map(n => `<button data-a="moveTo" data-id="${esc(r.id)}" data-v="${P.addDays(base, n)}">+${n} day${n > 1 ? 's' : ''}</button>`).join('')}</div>
      <label>Or choose a date<input type="date" id="newDue" min="${P.addDays(base, 1)}" value="${P.addDays(base, 1)}"></label>
      <div class="row" style="margin-top:10px"><button class="ghost grow" data-a="close">Cancel</button><button class="grow" data-a="moveCustom" data-id="${esc(r.id)}">Move to date</button></div>`);
  },
  moveTo: el => doPostpone(el.dataset.id, el.dataset.v),
  moveCustom: el => doPostpone(el.dataset.id, $('#newDue').value),
  mode: async el => {
    if (S.timer.running || S.timer.banked) return toast('Finish or reset the current timer first.');
    const x = { ...S.timer, mode: el.dataset.v }, [work, rest] = durations(x);
    await fresh({ mode: x.mode, work, rest }); render();
  },
  start: async () => {
    try { audio = audio || new AudioContext(); audio.resume(); } catch (e) {}
    const x = S.timer, first = !x.banked && x.phase === 'work';
    const [work, rest] = first ? durations(x) : [x.work, x.rest];
    await setTimer({ running: true, startedAt: Date.now(), work, rest, runId: first ? uid() : x.runId, date: first ? P.today() : x.date }); render();
  },
  pause: async () => { await setTimer({ running: false, banked: elapsed() }); render(); },
  reset: () => {
    const go_ = async () => { await fresh(); render(); };
    if (S.timer.phase === 'work' && elapsed() >= 60000) ask(`Discard ${dur(elapsed() / 1000)} of study without saving?`, 'Discard', go_); else go_();
  },
  finish: async () => { const ms = S.timer.mode === 'sw' ? elapsed() : Math.min(elapsed(), length()); const ok = await saveSession(ms, Date.now()); if (!ok) return; await fresh(); render(); toast('Session saved.'); },
  skip: async () => { await fresh(); render(); },
  logSession: el => {
    const s = S.sessions.find(x => x.id === el.dataset.id);
    const mins = S.sessions.filter(x => x.date === s.date && P.topicKey(x.subject, x.chapter, x.topic) === P.topicKey(s.subject, s.chapter, s.topic)).reduce((a, x) => a + x.seconds, 0);
    editing = null; draft = { date: s.date, subject: s.subject, chapter: s.chapter, topic: s.topic, minutes: Math.round(mins / 60) }; storeDraft(); go('journal');
  },
  delSession: el => ask('Delete this study session?', 'Delete', async () => { await commit([['sessions', 'del', el.dataset.id]]); render(); }),
  viewEntry: el => {
    const j = S.journal.find(x => x.id === el.dataset.id);
    const rows = [['Time spent', dur((j.minutes || 0) * 60)], ['What I learned', j.learned], ['What I understood', j.understood], ['Questions solved', j.questions], ['Mistakes I made', j.mistakes], ['Doubts I have', j.doubts], ['To study tomorrow', j.tomorrow]];
    sheet(`<h2>${esc(j.topic)}</h2><div class="muted">${fmt(j.date)} · ${esc(j.subject)} · ${esc(j.chapter)}</div>${rows.map(([k, v]) => `<div class="item"><span class="muted">${k}</span><div style="white-space:pre-wrap">${esc(v) || '-'}</div></div>`).join('')}<div class="row"><button class="ghost grow" data-a="close">Close</button><button class="grow" data-a="history" data-id="${esc(j.topicId)}">Revision history</button></div>`);
  },
  editEntry: el => { editing = el.dataset.id; draft = null; storeDraft(); render(); window.scrollTo(0, 0); },
  clearForm: () => { editing = draft = null; storeDraft(); render(); },
  delEntry: el => {
    const j = S.journal.find(x => x.id === el.dataset.id), rest = S.journal.filter(x => x.topicId === j.topicId && x.id !== j.id);
    ask(rest.length ? 'Delete this journal entry?' : 'Delete this entry? It is the only one for this topic, so its revision schedule and history are deleted too.', 'Delete', async () => {
      const t = topicOf(j.topicId);
      await commit([['journal', 'del', j.id], ...(t ? syncTopic(t, rest) : [])]);
      if (editing === j.id) { editing = draft = null; storeDraft(); } render(); toast('Entry deleted.');
    });
  },
  saveTarget: async () => { const n = Number($('#target').value); if (!(n >= 10 && n <= 1200)) return toast('Enter 10 to 1200 minutes.'); await setMeta('settings', { ...S.settings, target: Math.round(n) }); toast('Target saved.'); },
  defaultIntervals: () => { $('#intervals').value = P.DEFAULT_INTERVALS.join(', '); toast('Press Save intervals to apply.'); },
  saveIntervals: async () => {
    const list = P.parseIntervals($('#intervals').value);
    if (!list) return toast('Use up to 10 increasing whole numbers, such as 1, 3, 7.');
    const all = $('#applyAll').checked, ops = [metaOp('settings', { ...S.settings, intervals: list })];
    if (all) S.topics.forEach(t => {
      const nt = { ...t, intervals: list }, revs = S.revisions.filter(r => r.topicId === t.id), p = P.plan(nt, revs);
      ops.push(['topics', 'put', nt]);
      p.put.forEach(r => { if (!revs.some(o => o.id === r.id) && r.due <= P.today()) { const due = P.addDays(P.today(), 1); r.shift += P.diffDays(r.due, due); r.due = due; } ops.push(['revisions', 'put', r]); });
      p.remove.forEach(i => ops.push(['revisions', 'del', i]));
    });
    await commit(ops); render(); toast(all ? 'Intervals saved and schedules updated.' : 'Intervals saved for new topics.');
  },
  saveReminders: async () => {
    await setMeta('settings', { ...S.settings, reminders: $('#reminders').checked, journalTime: $('#journalTime').value || '21:00', revisionTime: $('#revisionTime').value || '18:00' });
    await setMeta('sent', {}); toast('Reminders saved.');
  },
  notify: async () => {
    if (!('Notification' in window)) return toast('Notifications are not supported here. Use the installed app.');
    const result = await Notification.requestPermission(); render();
    if (result === 'granted') { await backgroundCheck(); if (!await notify('TUESLEARNER', 'Notifications are on.', 'test')) toast('Permission given.'); }
    else toast('Notifications were not allowed here.');
  },
  addSubject: async () => {
    const n = $('#newSubject').value.trim().replace(/\s+/g, ' ');
    if (!n) return toast('Type a subject name.');
    if (S.subjects.some(s => P.norm(s) === P.norm(n))) return toast('That subject already exists.');
    await setMeta('subjects', [...S.subjects, n]); render();
  },
  delSubject: el => {
    if (S.subjects.length === 1) return toast('Keep at least one subject.');
    ask(`Remove "${el.dataset.id}" from the list? Saved history stays.`, 'Remove', async () => { await setMeta('subjects', S.subjects.filter(s => s !== el.dataset.id)); render(); });
  },
  exportJson, exportCsv
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (el) Promise.resolve(actions[el.dataset.a]?.(el)).catch(err => { console.error(err); toast('Something went wrong. Please try again.'); });
});
document.addEventListener('submit', e => { e.preventDefault(); saveEntry(); });
document.addEventListener('input', e => {
  if (e.target.closest('#jform')) { draft = readForm(); storeDraft(); }
  if (e.target.id === 'search') { const q = e.target.value.toLowerCase(); document.querySelectorAll('.entry').forEach(el => el.hidden = !el.textContent.toLowerCase().includes(q)); }
});
document.addEventListener('change', async e => {
  const id = e.target.id, val = e.target.value;
  if (['tSubject', 'tChapter', 'tTopic'].includes(id)) await setTimer({ [id.slice(1).toLowerCase()]: val });
  if (id === 'custom' || id === 'customRest') {
    const n = Math.round(Math.min(id === 'custom' ? 300 : 60, Math.max(id === 'custom' ? 1 : 0, Number(val) || 0)));
    await setTimer({ [id]: n, [id === 'custom' ? 'work' : 'rest']: n }); e.target.value = n; const c = $('#clock'); if (c) c.textContent = clock(display());
  }
  if (id === 'import' && e.target.files[0]) { await importFile(e.target.files[0]); e.target.value = ''; }
});
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await load(); await tick(); if (view !== 'journal' && view !== 'settings') render(); checkReminders();
});

/* ---------- start ---------- */
async function backgroundCheck() {
  try { const reg = await navigator.serviceWorker?.ready; await reg?.periodicSync?.register('tl-reminders', { minInterval: 6 * 3600 * 1000 }); } catch (e) {}
}
(async function () {
  persistent = await DB.open();
  await load();
  try { const d = JSON.parse(localStorage.getItem('tl-draft')); if (d) { draft = d.draft; editing = S.journal.some(j => j.id === d.editing) ? d.editing : null; } } catch (e) {}
  render();
  await tick(); setInterval(tick, 500);
  checkReminders(); setInterval(checkReminders, 30000);
  try { navigator.storage?.persist?.(); } catch (e) {}
  if (!window.claude && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').then(() => { if ('Notification' in window && Notification.permission === 'granted') backgroundCheck(); }).catch(() => toast('Offline setup failed. Reload while online.'));
  }
})();
})();
