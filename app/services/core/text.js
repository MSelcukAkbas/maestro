// Metin yardımcıları: kısaltma ve kısa tarih biçimi.

// Baştaki/sondaki boşluk atılır, en fazla max karakter.
const clean = (s, max) => String(s == null ? '' : s).trim().slice(0, max);

// Tek satıra indirir; max'ı aşarsa "…" ile keser.
function short(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

const fmt = (ts) => new Date(ts).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

module.exports = { clean, short, fmt };
