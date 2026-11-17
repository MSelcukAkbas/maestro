// Ölçüm: üyelerin bağlamını, büyüme hızını, compact'larını ve hatalı tool serilerini izler; oturumda gerçekleşen model,
// effort, önbellek durumu ve skill listesi (sessionInfo) buradan okunur. Bekçi bu veriyle karar verir.
const agent = require('../../agent');

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];
// Varsayım: abonelik kotası token türlerini API fiyat oranlarıyla tartar (Fable fiyatı bilinmediği için Opus'unki).
// Birim ≈ API eşdeğeri $.
const PRICE_IN = { opus: 5, sonnet: 3, haiku: 1, fable: 5 };
const MULT = { in: 1, out: 5, cw: 1.25, cr: 0.1 };
// Maliyet tahmininin sabit oranları. Compact değerleri bu makinedeki 216 gerçek compact'ın (50k üstü) ortancasıdır.
//  moveShare: taşımada yeni hesabın yeniden yazdığı bağlam payı; compactKeep: özetin eski bağlama oranı;
//  base: compact sonrası (ve yeni oturumda) bağlama eklenen sabit kısım (sistem istemi, tool'lar, yeniden eklenen
//  dosyalar); summaryShare: özet çıktısının eski bağlama oranı; cwShare: compact sonrası ilk turda yeniden yazılan pay.
const RATIOS = { moveShare: 1, compactKeep: 0.073, base: 61000, summaryShare: 0.018, cwShare: 0.5 };

