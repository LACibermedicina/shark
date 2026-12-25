// SHARK — login por sessão: Google, Apple (Sign in with Apple) e usuário/senha.
// A sessão fica num cookie assinado (HMAC). Só entra quem tem o e-mail cadastrado num usuário,
// está em SHARK_ADMIN_EMAILS ou pertence a um domínio de SHARK_ALLOWED_DOMAINS.
import crypto from 'node:crypto';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const E = process.env;
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const DIAS = 14;

export function criarAuth({ dataDir, users, principal }) {
  // segredo das sessões: SHARK_SESSION_SECRET ou um arquivo gerado ao lado dos dados
  let SEG = E.SHARK_SESSION_SECRET;
  if (!SEG) { const f = path.join(path.dirname(dataDir), 'session.key'); try { SEG = readFileSync(f, 'utf8').trim(); } catch {} if (!SEG) { SEG = crypto.randomBytes(32).toString('hex'); try { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, SEG, { mode: 0o600 }); } catch {} } }
  const assinar = o => { const p = b64u(JSON.stringify(o)); return p + '.' + b64u(crypto.createHmac('sha256', SEG).update(p).digest()); };
  const conferir = t => { const [p, s] = String(t || '').split('.'); if (!p || !s) return null; const ok = b64u(crypto.createHmac('sha256', SEG).update(p).digest()); if (ok.length !== s.length || !crypto.timingSafeEqual(Buffer.from(ok), Buffer.from(s))) return null; try { const o = JSON.parse(unb64u(p)); return o.exp > Date.now() ? o : null; } catch { return null; } };
  const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  const seguro = req => (req.headers['x-forwarded-proto'] || '').includes('https') || /^https:/.test(E.SHARK_PUBLIC_URL || '');
  const base = req => (E.SHARK_PUBLIC_URL || `${seguro(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`).replace(/\/$/, '');
  // SameSite=None (necessário para o retorno da Apple por POST) só vale com Secure; em http usa Lax
  const ck = (req, nome, val, maxAge, extra = 'SameSite=Lax; Path=/') => `${nome}=${encodeURIComponent(val)}; HttpOnly; ${seguro(req) ? extra : extra.replace('SameSite=None', 'SameSite=Lax')}; Max-Age=${maxAge}${seguro(req) ? '; Secure' : ''}`;

  const google = () => E.GOOGLE_CLIENT_ID && E.GOOGLE_CLIENT_SECRET ? { id: E.GOOGLE_CLIENT_ID, secret: E.GOOGLE_CLIENT_SECRET } : null;
  const appleKey = () => { if (E.APPLE_PRIVATE_KEY) return E.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'); if (E.APPLE_PRIVATE_KEY_FILE && existsSync(E.APPLE_PRIVATE_KEY_FILE)) return readFileSync(E.APPLE_PRIVATE_KEY_FILE, 'utf8'); return ''; };
  const apple = () => E.APPLE_SERVICES_ID && E.APPLE_TEAM_ID && E.APPLE_KEY_ID && appleKey() ? { id: E.APPLE_SERVICES_ID, team: E.APPLE_TEAM_ID, kid: E.APPLE_KEY_ID, key: appleKey() } : null;
  const opcoes = () => ({ google: !!google(), apple: !!apple(), senha: true });
  const ativo = () => !!(google() || apple());

  // segredo do cliente da Apple: JWT ES256 assinado com a chave .p8
  function appleSecret(a) {
    const now = Math.floor(Date.now() / 1000), h = b64u(JSON.stringify({ alg: 'ES256', kid: a.kid })), p = b64u(JSON.stringify({ iss: a.team, iat: now, exp: now + 3000, aud: 'https://appleid.apple.com', sub: a.id }));
    const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: a.key, dsaEncoding: 'ieee-p1363' });
    return `${h}.${p}.${b64u(sig)}`;
  }
  const claims = idt => { try { return JSON.parse(unb64u(String(idt).split('.')[1])); } catch { return null; } };
  const lista = v => String(v || '').split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);

  // quem pode entrar com um e-mail confirmado pelo provedor
  function identidade(email, nome, prov) {
    email = String(email || '').toLowerCase();
    if (!email) return { erro: 'o provedor não informou o e-mail' };
    const u = users.acharEmail(email);
    if (u) { if (!u.active) return { erro: 'este acesso está desativado' }; users.tocar(u.user); return { user: u.user, name: u.name || nome || '', role: u.role, email, prov }; }
    if (lista(E.SHARK_ADMIN_EMAILS).includes(email)) return { user: email, name: nome || '', role: 'admin', email, prov };
    const dom = email.split('@')[1];
    if (dom && lista(E.SHARK_ALLOWED_DOMAINS).includes(dom)) {
      const role = ['admin', 'editor', 'leitor'].includes(E.SHARK_DEFAULT_ROLE) ? E.SHARK_DEFAULT_ROLE : 'leitor';
      const nu = users.criarExterno({ email, name: nome, role }); console.log(`[login] ${email} entrou pela 1ª vez (${prov}) como ${role}`);
      return { user: nu.user, name: nu.name, role: nu.role, email, prov };
    }
    return { erro: `o e-mail ${email} não tem acesso. Peça a um administrador para cadastrá-lo em Usuários.` };
  }
  const entrar = (req, res, id, volta) => {
    const s = assinar({ u: id.user, n: id.name || '', r: id.role, e: id.email || '', p: id.prov || 'senha', exp: Date.now() + DIAS * 864e5 });
    res.writeHead(302, { location: volta || '/', 'set-cookie': [ck(req, 'shark_s', s, DIAS * 86400), ck(req, 'shark_o', '', 0, 'SameSite=None; Path=/auth')], 'cache-control': 'no-store' }); res.end();
  };
  const erroPagina = (res, msg) => { res.writeHead(302, { location: '/login.html?erro=' + encodeURIComponent(msg), 'cache-control': 'no-store' }); res.end(); };
  const formBody = async req => { let s = ''; for await (const c of req) { s += c; if (s.length > 64 * 1024) break; } return Object.fromEntries(new URLSearchParams(s)); };
  const voltaOk = v => /^\/(?!\/)[\w\-./?=&%#]*$/.test(String(v || '')) ? v : '/';

  return {
    ativo, opcoes,
    // sessão do cookie (usado antes do Basic)
    sessao(req) { const o = conferir(cookies(req).shark_s); if (!o) return null; if (o.u !== principal() && o.p !== 'env') { const u = users.achar(o.u) || users.acharEmail(o.e); if (u && !u.active) return null; if (u) return { user: u.user, name: u.name || o.n, role: u.role, email: o.e, prov: o.p, main: false }; if (!lista(E.SHARK_ADMIN_EMAILS).includes(o.e) && !lista(E.SHARK_ALLOWED_DOMAINS).includes((o.e || '').split('@')[1])) return null; } return { user: o.u, name: o.n, role: o.r, email: o.e, prov: o.p, main: o.u === principal() }; },
    // proteção contra pedidos de outros sites usando o cookie
    origemOk(req) { if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true; const o = req.headers.origin || req.headers.referer; if (!o) return true; try { const h = new URL(o).host; return h === (req.headers['x-forwarded-host'] || req.headers.host); } catch { return false; } },
    // rotas públicas de login; devolve true se tratou o pedido
    async rotas(req, res, p, url, verificarSenha) {
      if (p === '/auth/opcoes') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(opcoes())); return true; }
      if (p === '/auth/sair') { res.writeHead(302, { location: '/login.html?saiu=1', 'set-cookie': ck(req, 'shark_s', '', 0) }); res.end(); return true; }
      if (p === '/auth/senha' && req.method === 'POST') {
        const b = await formBody(req), id = verificarSenha(String(b.user || ''), String(b.pass || ''));
        if (!id) { await new Promise(ok => setTimeout(ok, 600)); return erroPagina(res, 'usuário ou senha incorretos'), true; }
        entrar(req, res, { ...id, prov: id.main ? 'env' : 'senha' }, voltaOk(b.volta)); return true;
      }
      const iniciar = (prov, authUrl, params) => {
        const st = crypto.randomBytes(16).toString('hex'), nonce = crypto.randomBytes(16).toString('hex');
        const o = assinar({ st, nonce, prov, volta: voltaOk(url.searchParams.get('volta')), exp: Date.now() + 10 * 60e3 });
        const u = new URL(authUrl); for (const [k, v] of Object.entries({ ...params, state: st, nonce })) u.searchParams.set(k, v);
        res.writeHead(302, { location: u.href, 'set-cookie': ck(req, 'shark_o', o, 600, 'SameSite=None; Path=/auth'), 'cache-control': 'no-store' }); res.end(); return true;
      };
      const estado = (req2, st) => { const o = conferir(cookies(req2).shark_o); return o && o.st === st ? o : null; };
      if (p === '/auth/google') { const g = google(); if (!g) return erroPagina(res, 'login com Google não configurado'), true;
        return iniciar('google', E.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth', { client_id: g.id, redirect_uri: base(req) + '/auth/google/callback', response_type: 'code', scope: 'openid email profile', prompt: 'select_account' }); }
      if (p === '/auth/google/callback') {
        const g = google(), o = estado(req, url.searchParams.get('state'));
        if (!g || !o) return erroPagina(res, 'sessão de login expirada; tente de novo'), true;
        if (url.searchParams.get('error')) return erroPagina(res, 'login cancelado'), true;
        try {
          const r = await fetch(E.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: g.id, client_secret: g.secret, redirect_uri: base(req) + '/auth/google/callback', grant_type: 'authorization_code' }) });
          const j = await r.json(); if (!r.ok || !j.id_token) throw new Error(j.error_description || j.error || 'troca do código falhou');
          // id_token recebido direto do Google por TLS com o segredo do cliente: confere aud, iss, validade e nonce
          const c = claims(j.id_token); if (!c || c.aud !== g.id || !/accounts\.google\.com$/.test(c.iss) || c.exp * 1000 < Date.now() || c.nonce !== o.nonce) throw new Error('resposta do Google inválida');
          if (c.email_verified === false) throw new Error('e-mail do Google não verificado');
          const id = identidade(c.email, c.name, 'google'); if (id.erro) return erroPagina(res, id.erro), true;
          console.log(`[login] ${id.email} entrou com Google`); entrar(req, res, id, o.volta); return true;
        } catch (e) { console.error('[login google]', e.message); return erroPagina(res, 'não foi possível entrar com Google: ' + e.message), true; }
      }
      if (p === '/auth/apple') { const a = apple(); if (!a) return erroPagina(res, 'login com Apple não configurado'), true;
        return iniciar('apple', E.APPLE_AUTH_URL || 'https://appleid.apple.com/auth/authorize', { client_id: a.id, redirect_uri: base(req) + '/auth/apple/callback', response_type: 'code', response_mode: 'form_post', scope: 'name email' }); }
      if (p === '/auth/apple/callback' && req.method === 'POST') {
        const a = apple(), b = await formBody(req), o = estado(req, b.state);
        if (!a || !o) return erroPagina(res, 'sessão de login expirada; tente de novo'), true;
        if (b.error) return erroPagina(res, 'login cancelado'), true;
        try {
          const r = await fetch(E.APPLE_TOKEN_URL || 'https://appleid.apple.com/auth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: b.code || '', client_id: a.id, client_secret: appleSecret(a), redirect_uri: base(req) + '/auth/apple/callback', grant_type: 'authorization_code' }) });
          const j = await r.json(); if (!r.ok || !j.id_token) throw new Error(j.error || 'troca do código falhou');
          const c = claims(j.id_token); if (!c || c.aud !== a.id || c.iss !== 'https://appleid.apple.com' || c.exp * 1000 < Date.now() || (c.nonce && c.nonce !== o.nonce)) throw new Error('resposta da Apple inválida');
          let nome = ''; try { const us = JSON.parse(b.user || '{}'); nome = [us.name?.firstName, us.name?.lastName].filter(Boolean).join(' '); } catch {}
          const id = identidade(c.email, nome, 'apple'); if (id.erro) return erroPagina(res, id.erro), true;
          console.log(`[login] ${id.email} entrou com Apple`); entrar(req, res, id, o.volta); return true;
        } catch (e) { console.error('[login apple]', e.message); return erroPagina(res, 'não foi possível entrar com Apple: ' + e.message), true; }
      }
      return false;
    }
  };
}
