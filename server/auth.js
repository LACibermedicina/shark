// SHARK — login por sessão: Google, Apple (Sign in with Apple) e usuário/senha.
// A sessão fica num cookie assinado (HMAC). Só entra quem tem o e-mail cadastrado num usuário,
// está em SHARK_ADMIN_EMAILS ou pertence a um domínio de SHARK_ALLOWED_DOMAINS.
import crypto from 'node:crypto';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { smtpConfigurado, enviarEmail } from './smtp.js';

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
  const microsoft = () => E.MICROSOFT_CLIENT_ID && E.MICROSOFT_CLIENT_SECRET ? { id: E.MICROSOFT_CLIENT_ID, secret: E.MICROSOFT_CLIENT_SECRET, tenant: E.MICROSOFT_TENANT || 'common' } : null;
  const opcoes = () => ({ google: !!google(), microsoft: !!microsoft(), apple: !!apple(), senha: true, codigo: smtpConfigurado() });
  const ativo = () => !!(google() || apple() || microsoft());
  // códigos de 6 dígitos por e-mail: guardados só em memória, por 10 minutos, com limite de tentativas
  const CODIGOS = new Map();
  const hashCod = (email, c) => crypto.createHmac('sha256', SEG).update(email + ':' + c).digest('hex');
  async function enviarCodigo(email, req) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !smtpConfigurado()) return;
    const atual = CODIGOS.get(email); if (atual && Date.now() - atual.criado < 60e3) return;// no máximo 1 por minuto
    const id = identidade(email, '', 'email', true); if (id.erro) { console.log(`[login] código pedido para e-mail sem acesso: ${email}`); return; }
    const c = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    CODIGOS.set(email, { h: hashCod(email, c), exp: Date.now() + 10 * 60e3, criado: Date.now(), tent: 0 });
    if (CODIGOS.size > 1000) for (const [k, v] of CODIGOS) if (v.exp < Date.now()) CODIGOS.delete(k);
    await enviarEmail({ to: email, subject: `Seu código de acesso ao SHARK: ${c}`, text: `Seu código de acesso ao SHARK é:\n\n    ${c}\n\nEle vale por 10 minutos. Se você não pediu, ignore este e-mail.\n\n${base(req)}` });
    console.log(`[login] código enviado para ${email}`);
  }
  function conferirCodigo(email, c) {
    email = String(email || '').trim().toLowerCase(); const x = CODIGOS.get(email);
    if (!x || x.exp < Date.now()) return false;
    if (++x.tent > 5) { CODIGOS.delete(email); return false; }
    const ok = hashCod(email, String(c || '').replace(/\D/g, '')) === x.h; if (ok) CODIGOS.delete(email); return ok;
  }

  // segredo do cliente da Apple: JWT ES256 assinado com a chave .p8
  function appleSecret(a) {
    const now = Math.floor(Date.now() / 1000), h = b64u(JSON.stringify({ alg: 'ES256', kid: a.kid })), p = b64u(JSON.stringify({ iss: a.team, iat: now, exp: now + 3000, aud: 'https://appleid.apple.com', sub: a.id }));
    const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: a.key, dsaEncoding: 'ieee-p1363' });
    return `${h}.${p}.${b64u(sig)}`;
  }
  const claims = idt => { try { return JSON.parse(unb64u(String(idt).split('.')[1])); } catch { return null; } };
  const lista = v => String(v || '').split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);

  // quem pode entrar com um e-mail confirmado pelo provedor
  function identidade(email, nome, prov, soConferir) {
    email = String(email || '').toLowerCase();
    if (!email) return { erro: 'o provedor não informou o e-mail' };
    const u = users.acharEmail(email);
    if (u) { if (!u.active) return { erro: 'este acesso está desativado' }; if (!soConferir) users.tocar(u.user); return { user: u.user, name: u.name || nome || '', role: u.role, email, prov }; }
    if (lista(E.SHARK_ADMIN_EMAILS).includes(email)) return { user: email, name: nome || '', role: 'admin', email, prov };
    const dom = email.split('@')[1];
    if (dom && lista(E.SHARK_ALLOWED_DOMAINS).includes(dom)) {
      const role = ['admin', 'editor', 'leitor'].includes(E.SHARK_DEFAULT_ROLE) ? E.SHARK_DEFAULT_ROLE : 'leitor';
      if (soConferir) return { user: email, role, email, prov };
      const nu = users.criarExterno({ email, name: nome, role }); console.log(`[login] ${email} entrou pela 1ª vez (${prov}) como ${role}`);
      return { user: nu.user, name: nu.name, role: nu.role, email, prov };
    }
    return { erro: `o e-mail ${email} não tem acesso. Peça a um administrador para cadastrá-lo em Usuários.` };
  }
  const entrar = (req, res, id, volta) => {
    const s = assinar({ u: id.user, n: id.name || '', r: id.role, e: id.email || '', p: id.prov || 'senha', exp: Date.now() + DIAS * 864e5 });
    res.writeHead(302, { location: volta || '/', 'set-cookie': [ck(req, 'shark_s', s, DIAS * 86400), ck(req, 'shark_o', '', 0, 'SameSite=None; Path=/auth')], 'cache-control': 'no-store' }); res.end();
  };
  const erroPagina = (res, msg, email) => { res.writeHead(302, { location: '/login.html?erro=' + encodeURIComponent(msg) + (email ? '&email=' + encodeURIComponent(email) + '&passo=codigo' : ''), 'cache-control': 'no-store' }); res.end(); };
  const formBody = async req => { let s = ''; for await (const c of req) { s += c; if (s.length > 64 * 1024) break; } return Object.fromEntries(new URLSearchParams(s)); };
  const voltaOk = v => /^\/(?!\/)[\w\-./?=&%#]*$/.test(String(v || '')) ? v : '/';

  return {
    ativo, opcoes,
    // sessão do cookie (usado antes do Basic)
    sessao(req) { const o = conferir(cookies(req).shark_s); if (!o) return null; if (o.u !== principal() && o.p !== 'env') { const u = users.achar(o.u) || users.acharEmail(o.e); if (u && !u.active) return null; if (u) return { user: u.user, name: u.name || o.n, role: u.role, email: o.e, prov: o.p, main: false, trocar: !!u.trocar }; if (!lista(E.SHARK_ADMIN_EMAILS).includes(o.e) && !lista(E.SHARK_ALLOWED_DOMAINS).includes((o.e || '').split('@')[1])) return null; } return { user: o.u, name: o.n, role: o.r, email: o.e, prov: o.p, main: o.u === principal() }; },
    // proteção contra pedidos de outros sites usando o cookie
    origemOk(req) { if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true; const o = req.headers.origin || req.headers.referer; if (!o) return true; try { const h = new URL(o).host; return h === (req.headers['x-forwarded-host'] || req.headers.host); } catch { return false; } },
    // rotas públicas de login; devolve true se tratou o pedido
    async rotas(req, res, p, url, verificarSenha) {
      if (p === '/auth/opcoes') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(opcoes())); return true; }
      if (p === '/auth/sair') { res.writeHead(302, { location: '/login.html?saiu=1', 'set-cookie': ck(req, 'shark_s', '', 0) }); res.end(); return true; }
      if (p === '/auth/senha' && req.method === 'POST') {
        const b = await formBody(req), id = verificarSenha(String(b.user || ''), String(b.pass || ''));
        if (!id) { await new Promise(ok => setTimeout(ok, 600)); res.writeHead(302, { location: '/login.html?erro=' + encodeURIComponent('usuário ou senha incorretos') + '&email=' + encodeURIComponent(String(b.user || '')) + '&passo=senha', 'cache-control': 'no-store' }); res.end(); return true; }
        entrar(req, res, { ...id, prov: id.main ? 'env' : 'senha' }, voltaOk(b.volta)); return true;
      }
      if (p === '/auth/codigo/enviar' && req.method === 'POST') {
        const b = await formBody(req); try { await enviarCodigo(b.email, req); } catch (e) { console.error('[login código]', e.message); }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end('{"ok":true}'); return true;// mesma resposta sempre: não revela quem tem acesso
      }
      if (p === '/auth/codigo/entrar' && req.method === 'POST') {
        const b = await formBody(req), email = String(b.email || '').trim().toLowerCase();
        if (!conferirCodigo(email, b.code)) { await new Promise(ok => setTimeout(ok, 600)); return erroPagina(res, 'código inválido ou expirado', email), true; }
        const id = identidade(email, '', 'email'); if (id.erro) return erroPagina(res, id.erro), true;
        console.log(`[login] ${email} entrou com código por e-mail`); entrar(req, res, id, voltaOk(b.volta)); return true;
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
      if (p === '/auth/microsoft') { const m = microsoft(); if (!m) return erroPagina(res, 'login com Microsoft não configurado'), true;
        return iniciar('microsoft', E.MICROSOFT_AUTH_URL || `https://login.microsoftonline.com/${m.tenant}/oauth2/v2.0/authorize`, { client_id: m.id, redirect_uri: base(req) + '/auth/microsoft/callback', response_type: 'code', response_mode: 'query', scope: 'openid email profile', prompt: 'select_account' }); }
      if (p === '/auth/microsoft/callback') {
        const m = microsoft(), o = estado(req, url.searchParams.get('state'));
        if (!m || !o) return erroPagina(res, 'sessão de login expirada; tente de novo'), true;
        if (url.searchParams.get('error')) return erroPagina(res, 'login cancelado'), true;
        try {
          const r = await fetch(E.MICROSOFT_TOKEN_URL || `https://login.microsoftonline.com/${m.tenant}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: m.id, client_secret: m.secret, redirect_uri: base(req) + '/auth/microsoft/callback', grant_type: 'authorization_code', scope: 'openid email profile' }) });
          const j = await r.json(); if (!r.ok || !j.id_token) throw new Error(j.error_description?.split('\r\n')[0] || j.error || 'troca do código falhou');
          const c = claims(j.id_token); if (!c || c.aud !== m.id || !/^https:\/\/login\.microsoftonline\.com\/[\w-]+\/v2\.0$/.test(c.iss) || c.exp * 1000 < Date.now() || c.nonce !== o.nonce) throw new Error('resposta da Microsoft inválida');
          const id = identidade(c.email || c.preferred_username, c.name, 'microsoft'); if (id.erro) return erroPagina(res, id.erro), true;
          console.log(`[login] ${id.email} entrou com Microsoft`); entrar(req, res, id, o.volta); return true;
        } catch (e) { console.error('[login microsoft]', e.message); return erroPagina(res, 'não foi possível entrar com Microsoft: ' + e.message), true; }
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
