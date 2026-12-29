// Reports, for the people who run Wifq. The number behind a report is never shown here:
// it can be stopped without anyone reading it. db comes from lib/db.mjs.
export const listReports = (db, v) => db.tx(async () => {
  const out = [];
  for (const r of await db.all('SELECT * FROM report ORDER BY at DESC')) out.push({
    id: r.id, date: new Date(r.at).toISOString().slice(0, 16).replace('T', ' '), ...v.open(r.id, 'report', r.body),
    reports: (await db.get('SELECT count(DISTINCT by_mac) n FROM report WHERE about=?', r.about)).n,
    stopped: !!await db.get('SELECT 1 FROM stopped WHERE mac=?', r.about),
  });
  return out;
}, { read: true });
// Signs the reported number out everywhere, turns its codes off and refuses it from now on.
export const stop = (db, id, now = Date.now()) => db.tx(async () => {
  const r = await db.get('SELECT about FROM report WHERE id=?', id), { run } = db, family = '(SELECT id FROM person WHERE phone_mac=?)';
  if (!r) return false;
  await run('INSERT OR IGNORE INTO stopped VALUES(?,?)', r.about, now);
  await run(`DELETE FROM device WHERE person IN ${family}`, r.about); await run(`DELETE FROM session WHERE person IN ${family}`, r.about);
  await run('UPDATE person SET paused=1 WHERE phone_mac=?', r.about);
  await run(`UPDATE pair SET state='declined' WHERE state='waiting' AND (low IN ${family} OR high IN ${family})`, r.about, r.about);
  return true;
});
export const allow = (db, id) => db.tx(async () => {
  const r = await db.get('SELECT about FROM report WHERE id=?', id);
  return !!r && await db.run('DELETE FROM stopped WHERE mac=?', r.about) > 0;
});