const MAX_TURNS = 40;
const CTX_KEEP = 2 * 3600 * 1000;
const RECENT_ERR = 30 * 60 * 1000;
const IDLE_COMPACT_GAP = 20 * 60 * 1000;
// Kullanıcının reddettiği ya da kestiği tool çağrıları modelin takıldığını göstermez; hata serisini ne artırır ne sıfırlar.
const NOT_STUCK = /^(Permission for this action was denied|The user doesn't want to proceed|\[Request interrupted by user|\[Tool call interrupted|The server-side auto mode classifier)/;

function family(model) {
  const m = String(model || '');
  return FAMILIES.find((f) => m.includes(f)) || null;
}

function units(tok) {
  let u = 0;
  for (const [f, t] of Object.entries(tok || {})) {
    const p = PRICE_IN[f] || PRICE_IN.opus;
    u += p * (t.in * MULT.in + t.out * MULT.out + t.cw * MULT.cw + t.cr * MULT.cr) / 1e6;
  }
  return u;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((x) => (x && x.text) || '').join(' ') : '';
}

// Konuşma dosyasının ölçüm durumu (core/transcript.js okur, satırları readObj'a verir).
function newReader(offset = 0) {
  return {
    offset, rest: '', seen: new Set(), turns: [], compacts: [],
    fam: null, ctx: 0, lastTurnAt: null, lastToolAt: null, errStreak: 0, errTimes: [],
  };
}
// j: konuşma kaydının ayrıştırılmış bir satırı.
function readObj(r, j) {
  const ts = j.timestamp ? Date.parse(j.timestamp) : null;
  if (j.type === 'system' && j.subtype === 'compact_boundary') {
    const m = j.compactMetadata || {};
    // Claude Code'un boşta compact'ı (önbellek düşmeden önce) kayıtta "auto" görünür; uzun bir sessizliğin ardından gelen
    // otomatik compact bağlam sınırından değil boşluktan sayılır. Bekçinin "2 compact → yenile" sayacına girmez.
    const idle = m.trigger === 'auto' && !!r.lastTurnAt && !!ts && ts - r.lastTurnAt >= IDLE_COMPACT_GAP;
    r.compacts.push({ ts: ts || Date.now(), trigger: m.trigger || null, idle, pre: Number(m.preTokens) || 0, post: Number(m.postTokens) || 0 });
    // Compact sonrası ilk tura kadar bağlam tahminidir: özet (postTokens) + yeniden eklenen sabit kısım (RATIOS.base).
    // Yoksa eski bağlam büyük görünmeye devam eder ve aynı üyeye yeniden hamle önerilir.
    if (Number(m.postTokens)) {
      r.ctx = Number(m.postTokens);
      r.ctxEstimated = true;
    }
    return;
  }
  // Oturumun gördüğü skill listesi (ad + açıklama); yetenek kataloğu ve maliyet tahmini buradan öğrenilir.
  if (j.type === 'attachment' && j.attachment && j.attachment.type === 'skill_listing') {
    r.skillListing = j.attachment;
    // Oturumun bağlamındaki son liste: istenen skill ayarı uygulandı mı karşılaştırması için.
    if (!j.isSidechain && Array.isArray(j.attachment.names)) r.lastSkills = { names: j.attachment.names, ts: ts || Date.now() };
    return;
  }
  if (j.type === 'user' && j.message) {
    const c = j.message.content;
    if (j.isCompactSummary) return;
    if (Array.isArray(c)) {
      for (const x of c) {
        if (!x || x.type !== 'tool_result') continue;
        if (x.is_error && NOT_STUCK.test(resultText(x.content).trim())) continue;
        if (x.is_error) {
          r.errStreak++;
          r.errTimes.push(ts || Date.now());
          if (r.errTimes.length > 50) r.errTimes.shift();
        } else r.errStreak = 0;
      }
    }
    return;
  }
  if (j.type !== 'assistant' || !j.message) return;
  const m = j.message;
  const fam = family(m.model);
  if (fam && !j.isSidechain) r.fam = fam;
  if (typeof j.effort === 'string' && !j.isSidechain) r.effort = j.effort;
  if (Array.isArray(m.content) && m.content.some((x) => x && x.type === 'tool_use') && ts) r.lastToolAt = ts;
  const u = m.usage;
  if (!u || !fam) return;
  const ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
  if (ctx > 0 && !j.isSidechain) {
    r.ctx = ctx;
    r.ctxEstimated = false;
  }
  // Önbellek ömrü: tur önbelleğe hangi süreyle yazdıysa (1 saat ya da 5 dakika) o geçerlidir.
  const cc = u.cache_creation;
  if (cc && !j.isSidechain) {
    if (cc.ephemeral_1h_input_tokens > 0) r.ttlMs = 60 * 60 * 1000;
    else if (cc.ephemeral_5m_input_tokens > 0) r.ttlMs = 5 * 60 * 1000;
  }
  const id = m.id || j.uuid;
  if (r.seen.has(id)) return;
  r.seen.add(id);
  const c = { in: u.input_tokens || 0, out: u.output_tokens || 0, cw: u.cache_creation_input_tokens || 0, cr: u.cache_read_input_tokens || 0 };
  if (ts) r.lastTurnAt = ts;
  r.turns.push({ ts: ts || Date.now(), fam, ...c });
  if (r.turns.length > MAX_TURNS) r.turns.shift();
}

class Meter {
  constructor() {
    this.sess = new Map();
  }

  // Ölçüm, konuşma kaydının ortak okuyucusundan gelir; her satır bir kez ayrıştırılır.
  reader(file) {
    return require('../core/transcript').reader(file);
  }

  // sessions: [{ id, name, accountId, file }] — çalışan ya da az önce çalışmış üyeler.
  tick(sessions, now = Date.now()) {
    for (const s of sessions) {
      if (!s.file) continue;
      const r = this.reader(s.file);
      // Alt ajan çalışırken ana dosya sessiz kalır; son etkinlik alt ajanların son turu da hesaba katılarak bulunur.
      let subLastAt = 0;
      for (const p of agent.transcripts.subagentFiles(s.file)) subLastAt = Math.max(subLastAt, this.reader(p).lastTurnAt || 0);
      this.watchSession(s, r, now);
      this.sess.get(s.id).subLastAt = subLastAt;
    }
  }

  watchSession(s, r, now) {
    let w = this.sess.get(s.id);
    if (!w) {
      w = { ctxHist: [] };
      this.sess.set(s.id, w);
    }
    w.reader = r;
    w.name = s.name;
    // Bağlam küçüldüyse (compact) büyüme hızı o noktadan yeniden ölçülür.
    const h = w.ctxHist;
    const last = h[h.length - 1];
    const cur = this.context(r);
    if (cur && (!last || last.v !== cur)) {
      if (last && cur < last.v) h.length = 0;
      h.push({ t: now, v: cur });
    }
    while (h.length > 1 && now - h[0].t > CTX_KEEP) h.shift();
  }

  // Son turun bağlamı; compact sonrası ilk tura kadar tahmin.
  context(r) {
    if (!r.ctx) return null;
    return r.ctxEstimated ? Math.round(r.ctx + RATIOS.base) : r.ctx;
  }
  // Okunan yeni skill listeleri; her biri bir kez verilir.
  takeSkillListings() {
    const out = [];
    for (const w of this.sess.values()) {
      if (!w.reader || !w.reader.skillListing) continue;
      out.push(w.reader.skillListing);
      w.reader.skillListing = null;
    }
    return out;
  }

  // Verilen andan sonraki ilk tur (o mesajı hangi modelin yanıtladığı).
  turnAfter(sid, ts) {
    const w = this.sess.get(sid);
    return w ? w.reader.turns.find((t) => t.ts > ts) || null : null;
  }

  sessionInfo(sid, now = Date.now()) {
    const w = this.sess.get(sid);
    if (!w) return null;
    const r = w.reader;
    const h = w.ctxHist;
    let growthPer10m = null;
    const recent = h.filter((x) => now - x.t <= 30 * 60 * 1000);
    if (recent.length >= 2) {
      const a = recent[0];
      const b = recent[recent.length - 1];
      if (b.t - a.t >= 3 * 60 * 1000) growthPer10m = Math.round(((b.v - a.v) / (b.t - a.t)) * 600000);
    }
    return {
      context: this.context(r),
      fam: r.fam,
      effort: r.effort || null,
      skills: r.lastSkills || null,
      growthPer10m,
      lastTurnAt: r.lastTurnAt,
      lastActiveAt: Math.max(r.lastTurnAt || 0, r.lastToolAt || 0, w.subLastAt || 0) || null,
      lastToolAt: r.lastToolAt,
      errStreak: r.errStreak,
      errRecent: r.errTimes.filter((t) => now - t <= RECENT_ERR).length,
      // Boşta compact'lar ayrı sayılır (bekçinin yenileme sayacına girmez).
      compacts: r.compacts.filter((c) => !c.idle).length,
      idleCompacts: r.compacts.filter((c) => c.idle).length,
      lastCompact: r.compacts.length ? { pre: r.compacts[r.compacts.length - 1].pre, post: r.compacts[r.compacts.length - 1].post } : null,
      // Son turdan bu süre geçince önbellek düşer; sonraki tur bağlamın tamamını baştan yazar.
      cacheTtlMs: r.ttlMs || 60 * 60 * 1000,
      cacheWarm: !!r.lastTurnAt && now - r.lastTurnAt < (r.ttlMs || 60 * 60 * 1000),
    };
  }

  snapshot() {
    return { sessions: Object.fromEntries([...this.sess.keys()].map((sid) => [sid, { name: this.sess.get(sid).name, ...this.sessionInfo(sid) }])) };
  }
}

module.exports = { Meter, units, family, newReader, readObj, PRICE_IN, RATIOS };
