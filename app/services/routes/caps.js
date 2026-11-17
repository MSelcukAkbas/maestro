// Yetenekler: liste, rollere yetenek verme / kapatma.
const { settings, caps, HttpError } = require('../panel/context');
const { route, readBody } = require('../panel/http');

function capsState() {
  return { ...caps.load(), inventory: caps.inventory(settings.accounts).map(({ config, ...x }) => x) };
}

route('GET', '/api/caps', async () => capsState());

route('PUT', '/api/caps/role', async (req) => {
  const body = await readBody(req);
  if (!settings.roles.some((r) => r.id === body.roleId)) throw new HttpError(400, 'Rol bulunamadı.');
  // keys: bir gruptaki tüm yetenekler tek istekte (ör. yerleşik skill'lerin hepsi bu rolde kapalı).
  const keys = Array.isArray(body.keys) ? body.keys.slice(0, 200) : [body.key];
  for (const k of keys) caps.setRole(k, body.roleId, !!body.on);
  return capsState();
});
