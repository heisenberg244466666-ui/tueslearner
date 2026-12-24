/* Pure date and revision logic. Used by the app and the service worker.
   Dates are calendar strings "YYYY-MM-DD", so changing timezone never moves a saved date. */
(function (root) {
  'use strict';
  const DEFAULT_INTERVALS = [1, 3, 7, 14, 30];
  const pad = n => String(n).padStart(2, '0');
  const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const addDays = (s, n) => new Date(toUTC(s) + n * 86400000).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;
  const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const topicKey = (subject, chapter, topic) => JSON.stringify([norm(subject), norm(chapter), norm(topic)]);

  function parseIntervals(text) {
    const parts = String(text).split(',').map(x => x.trim()).filter(Boolean);
    const nums = parts.map(Number);
    const ok = nums.length >= 1 && nums.length <= 10 &&
      nums.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 730 && (i === 0 || n > nums[i - 1]));
    return ok ? nums : null;
  }

  /* Build the full set of revisions for a topic. The id "topicId:number" is fixed,
     so saving again can only overwrite a record, never duplicate it.
     Completed revisions are never changed. */
  function plan(topic, existing) {
    const byN = new Map(existing.map(r => [r.n, r]));
    const put = [], remove = [];
    let last = topic.studyDate;
    topic.intervals.forEach((days, i) => {
      const n = i + 1, old = byN.get(n);
      if (old && old.status === 'done') { last = old.due; return; }
      const shift = old ? old.shift || 0 : 0;
      let due = addDays(topic.studyDate, days + shift);
      if (due <= last) due = addDays(last, 1);
      last = due;
      put.push({ id: `${topic.id}:${n}`, topicId: topic.id, n, due, shift,
        status: 'pending', doneOn: null, log: old ? old.log || [] : [] });
    });
    existing.forEach(r => { if (r.n > topic.intervals.length && r.status !== 'done') remove.push(r.id); });
    return { put, remove };
  }

  /* The next unfinished revision of a topic (the only one that can be due). */
  const nextPending = revs => revs.filter(r => r.status === 'pending').sort((a, b) => a.n - b.n)[0] || null;

  /* Mark done. If you revised so late that the following revision is already due,
     it moves forward by the normal gap so two revisions never land on one day. */
  function complete(topic, revs, id, on) {
    const list = revs.map(r => ({ ...r })).sort((a, b) => a.n - b.n);
    const cur = nextPending(list);
    if (!cur || cur.id !== id) return [];
    cur.status = 'done'; cur.doneOn = on; cur.undo = [];
    let prev = cur, floor = on;
    for (const r of list.filter(x => x.status === 'pending')) {
      if (r.due > floor) break;
      const gap = Math.max(1, (topic.intervals[r.n - 1] || 0) - (topic.intervals[prev.n - 1] || 0));
      const due = addDays(floor, gap);
      cur.undo.push({ id: r.id, due: r.due, shift: r.shift || 0 });
      r.shift = (r.shift || 0) + diffDays(r.due, due); r.due = due;
      prev = r; floor = due;
    }
    const changed = new Set([cur.id, ...cur.undo.map(u => u.id)]);
    return list.filter(r => changed.has(r.id));
  }

  /* Reverse the most recent completion. */
  function undo(revs, id) {
    const done = revs.filter(r => r.status === 'done').sort((a, b) => b.n - a.n)[0];
    if (!done || done.id !== id) return [];
    const out = [{ ...done, status: 'pending', doneOn: null, undo: [] }];
    (done.undo || []).forEach(u => {
      const r = revs.find(x => x.id === u.id);
      if (r && r.status === 'pending') out.push({ ...r, due: u.due, shift: u.shift });
    });
    return out;
  }

  /* Move this revision and all later ones by the same number of days. */
  function postpone(revs, id, newDue, on) {
    const cur = nextPending(revs);
    if (!cur || cur.id !== id || !isDate(newDue) || newDue <= cur.due || newDue <= on) return [];
    const delta = diffDays(cur.due, newDue);
    return revs.filter(r => r.status === 'pending' && r.n >= cur.n).map(r => ({
      ...r, due: addDays(r.due, delta), shift: (r.shift || 0) + delta,
      log: r.id === id ? [...(r.log || []), { on, from: r.due, to: newDue }] : r.log || []
    }));
  }

  /* Groups for the lists: today and overdue show one revision per topic. */
  function buckets(revisions, on) {
    const by = new Map();
    revisions.forEach(r => { if (!by.has(r.topicId)) by.set(r.topicId, []); by.get(r.topicId).push(r); });
    const out = { today: [], overdue: [], upcoming: [], done: [] };
    by.forEach(list => {
      const next = nextPending(list);
      list.forEach(r => {
        if (r.status === 'done') out.done.push(r);
        else if (r.due > on) out.upcoming.push(r);
        else if (r === next) (r.due === on ? out.today : out.overdue).push(r);
      });
    });
    out.today.sort((a, b) => a.n - b.n);
    out.overdue.sort((a, b) => a.due.localeCompare(b.due));
    out.upcoming.sort((a, b) => a.due.localeCompare(b.due) || a.n - b.n);
    out.done.sort((a, b) => b.doneOn.localeCompare(a.doneOn) || b.n - a.n);
    return out;
  }

  root.Plan = { DEFAULT_INTERVALS, today, addDays, diffDays, isDate, norm, topicKey,
    parseIntervals, plan, nextPending, complete, undo, postpone, buckets };
})(typeof self !== 'undefined' ? self : globalThis);
