// Durum kodu taşıyan hata: HTTP yanıtı ve MCP tool hata metni bunu kullanır (router `err.status || 500`).
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { HttpError };
