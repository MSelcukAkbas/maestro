// Panelin tek seçenek listeleri: oturuma verilebilen model, effort ve izin modları. Doğrulama, optimizer ve ekip tool'ları
// buradan okur; yeni bir değer yalnızca burada eklenir.
const MODELS = ['opus', 'sonnet', 'haiku'];
const MODEL_TEXT = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
// Oturuma --effort ile verilir; boşsa modelin varsayılanı.
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PERMISSION_MODES = ['manual', 'acceptEdits', 'auto', 'plan'];

// Yardımcı model önerilerinde kullanılan listeler: '' = ayarı değiştirme. plan önerilmez: plan modundaki üye komut çalıştıramaz, ekiple çalışırken takılır.
const SUGGEST_MODELS = ['', ...MODELS];
const SUGGEST_EFFORTS = ['', ...EFFORTS];
const SUGGEST_MODES = ['', ...PERMISSION_MODES.filter((m) => m !== 'plan')];

module.exports = { MODELS, MODEL_TEXT, EFFORTS, PERMISSION_MODES, SUGGEST_MODELS, SUGGEST_EFFORTS, SUGGEST_MODES };
