// SHARK — Estúdio de mercado · servidor sem dependências (Node.js 18+)
// Lê a IA do .env (mesmo padrão do APPET: failsafe Claude → Gemini → OpenAI), serve a interface,
// salva os projetos em disco e protege tudo com usuário e senha (SHARK_USER / SHARK_PASSWORD).
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { readFile, writeFile, readdir, unlink, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lerLinks } from './ler-links.js';
import { criarStore, ROLES } from './usuarios.js';
import { criarAuth } from './auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// ---------- .env ----------
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
loadEnv(path.join(ROOT, '.env'));
const E = process.env;
const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

// ---------- provedores de IA ----------
// Modo 1 (padrão, igual ao APPET): AI_ORDER=claude,gemini,openai — usa cada provedor que tiver chave,
//   na ordem; se um falhar antes de começar a responder, tenta o próximo.
// Modo 2: AI_PROVIDER=anthropic|openai|google|ollama|openai-compatible + AI_API_KEY + AI_MODEL (um só provedor).
const ALIAS = { anthropic: 'claude', google: 'gemini' };
const POLL_URL = 'https://text.pollinations.ai/openai';
function providerList() {
  const L = [];
  if (E.AI_PROVIDER) {
    const p = E.AI_PROVIDER.toLowerCase();
    const kind = p === 'anthropic' ? 'anthropic' : p === 'google' ? 'google' : 'openai';
    const base = E.AI_BASE_URL || { anthropic: 'https://api.anthropic.com', google: 'https://generativelanguage.googleapis.com/v1beta', openai: 'https://api.openai.com/v1', ollama: 'http://localhost:11434/v1' }[p] || '';
    const dm = p === 'anthropic' ? 'claude-sonnet-5-5' : '';
    L.push({ name: p, kind, base, key: E.AI_API_KEY || '', needKey: !['ollama', 'openai-compatible'].includes(p), model: E.AI_MODEL || dm, fast: E.AI_MODEL_FAST || E.AI_MODEL || (p === 'anthropic' ? 'claude-haiku-5-5' : '') });
    return L;
  }
  // SHARK_AI_ORDER tem prioridade sobre o AI_ORDER copiado do APPET
  const order = [...new Set((E.SHARK_AI_ORDER || E.AI_ORDER || 'gemini,pollinations,claude,openai,pollinations_free').split(',').map(s => ALIAS[s.trim()] || s.trim()).filter(Boolean))];
  for (const n of order) {
    if (n === 'claude' && E.ANTHROPIC_API_KEY) L.push({ name: 'claude', kind: 'anthropic', base: 'https://api.anthropic.com', key: E.ANTHROPIC_API_KEY, needKey: true, model: E.CLAUDE_MODEL_MAIN || 'claude-sonnet-5-5', fast: E.CLAUDE_MODEL || 'claude-haiku-5-5' });
    const gkeys = [...new Set([E.GEMINI_API_KEY, ...Object.keys(E).filter(k => /^GEMINI_API_KEY_\d+$/.test(k)).sort((a, b) => +a.split('_').pop() - +b.split('_').pop()).map(k => E[k]), ...String(E.GEMINI_FALLBACK_API_KEYS || '').split(','), ...String(E.SHARK_GEMINI_API_KEYS || '').split(',')].map(x => (x || '').trim()).filter(Boolean))];
    if (n === 'gemini' && gkeys.length) L.push({ name: 'gemini', keys: gkeys, kind: 'google', base: E.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta', key: gkeys[0], needKey: true, model: E.GEMINI_MODEL_MAIN || E.GEMINI_MODEL || 'gemini-flash-latest', fast: E.GEMINI_MODEL || 'gemini-flash-latest', alt: String(E.GEMINI_FALLBACK_MODELS || '').split(',').map(x => x.trim()).filter(Boolean) });
    if (n === 'pollinations' && (E.POLLINATIONS_API_KEY || E.POLLINATIONS_BASE_URL)) L.push({ name: 'pollinations', kind: 'openai', full: true, base: E.POLLINATIONS_BASE_URL || POLL_URL, key: E.POLLINATIONS_API_KEY || '', needKey: false, model: E.POLLINATIONS_MODEL || 'openai', fast: E.POLLINATIONS_MODEL || 'openai' });
    if (n === 'pollinations_free' && E.AI_POLLINATIONS_ANON !== 'false') L.push({ name: 'pollinations_free', kind: 'openai', full: true, base: E.POLLINATIONS_BASE_URL || POLL_URL, key: '', needKey: false, model: E.POLLINATIONS_MODEL || 'openai', fast: E.POLLINATIONS_MODEL || 'openai' });
    if (n === 'openai' && E.OPENAI_API_KEY) L.push({ name: 'openai', kind: 'openai', base: E.OPENAI_BASE_URL || 'https://api.openai.com/v1', key: E.OPENAI_API_KEY, needKey: true, model: E.OPENAI_MODEL_MAIN || E.OPENAI_MODEL || 'gpt-4o-mini', fast: E.OPENAI_MODEL || 'gpt-4o-mini' });
    if (n === 'openai_alt' && E.OPENAI_ALT_API_KEY && E.OPENAI_ALT_BASE_URL) L.push({ name: 'openai_alt', kind: 'openai', base: E.OPENAI_ALT_BASE_URL, key: E.OPENAI_ALT_API_KEY, needKey: true, model: E.OPENAI_ALT_MODEL_MAIN || E.OPENAI_ALT_MODEL || 'gpt-4o-mini', fast: E.OPENAI_ALT_MODEL || 'gpt-4o-mini' });
  }
  return L;
}
const PROVS = providerList().map(p => ({ ...p, base: String(p.base).replace(/\/+$/, '') }));
const CFG = {
  maxTokens: num(E.AI_MAX_TOKENS, 16000),
  maxTokensFast: num(E.AI_MAX_TOKENS_FAST, 3000),
  temperature: E.AI_TEMPERATURE ? Number(E.AI_TEMPERATURE) : undefined,
  openaiTokensParam: E.AI_OPENAI_TOKENS_PARAM || 'max_tokens',
  timeoutMs: num(E.AI_STREAM_TIMEOUT_MS, 300000),
  host: E.HOST || '127.0.0.1',
  port: num(E.PORT, 3000),
  dataDir: path.resolve(ROOT, E.DATA_DIR || './data/projects'),
  user: E.SHARK_USER || 'shark',
  pass: E.SHARK_PASSWORD || '',
};
function problem() {
  if (!PROVS.length) return 'Nenhuma IA configurada: defina ANTHROPIC_API_KEY, GEMINI_API_KEY ou OPENAI_API_KEY (ou AI_PROVIDER + AI_API_KEY) no .env.';
  const p = PROVS[0];
  if (p.needKey && !p.key) return 'Defina AI_API_KEY no .env.';
  if (!p.model) return 'Defina AI_MODEL no .env.';
  if (!p.base) return 'Defina AI_BASE_URL no .env.';
  return '';
}

// ---------- streaming ----------
async function* sseLines(res) {
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); if (line.startsWith('data:')) yield line.slice(5).trim(); }
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}
async function upstreamError(res) {
  let t = ''; try { t = await res.text(); } catch {}
  let m = t; try { const j = JSON.parse(t); m = j.error?.message || j.error || j.message || t; } catch {}
  return `${res.status} ${String(m).slice(0, 300)}`;
}
async function* streamFrom(p, { system, messages, tier, json }, signal) {
  const model = tier === 'fast' ? p.fast || p.model : p.model;
  const max = tier === 'fast' ? CFG.maxTokensFast : CFG.maxTokens;
  const msgs = messages.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) }));
  let res;
  if (p.kind === 'anthropic') {
    const body = { model, max_tokens: max, system, messages: msgs, stream: true };
    if (CFG.temperature !== undefined) body.temperature = CFG.temperature;
    res = await fetch(`${p.base}/v1/messages`, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-api-key': p.key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(await upstreamError(res));
    for await (const d of sseLines(res)) {
      if (!d) continue; let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield j.delta.text;
      if (j.type === 'error') throw new Error(j.error?.message || 'erro do provedor');
    }
  } else if (p.kind === 'google') {
    const body = { contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: max } };
    if (json) body.generationConfig.responseMimeType = 'application/json';// resposta sempre em JSON válido
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (CFG.temperature !== undefined) body.generationConfig.temperature = CFG.temperature;
    // failsafe do Gemini: para cada modelo (principal + GEMINI_FALLBACK_MODELS) tenta cada chave
    // (GEMINI_API_KEY, GEMINI_API_KEY_2, GEMINI_API_KEY_3…, GEMINI_FALLBACK_API_KEYS). Cota esgotada,
    // chave recusada ou sobrecarga passam para a próxima chave; modelo inexistente passa para o próximo modelo.
    const models = [...new Set([model, ...(p.alt || [])])]; const keys = p.keys?.length ? p.keys : [p.key]; const errs = [];
    const tentar = async () => {
      for (const md of models) {
        for (const [ki, key] of keys.entries()) {
          const r = await fetch(`${p.base}/models/${encodeURIComponent(md)}:streamGenerateContent?alt=sse`, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) });
          if (r.ok) { if (ki || md !== model) console.log(`[ia] gemini respondeu com ${md} / chave ${ki + 1}`); return r; }
          errs.push(`${md}/chave ${ki + 1}: ${await upstreamError(r)}`);
          if (r.status === 404) break;
        }
      }
      return null;
    };
    res = await tentar();
    if (!res && errs.some(e => /: (429|500|503) /.test(e))) { await new Promise(ok => setTimeout(ok, 2500)); res = await tentar(); }
    if (!res) throw new Error(errs.join(' ; '));
    for await (const d of sseLines(res)) {
      let j; try { j = JSON.parse(d); } catch { continue; }
      for (const part of j.candidates?.[0]?.content?.parts || []) if (part.text && !part.thought) yield part.text;
      const fr = j.candidates?.[0]?.finishReason; if (fr && fr !== 'STOP') console.warn(`[ia] gemini terminou com ${fr}`);
    }
  } else {
    const body = { model, messages: [...(system ? [{ role: 'system', content: system }] : []), ...msgs], stream: true };
    if (E.AI_MAX_TOKENS) body[CFG.openaiTokensParam] = max;
    if (CFG.temperature !== undefined) body.temperature = CFG.temperature;
    const headers = { 'content-type': 'application/json' };
    if (p.key) headers.authorization = `Bearer ${p.key}`;
    const url = p.full && !p.base.endsWith('/chat/completions') ? p.base : `${p.base}/chat/completions`;
    res = await fetch(url, { method: 'POST', signal, headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(await upstreamError(res));
    if (!(res.headers.get('content-type') || '').includes('event-stream')) {
      // provedor que ignora stream:true (ex.: alguns endpoints do Pollinations): entrega a resposta inteira
      const raw = await res.text(); let t = raw;
      try { const j = JSON.parse(raw); t = j.choices?.[0]?.message?.content ?? j.choices?.[0]?.text ?? ''; } catch {}
      if (t) yield t;
      return;
    }
    for await (const d of sseLines(res)) {
      if (!d || d === '[DONE]') continue; let j; try { j = JSON.parse(d); } catch { continue; }
      const t = j.choices?.[0]?.delta?.content; if (t) yield t;
    }
  }
}
// failsafe: se um provedor falhar antes do primeiro trecho de texto, passa para o próximo
async function* callAI(req, signal) {
  const errs = [];
  for (const p of PROVS) {
    let started = false;
    try {
      for await (const t of streamFrom(p, req, signal)) { started = true; yield t; }
      if (started) return;
      errs.push(`${p.name}: resposta vazia`);
    } catch (e) {
      if (started || signal.aborted) throw e;
      errs.push(`${p.name}: ${e.message}`);
      console.error(`[ia] ${p.name} falhou: ${e.message}`);
    }
  }
  throw new Error(errs.join(' | ') || 'nenhum provedor disponível');
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
async function body(req, limit = 4 * 1024 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('conteúdo grande demais'), { code: 413 }); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}
const okId = id => /^[\w-]{1,80}$/.test(id);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// usuários: o do .env é o administrador principal; os demais ficam em data/users.json (senha em scrypt)
const USERS = criarStore(path.join(path.dirname(CFG.dataDir), 'users.json'));
const AUTH = criarAuth({ dataDir: CFG.dataDir, users: USERS, principal: () => CFG.user });
const AUTHC = new Map();// cache curto das credenciais já conferidas (o navegador reenvia a cada pedido)
function verificarSenha(u, pw) {
  if (CFG.pass && same(u, CFG.user) & same(pw, CFG.pass)) return { user: CFG.user, role: 'admin', main: true };
  const pe = String(u).includes('@') ? USERS.acharEmail(u) : null;// aceita o e-mail no lugar do usuário
  const x = USERS.verificar(pe ? pe.user : u, pw); return x ? { user: x.user, name: x.name, role: x.role, email: x.email, main: false } : null;
}
function authorized(req) {
  if (!CFG.pass) return { user: CFG.user, role: 'admin', main: true, aberto: true };
  const s0 = AUTH.sessao(req); if (s0) return s0;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return null;
  const key = crypto.createHash('sha256').update(h).digest('hex'), c = AUTHC.get(key);
  if (c && c.exp > Date.now()) return c.id;
  const [u, ...rest] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':'), pw = rest.join(':');
  let id = null;
  if (same(u, CFG.user) & same(pw, CFG.pass)) id = { user: CFG.user, role: 'admin', main: true };
  else { const x = USERS.verificar(u, pw); if (x) id = { user: x.user, name: x.name, role: x.role, main: false, trocar: x.trocar }; }
  if (id) { AUTHC.set(key, { id, exp: Date.now() + 60e3 }); if (AUTHC.size > 500) AUTHC.clear(); }
  return id;
}
// leitor: só consulta; editor: tudo menos usuários; admin: tudo
function pode(id, req, p) {
  if (id.role === 'admin') return true;
  if (p.startsWith('/api/users')) return false;
  if (id.role === 'editor') return true;
  return req.method === 'GET' || req.method === 'HEAD';
}

