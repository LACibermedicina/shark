// SHARK — usuários e papéis (admin, editor, leitor) guardados em data/users.json com senha em scrypt.
// O usuário do .env (SHARK_USER / SHARK_PASSWORD) é sempre o administrador principal.
// Uso pela linha de comando:
//   node usuarios.js listar
//   node usuarios.js criar <usuario|email> <admin|editor|leitor> [senha] [--trocar]   (sem senha: gera uma; --trocar exige nova senha no 1º login)
//   node usuarios.js exigir <usuario>   (pede nova senha no próximo login)
//   node usuarios.js senha <usuario> [senha]
//   node usuarios.js papel <usuario> <admin|editor|leitor>
//   node usuarios.js email <usuario> <email>   (para entrar com Google ou Apple)
//   node usuarios.js excluir <usuario>
import crypto from 'node:crypto';
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync, statSync, chownSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROLES = ['admin', 'editor', 'leitor'];
const okUser = u => /^[a-z0-9._-]{3,32}$/i.test(String(u || ''));
const hashPass = (pass, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(String(pass), salt, 32).toString('hex') });
export const gerarSenha = () => crypto.randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);

export function criarStore(file) {
  let cache = null, mt = 0;
  const ler = () => { let m = 0; try { m = statSync(file).mtimeMs; } catch {} if (cache && m === mt) return cache; mt = m; try { cache = JSON.parse(readFileSync(file, 'utf8')); } catch { cache = { users: [] }; } if (!Array.isArray(cache.users)) cache.users = []; return cache; };
  const gravar = d => {
    mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
    // rodando como root (linha de comando na VPS): o arquivo fica com o dono da pasta de dados, para o serviço conseguir ler
    try { if (process.getuid && process.getuid() === 0) { const st = statSync(path.dirname(file)); chownSync(tmp, st.uid, st.gid); } } catch {}
    renameSync(tmp, file); cache = d; try { mt = statSync(file).mtimeMs; } catch {}
  };
  const pub = u => ({ user: u.user, name: u.name || '', email: u.email || '', role: u.role, active: u.active !== false, created: u.created || 0, lastLogin: u.lastLogin || 0, externo: !!u.externo, trocar: !!u.trocar });
  const okEmail = e => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e));
  return {
    listar: () => ler().users.map(pub),
    achar: user => ler().users.find(x => x.user.toLowerCase() === String(user || '').toLowerCase()),
    acharEmail(email) { const e = String(email || '').toLowerCase(); if (!e) return null; const u = ler().users.find(x => (x.email || '').toLowerCase() === e); return u ? pub(u) : null; },
    tocar(user) { const d = ler(), u = d.users.find(x => x.user.toLowerCase() === String(user).toLowerCase()); if (u && Date.now() - (u.lastLogin || 0) > 10 * 60e3) { u.lastLogin = Date.now(); try { gravar(d); } catch {} } },
    // usuário criado no 1º login por Google/Apple (domínio liberado): sem senha local
    criarExterno({ email, name, role }) { const d = ler(); let base = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24) || 'usuario'; if (base.length < 3) base += 'usr'; let user = base, i = 2; while (d.users.some(x => x.user.toLowerCase() === user)) user = base + (i++); d.users.push({ user, name: String(name || '').slice(0, 80), email: String(email).toLowerCase(), role, active: true, externo: true, created: Date.now(), lastLogin: Date.now(), ...hashPass(crypto.randomBytes(32).toString('hex')) }); gravar(d); return pub(d.users.at(-1)); },
    verificar(user, pass) {
      const u = this.achar(user); if (!u || u.active === false) return null;
      const h = crypto.scryptSync(String(pass), u.salt, 32), ok = h.length === Buffer.from(u.hash, 'hex').length && crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'));
      if (!ok) return null;
      if (Date.now() - (u.lastLogin || 0) > 10 * 60e3) { u.lastLogin = Date.now(); try { gravar(ler()); } catch {} }
      return pub(u);
    },
    criar({ user, pass, role, name, email, trocar }, reservado) {
      if (!okUser(user)) throw Object.assign(new Error('usuário inválido: use 3 a 32 letras, números, ponto, hífen ou sublinhado'), { code: 400 });
      if (reservado && user.toLowerCase() === reservado.toLowerCase()) throw Object.assign(new Error('esse nome é do administrador principal'), { code: 400 });
      if (this.achar(user)) throw Object.assign(new Error('usuário já existe'), { code: 409 });
      if (!ROLES.includes(role)) throw Object.assign(new Error('papel inválido'), { code: 400 });
      if (String(pass || '').length < 8) throw Object.assign(new Error('a senha precisa ter pelo menos 8 caracteres'), { code: 400 });
      if (!okEmail(email)) throw Object.assign(new Error('e-mail inválido'), { code: 400 });
      if (email && this.acharEmail(email)) throw Object.assign(new Error('e-mail já usado por outro usuário'), { code: 409 });
      const d = ler(); d.users.push({ user, name: String(name || '').slice(0, 80), email: String(email || '').toLowerCase(), role, active: true, trocar: !!trocar, created: Date.now(), ...hashPass(pass) }); gravar(d); return pub(this.achar(user));
    },
    alterar(user, { role, pass, name, active, email, trocar }) {
      const d = ler(), u = d.users.find(x => x.user.toLowerCase() === String(user).toLowerCase());
      if (!u) throw Object.assign(new Error('usuário não encontrado'), { code: 404 });
      if (role != null) { if (!ROLES.includes(role)) throw Object.assign(new Error('papel inválido'), { code: 400 }); u.role = role; }
      if (pass != null && pass !== '') { if (String(pass).length < 8) throw Object.assign(new Error('a senha precisa ter pelo menos 8 caracteres'), { code: 400 }); Object.assign(u, hashPass(pass)); }
      if (trocar != null) u.trocar = !!trocar;
      if (name != null) u.name = String(name).slice(0, 80);
      if (active != null) u.active = !!active;
      if (email != null) { if (!okEmail(email)) throw Object.assign(new Error('e-mail inválido'), { code: 400 }); const e = String(email).trim().toLowerCase(); if (e && d.users.some(x => x !== u && (x.email || '').toLowerCase() === e)) throw Object.assign(new Error('e-mail já usado por outro usuário'), { code: 409 }); u.email = e; }
      gravar(d); return pub(u);
    },
    // o próprio usuário troca a senha (confere a atual; tira a exigência de troca)
    trocarPropria(user, atual, nova) {
      const d = ler(), u = d.users.find(x => x.user.toLowerCase() === String(user).toLowerCase());
      if (!u) throw Object.assign(new Error('usuário não encontrado'), { code: 404 });
      if (!this.verificar(u.user, atual)) throw Object.assign(new Error('a senha atual não confere'), { code: 400 });
      if (String(nova || '').length < 8) throw Object.assign(new Error('a nova senha precisa ter pelo menos 8 caracteres'), { code: 400 });
      if (nova === atual) throw Object.assign(new Error('a nova senha precisa ser diferente da atual'), { code: 400 });
      const d2 = ler(), u2 = d2.users.find(x => x.user === u.user); Object.assign(u2, hashPass(nova)); u2.trocar = false; gravar(d2); return pub(u2);
    },
    excluir(user) { const d = ler(), n = d.users.length; d.users = d.users.filter(x => x.user.toLowerCase() !== String(user).toLowerCase()); if (d.users.length === n) throw Object.assign(new Error('usuário não encontrado'), { code: 404 }); gravar(d); }
  };
}

