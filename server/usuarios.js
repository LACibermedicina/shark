// SHARK — usuários e papéis (admin, editor, leitor) guardados em data/users.json com senha em scrypt.
// O usuário do .env (SHARK_USER / SHARK_PASSWORD) é sempre o administrador principal.
// Uso pela linha de comando:
//   node usuarios.js listar
//   node usuarios.js criar <usuario> <admin|editor|leitor> [senha]   (sem senha: gera uma)
//   node usuarios.js senha <usuario> [senha]
//   node usuarios.js papel <usuario> <admin|editor|leitor>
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
  let cache = null;
  const ler = () => { if (cache) return cache; try { cache = JSON.parse(readFileSync(file, 'utf8')); } catch { cache = { users: [] }; } if (!Array.isArray(cache.users)) cache.users = []; return cache; };
  const gravar = d => {
    mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
    // rodando como root (linha de comando na VPS): o arquivo fica com o dono da pasta de dados, para o serviço conseguir ler
    try { if (process.getuid && process.getuid() === 0) { const st = statSync(path.dirname(file)); chownSync(tmp, st.uid, st.gid); } } catch {}
    renameSync(tmp, file); cache = d;
  };
  const pub = u => ({ user: u.user, name: u.name || '', role: u.role, active: u.active !== false, created: u.created || 0, lastLogin: u.lastLogin || 0 });
  return {
    listar: () => ler().users.map(pub),
    achar: user => ler().users.find(x => x.user.toLowerCase() === String(user || '').toLowerCase()),
    verificar(user, pass) {
      const u = this.achar(user); if (!u || u.active === false) return null;
      const h = crypto.scryptSync(String(pass), u.salt, 32), ok = h.length === Buffer.from(u.hash, 'hex').length && crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'));
      if (!ok) return null;
      if (Date.now() - (u.lastLogin || 0) > 10 * 60e3) { u.lastLogin = Date.now(); try { gravar(ler()); } catch {} }
      return pub(u);
    },
    criar({ user, pass, role, name }, reservado) {
      if (!okUser(user)) throw Object.assign(new Error('usuário inválido: use 3 a 32 letras, números, ponto, hífen ou sublinhado'), { code: 400 });
      if (reservado && user.toLowerCase() === reservado.toLowerCase()) throw Object.assign(new Error('esse nome é do administrador principal'), { code: 400 });
      if (this.achar(user)) throw Object.assign(new Error('usuário já existe'), { code: 409 });
      if (!ROLES.includes(role)) throw Object.assign(new Error('papel inválido'), { code: 400 });
      if (String(pass || '').length < 8) throw Object.assign(new Error('a senha precisa ter pelo menos 8 caracteres'), { code: 400 });
      const d = ler(); d.users.push({ user, name: String(name || '').slice(0, 80), role, active: true, created: Date.now(), ...hashPass(pass) }); gravar(d); return pub(this.achar(user));
    },
    alterar(user, { role, pass, name, active }) {
      const d = ler(), u = d.users.find(x => x.user.toLowerCase() === String(user).toLowerCase());
      if (!u) throw Object.assign(new Error('usuário não encontrado'), { code: 404 });
      if (role != null) { if (!ROLES.includes(role)) throw Object.assign(new Error('papel inválido'), { code: 400 }); u.role = role; }
      if (pass != null && pass !== '') { if (String(pass).length < 8) throw Object.assign(new Error('a senha precisa ter pelo menos 8 caracteres'), { code: 400 }); Object.assign(u, hashPass(pass)); }
      if (name != null) u.name = String(name).slice(0, 80);
      if (active != null) u.active = !!active;
      gravar(d); return pub(u);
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
  const [cmd, user, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'listar' || !cmd) { console.log(`principal (.env): ${env.SHARK_USER || 'shark'} · admin`); for (const u of S.listar()) console.log(`${u.user} · ${u.role}${u.active ? '' : ' · desativado'}${u.name ? ' · ' + u.name : ''}`); }
    else if (cmd === 'criar') { const pass = b || gerarSenha(); S.criar({ user, role: a, pass }, env.SHARK_USER || 'shark'); console.log(`criado: ${user} (${a})${b ? '' : `  senha: ${pass}`}`); }
    else if (cmd === 'senha') { const pass = a || gerarSenha(); S.alterar(user, { pass }); console.log(`senha trocada: ${user}${a ? '' : `  nova senha: ${pass}`}`); }
    else if (cmd === 'papel') { S.alterar(user, { role: a }); console.log(`papel de ${user}: ${a}`); }
    else if (cmd === 'excluir') { S.excluir(user); console.log(`excluído: ${user}`); }
    else { console.log('comandos: listar | criar <usuario> <admin|editor|leitor> [senha] | senha <usuario> [senha] | papel <usuario> <papel> | excluir <usuario>'); process.exitCode = 1; }
    if (['criar', 'senha', 'papel', 'excluir'].includes(cmd)) console.log('(vale na hora; não precisa reiniciar o serviço)');
  } catch (e) { console.error('erro:', e.message); process.exitCode = 1; }
}