await mkdir(CFG.dataDir, { recursive: true });
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, app: 'shark', ia: PROVS.map(x => x.keys?.length > 1 ? `${x.name}×${x.keys.length}` : x.name), pronto: !problem(), protegido: !!CFG.pass });
    // login: rotas públicas e página de entrada
    if (p.startsWith('/auth/') && await AUTH.rotas(req, res, p, url, verificarSenha)) return;
    const livre = p === '/login.html' || p === '/favicon.ico' || p === '/logo.png';
    const paraTroca = p === '/trocar-senha.html' || p === '/api/me' || p === '/api/me/senha';
    const me = livre ? null : authorized(req);
    if (!me && !livre) {
      if (req.method === 'GET' && !p.startsWith('/api/') && /text\/html|\*\/\*/.test(req.headers.accept || '')) { res.writeHead(302, { location: '/login.html?volta=' + encodeURIComponent(p + url.search), 'cache-control': 'no-store' }); return res.end(); }
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'faça login', login: '/login.html' }));
    }
    if (me && !req.headers.authorization && !AUTH.origemOk(req)) return json(res, 403, { error: 'pedido de outra origem bloqueado' });

    // senha provisória: só deixa trocar a senha até definir uma nova
    if (me && me.trocar && !paraTroca) {
      if (!p.startsWith('/api/') && req.method === 'GET') { res.writeHead(302, { location: '/trocar-senha.html?volta=' + encodeURIComponent(p + url.search), 'cache-control': 'no-store' }); return res.end(); }
      return json(res, 403, { error: 'defina uma nova senha antes de continuar', trocar: true });
    }
    if (p === '/api/me/senha' && req.method === 'POST') {
      if (me.main) return json(res, 400, { error: 'a senha do administrador principal fica no .env do servidor' });
      if (!USERS.achar(me.user)) return json(res, 400, { error: 'este acesso não tem senha local' });
      const b = await body(req, 8 * 1024); const u = USERS.trocarPropria(me.user, b.atual, b.nova); AUTHC.clear();
      console.log(`[usuarios] ${me.user} trocou a própria senha`); return json(res, 200, { ok: true, user: u.user });
    }
    if (me && p.startsWith('/api/') && p !== '/api/me' && !pode(me, req, p)) return json(res, 403, { error: me.role === 'leitor' ? 'seu acesso é somente leitura' : 'só administradores podem fazer isso' });
    if (p === '/api/me') return json(res, 200, { user: me.user, name: me.name || '', email: me.email || '', prov: me.prov || (req.headers.authorization ? 'basic' : ''), role: me.role, main: !!me.main, aberto: !!me.aberto, trocar: !!me.trocar, senhaLocal: !me.main && !me.aberto && !!USERS.achar(me.user) && !USERS.achar(me.user).externo, roles: ROLES, login: AUTH.opcoes() });
    if (p === '/api/users') {
      if (req.method === 'GET') return json(res, 200, { principal: CFG.user, users: USERS.listar() });
      if (req.method === 'POST') { const b = await body(req, 16 * 1024); const u = USERS.criar({ user: String(b.user || '').trim(), pass: b.pass, role: b.role, name: b.name, email: b.email, trocar: b.trocar !== false }, CFG.user); console.log(`[usuarios] ${me.user} criou ${u.user} (${u.role})`); return json(res, 201, u); }
    }
    const mu = p.match(/^\/api\/users\/([^/]+)$/);
    if (mu) {
      const alvo = decodeURIComponent(mu[1]);
      if (alvo.toLowerCase() === CFG.user.toLowerCase()) return json(res, 400, { error: 'o administrador principal é definido no .env do servidor' });
      if (req.method === 'PATCH') { const b = await body(req, 16 * 1024); if (b.pass && b.trocar == null && alvo.toLowerCase() !== me.user.toLowerCase()) b.trocar = true; /* senha definida pelo administrador é provisória */ if (alvo.toLowerCase() === me.user.toLowerCase() && (b.role && b.role !== 'admin' || b.active === false)) return json(res, 400, { error: 'você não pode tirar o próprio acesso de administrador' }); const u = USERS.alterar(alvo, b); AUTHC.clear(); console.log(`[usuarios] ${me.user} alterou ${alvo}`); return json(res, 200, u); }
      if (req.method === 'DELETE') { if (alvo.toLowerCase() === me.user.toLowerCase()) return json(res, 400, { error: 'você não pode excluir o próprio usuário' }); USERS.excluir(alvo); AUTHC.clear(); console.log(`[usuarios] ${me.user} excluiu ${alvo}`); return json(res, 200, { ok: true }); }
    }
    if (p === '/api/config') {
      const pr = problem(), f = PROVS[0] || {};
      return json(res, 200, { provider: PROVS.map(x => x.keys?.length > 1 ? `${x.name} (${x.keys.length} chaves)` : x.name).join(' → ') || 'nenhum', model: f.model || '(não definido)', modelFast: f.fast || '(não definido)', base: f.base || '', hasKey: !!f.key, ready: !pr, problem: pr, dataDir: path.relative(ROOT, CFG.dataDir) || '.' });
    }
    if (p === '/api/ai' && req.method === 'POST') {
      const pr = problem(); if (pr) return json(res, 400, { error: pr });
      const b = await body(req);
      if (!Array.isArray(b.messages) || !b.messages.length) return json(res, 400, { error: 'messages ausente' });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), CFG.timeoutMs);
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      try { for await (const t of callAI({ system: b.system || '', messages: b.messages, tier: b.tier === 'fast' ? 'fast' : 'complex', json: !!b.json }, ac.signal)) res.write(t); }
      catch (e) { if (!res.destroyed) res.write('\u0000ERR:' + (e.name === 'AbortError' ? 'tempo esgotado' : e.message)); console.error('[ia]', e.message); }
      finally { clearTimeout(timer); res.end(); }
      return;
    }
    if (p === '/api/ler-links' && req.method === 'POST') {
      const b = await body(req, 64 * 1024);
      const urls = (Array.isArray(b.urls) ? b.urls : String(b.urls || '').split(/[\s,]+/)).map(x => String(x).trim()).filter(Boolean);
      if (!urls.length) return json(res, 400, { error: 'informe ao menos um link' });
      const paginas = await lerLinks(urls, { seguir: b.seguir !== false });
      console.log(`[links] ${urls.length} link(s) -> ${paginas.filter(x => !x.erro).length} página(s) lidas`);
      return json(res, 200, { paginas });
    }
    // AURA BOARD: um documento com o portfólio (projetos, traduções e configurações)
    if (p === '/api/board') {
      const file = path.join(path.dirname(CFG.dataDir), 'board.json');
      if (req.method === 'GET') { try { return json(res, 200, JSON.parse(await readFile(file, 'utf8'))); } catch { return json(res, 200, { v: 1, projects: [], settings: { cash: 420, burn: 14.2 }, updated: 0 }); } }
      if (req.method === 'PUT') {
        const b = await body(req, 8 * 1024 * 1024);
        if (!b || !Array.isArray(b.projects)) return json(res, 400, { error: 'formato inválido' });
        await mkdir(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp'; await writeFile(tmp, JSON.stringify(b)); await rename(tmp, file);
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/projects' && req.method === 'GET') {
      const out = [];
      for (const f of await readdir(CFG.dataDir)) if (f.endsWith('.json')) { try { out.push(JSON.parse(await readFile(path.join(CFG.dataDir, f), 'utf8'))); } catch {} }
      return json(res, 200, out);
    }
    const m = p.match(/^\/api\/projects\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]); if (!okId(id)) return json(res, 400, { error: 'id inválido' });
      const file = path.join(CFG.dataDir, id + '.json');
      if (req.method === 'PUT') { const b = await body(req); b.id = id; const tmp = file + '.tmp'; await writeFile(tmp, JSON.stringify(b)); await rename(tmp, file); return json(res, 200, { ok: true }); }
      if (req.method === 'DELETE') { try { await unlink(file); } catch {} return json(res, 200, { ok: true }); }
      if (req.method === 'GET') { try { return json(res, 200, JSON.parse(await readFile(file, 'utf8'))); } catch { return json(res, 404, { error: 'não encontrado' }); } }
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'rota desconhecida' });
    const ALIAS = { 'index.html': 'board.html' };
    let rel = p === '/' ? 'board.html' : decodeURIComponent(p).replace(/^\/+/, '');
    rel = ALIAS[rel] || rel;
    const pub = path.join(ROOT, 'public');
    const fp = path.resolve(pub, rel);
    if (!fp.startsWith(pub + path.sep)) { res.writeHead(403); return res.end(); }
    const data = await readFile(fp).catch(() => null);
    if (!data) { res.writeHead(404); return res.end('não encontrado'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(data);
  } catch (e) {
    const st = [400, 404, 409, 413].includes(e.code) ? e.code : 500;
    if (st === 500) console.error(e);
    if (!res.headersSent) json(res, st, { error: e.message }); else res.end();
  }
});
server.listen(CFG.port, CFG.host, () => {
  const pr = problem();
  console.log(`SHARK em http://${CFG.host}:${CFG.port}`);
  console.log(`IA: ${PROVS.map(x => `${x.name} (${x.model} / ${x.fast}${x.keys?.length > 1 ? ` · ${x.keys.length} chaves` : ''})`).join(' → ') || 'nenhuma'}`);
  console.log(`Projetos em ${CFG.dataDir} · acesso ${CFG.pass ? 'protegido por senha' : 'ABERTO (defina SHARK_PASSWORD)'}`);
  if (pr) console.log(`Atenção: ${pr}`);
});