// linha de comando
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = path.dirname(fileURLToPath(import.meta.url)), envF = path.join(ROOT, '.env'), env = {};
  if (existsSync(envF)) for (const l of readFileSync(envF, 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0 && !l.trim().startsWith('#')) env[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, ''); }
  const dataDir = path.resolve(ROOT, process.env.DATA_DIR || env.DATA_DIR || 'data/projects');
  const S = criarStore(path.join(path.dirname(dataDir), 'users.json'));
  const args = process.argv.slice(2), TROCAR = args.includes('--trocar');
  let [cmd, user, a, b] = args.filter(x => x !== '--trocar');
  let emailDe = '';
  if (cmd === 'criar' && String(user || '').includes('@')) { emailDe = user.toLowerCase(); user = emailDe.split('@')[0].replace(/[^a-z0-9._-]/g, '').slice(0, 32); if (user.length < 3) user += 'usr'; }
  else if (user && String(user).includes('@')) { const x = S.acharEmail(user); if (x) user = x.user; }
  try {
    if (cmd === 'listar' || !cmd) { console.log(`principal (.env): ${env.SHARK_USER || 'shark'} · admin`); for (const u of S.listar()) console.log(`${u.user} · ${u.role}${u.email ? ' · ' + u.email : ''}${u.active ? '' : ' · desativado'}${u.trocar ? ' · troca de senha pendente' : ''}${u.name ? ' · ' + u.name : ''}`); }
    else if (cmd === 'criar') { const pass = b || gerarSenha(); S.criar({ user, role: a, pass, email: emailDe, trocar: TROCAR }, env.SHARK_USER || 'shark'); console.log(`criado: ${user} (${a})${emailDe ? ' · ' + emailDe : ''}${b ? '' : `  senha: ${pass}`}${TROCAR ? ' · troca de senha no 1º login' : ''}`); }
    else if (cmd === 'exigir') { S.alterar(user, { trocar: true }); console.log(`${user} vai definir uma nova senha no próximo login`); }
    else if (cmd === 'senha') { const pass = a || gerarSenha(); S.alterar(user, { pass, trocar: TROCAR }); console.log(`senha trocada: ${user}${a ? '' : `  nova senha: ${pass}`}`); }
    else if (cmd === 'papel') { S.alterar(user, { role: a }); console.log(`papel de ${user}: ${a}`); }
    else if (cmd === 'excluir') { S.excluir(user); console.log(`excluído: ${user}`); }
    else if (cmd === 'email') { S.alterar(user, { email: a || '' }); console.log(`e-mail de ${user}: ${a || '(nenhum)'}`); }
    else { console.log('comandos: listar | criar <usuario|email> <admin|editor|leitor> [senha] [--trocar] | exigir <usuario> | senha <usuario> [senha] | papel <usuario> <papel> | email <usuario> <email> | excluir <usuario>'); process.exitCode = 1; }
    if (['criar', 'senha', 'papel', 'excluir', 'email', 'exigir'].includes(cmd)) console.log('(vale na hora; não precisa reiniciar o serviço)');
  } catch (e) { console.error('erro:', e.message); process.exitCode = 1; }
}
