// Hesap kotası ortak hesapları: kalan yüzde ve yardımcı model için hesap seçimi.

// Kalan kota yüzdesi: iki pencereden küçük olanı; dolu hesap 0, canlı olmayan (sorgulanamayan) hesap null.
// Canlı ama penceresiz satırda `none` döner (bilinmiyor: çağıran 100 sayabilir).
function quotaLeft(row, none = null) {
  if (!row || row.status !== 'canlı') return null;
  if (row.blocked) return 0;
  const vals = [row.five, row.week].filter(Boolean).map((b) => 100 - b.used);
  return vals.length ? Math.min(...vals) : none;
}

// Kota satırlarından en çok kotası kalan hesap; yardımcı model onun hesabıyla çalışır. Hiçbiri %5'in üstünde değilse ilk hesap.
function pickAccount(accounts, quota) {
  const left = (r) => { const l = quotaLeft(r, 100); return l == null ? -1 : l; };
  const rows = ((quota && quota.rows) || []).slice().sort((a, b) => left(b) - left(a));
  const best = rows[0] && left(rows[0]) > 5 ? accounts.find((a) => a.id === rows[0].accountId) : null;
  return best || accounts[0] || null;
}

module.exports = { quotaLeft, pickAccount };
