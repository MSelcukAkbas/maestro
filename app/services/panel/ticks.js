// Zamanlı işler: bekleyen ayar değişikliklerinin uygulanması, zaman çizelgesi örneklemesi ve bekçi.
// Zamanlayıcılar index.js'te kurulur; bu dosya yalnızca tik fonksiyonlarını verir.
const store = require('../core/store');
const { discovery } = require('../../agent');
const {
  settings, manager, timeline, meter, watch, presence, pending, ops,
  sharedConfigDir, findSession, sessionStatus, pushEvent, runningLead, pasteTo, lastQuota, trustsDir,
  USER_TL, watchCfg, whenStopped,
} = require('./context');
const { launchSession } = require('./launch');
const { hasDelivery } = require('./delivery');
const { memberSnapshot } = require('./members');

function pendingTick() {
  const live = discovery.liveSessions(sharedConfigDir());
  for (const [sid, p] of pending.entries()) {
    const found = findSession(store.loadGroups(), sid);
    // Çıkarılan ya da kapanan üye: değişiklik kayıtta, sonraki açılışta uygulanır.
    if (!found || found.session.removed || !manager.has(sid)) {
      pending.remove(sid);
      continue;
    }
    const { group, session } = found;
    const pty = manager.get(sid);
    const idle = sessionStatus(session, live).status === 'idle' && ops.free(sid) && !hasDelivery(group.id, sid, true)
      && Date.now() - ((pty && pty.lastInputAt) || 0) > 30000;
    if (!pending.ready(p, meter.sessionInfo(sid), idle)) continue;
    pending.remove(sid);
    const what = [p.model ? `model ${p.model}` : '', p.effort ? `effort ${p.effort}` : '', p.perm ? `izin ${p.perm}` : '', p.caps ? 'yetenekler' : ''].filter(Boolean).join(', ') || 'ayar';
    pushEvent(`${session.name}: ${what} için kaldığı yerden yeniden açılıyor.`, 'panel', group.id);
    manager.stop(sid);
    whenStopped(sid, (err) => {
      if (err) return console.error(`[panel] ${session.name}:`, err.message);
      try { launchSession(group, session, { resume: true }); } catch (e) { console.error(`[panel] ${session.name}:`, e.message); }
    });
  }
}

// Önceki çalışma düzgün kapanmadıysa açık kalan izler panelin son ayakta olduğu ana "kapalı" olarak kapatılır.
// Düzgün kapanışta izler zaten "kapalı"dır; record aynı durumu yeniden yazmaz.
let gapClosed = false;
function closeGap() {
  gapClosed = true;
  const t = timeline.lastAlive;
  if (!t) return;
  for (const g of store.loadGroups()) {
    let changed = false;
    for (const s of g.sessions) if (timeline.record(g.id, s.id, 'off', t)) changed = true;
    if (changed) timeline.save(g.id);
  }
  if (timeline.record(USER_TL, 'user', 'off', t)) timeline.save(USER_TL);
}

function sampleTimeline() {
  if (!gapClosed) closeGap();
  timeline.beat();
  let live;
  try { live = discovery.liveSessions(sharedConfigDir()); } catch { return; }
  for (const g of store.viewGroups()) {
    let changed = false;
    for (const s of g.sessions) {
      if (timeline.record(g.id, s.id, sessionStatus(s, live).status)) changed = true;
    }
    if (changed) timeline.save(g.id);
  }
  // Kullanıcının başında olup olmadığı tek bir izde tutulur; grupların "sıra sende" süresi buna göre ayrılır.
  const u = presence.status();
  if (u && timeline.record(USER_TL, 'user', u.s, u.t)) timeline.save(USER_TL);
}

// Bekçi: dakikada bir kuralları değerlendirir. Proje kararı gerektiren durumları şefe yapıştırır; panel ortamıyla ilgili
// hamle adaylarında kural varsayılanını uygular. Kota, son ölçümden (en çok 10 dk eski) okunur.
const HOLD_SUGGEST = 30 * 60 * 1000;

function applyDecisions(cands, cfg) {
  for (const cand of cands) {
    if (!ops.free(cand.sid)) continue;
    const opt = cand.options.find((o) => o.id === cand.def);
    const text = `${cand.name}: ${cand.why} → ${opt.text} (karar: kural)`;
    const log = { key: `op:${cand.sid}`, level: 'normal', kind: 'karar' };
    if (!cfg.act) {
      ops.hold(cand.sid, HOLD_SUGGEST);
      pushEvent(`Öneri: ${text}`.slice(0, 300), 'bekci', cand.gid, log);
      continue;
    }
    if (ops.add({ sid: cand.sid, gid: cand.gid, kind: opt.kind, accountId: opt.accountId || null, then: opt.then || null, why: cand.why, by: 'kural' })) {
      pushEvent(text.slice(0, 300), 'bekci', cand.gid, log);
    }
  }
}

function watchTick() {
  const cfg = watchCfg();
  if (!cfg.enabled) return;
  const groups = store.loadGroups().filter((g) => g.sessions.some((s) => !s.removed && manager.has(s.id)));
  if (!groups.length) return;
  const live = discovery.liveSessions(sharedConfigDir());
  const input = {
    groups: groups.map((g) => ({
      group: g,
      lead: runningLead(g),
      members: memberSnapshot(g, live).map((m) => ({ session: m.session, status: m.status, info: m.info })),
    })),
    quota: lastQuota() && Date.now() - lastQuota().fetchedAt < 10 * 60 * 1000 ? lastQuota() : null,
    accounts: settings.accounts, settings, cfg,
    leadStatus: (lead) => sessionStatus(lead, live).status,
    canHost: (accountId, group) => {
      const project = store.loadProjects().find((p) => p.id === group.projectId);
      return !project || trustsDir(accountId, project.path);
    },
  };
  const { sends, cands, found } = watch.tick(input);
  // Şefe yazılacak (proje kararı gerektiren) yeni bulgular karar geçmişine ve bildirim kutusuna düşer.
  for (const f of found) pushEvent(f.text.slice(0, 300), 'bekci', f.gid, { key: f.key, level: f.level, lead: true });
  for (const m of sends) {
    const g = groups.find((x) => x.id === m.gid);
    if (m.held) pushEvent(`${g ? g.name : m.gid} (şef şu an mesaj alamıyor): ${m.text}`.slice(0, 300), 'bekci', m.gid);
    else pasteTo(m.lead, m.text);
  }
  applyDecisions(cands, cfg);
}

module.exports = { pendingTick, sampleTimeline, watchTick };
