// Leitura de links do projeto (site, página, Google Docs público) para alimentar a análise.
// Segurança: só http/https, só endereços públicos (bloqueia rede interna, localhost e metadados de nuvem),
// cada redirecionamento é conferido de novo, tamanho e tempo limitados.
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_TEXTO = 14000;          // caracteres guardados por página
const TEMPO_MS = 15000;
const MAX_REDIR = 4;
const UA = 'Mozilla/5.0 (compatible; SharkEstudioMercado/1.0; +https://shark.m3d.pro)';
const INTERNAS = /sobre|about|quem-somos|empresa|company|produto|product|servi[cç]o|service|solu[cç]|solution|pre[cç]o|pricing|plano|plans|equipe|team|time\b|investid|investor|impacto|impact|clientes|customers|cases|como-funciona|how-it-works|features|recursos|faq/i;

function ipPrivado(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const x = ip.toLowerCase();
  if (x.startsWith('::ffff:')) return ipPrivado(x.slice(7));
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('ff');
}
async function conferirHost(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('só links http ou https');
  if (u.username || u.password) throw new Error('link com usuário/senha não é aceito');
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new Error('porta não permitida');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('endereço interno');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map(r => r.address);
  if (!ips.length) throw new Error('domínio não encontrado');
  if (ips.some(ipPrivado)) throw new Error('endereço interno não permitido');
}
function ajustarUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  // Google Docs/Slides/Sheets públicos: pega a versão em texto
  let m = u.href.match(/^https:\/\/docs\.google\.com\/document\/d\/([\w-]+)/);
  if (m) return new URL(`https://docs.google.com/document/d/${m[1]}/export?format=txt`);
  m = u.href.match(/^https:\/\/docs\.google\.com\/presentation\/d\/([\w-]+)/);
  if (m) return new URL(`https://docs.google.com/presentation/d/${m[1]}/export/txt`);
  m = u.href.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
  if (m) return new URL(`https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv`);
  u.hash = '';
  return u;
}
async function baixar(u0) {
  let u = u0;
  for (let i = 0; i <= MAX_REDIR; i++) {
    await conferirHost(u);
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), TEMPO_MS);
    let r;
    try { r = await fetch(u, { redirect: 'manual', signal: ac.signal, headers: { 'user-agent': UA, accept: 'text/html,text/plain,text/csv,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.7,es;q=0.6' } }); }
    catch (e) { clearTimeout(t); throw new Error(e.name === 'AbortError' ? 'tempo esgotado' : 'não foi possível conectar'); }
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location')) { clearTimeout(t); u = new URL(r.headers.get('location'), u); continue; }
    if (!r.ok) { clearTimeout(t); throw new Error(`o site respondeu ${r.status}${r.status === 401 || r.status === 403 ? ' (página privada ou bloqueada)' : ''}`); }
    const tipo = (r.headers.get('content-type') || '').toLowerCase();
    if (tipo.includes('pdf')) { clearTimeout(t); throw new Error('PDF ainda não é lido: cole o texto na descrição'); }
    if (tipo && !/text\/|html|xml|json|csv/.test(tipo)) { clearTimeout(t); throw new Error(`tipo de arquivo não suportado (${tipo.split(';')[0]})`); }
    const partes = []; let total = 0;
    try {
      for await (const c of r.body) { total += c.length; if (total > MAX_BYTES) break; partes.push(c); }
    } finally { clearTimeout(t); ac.abort(); }
    const buf = Buffer.concat(partes);
    let cs = (tipo.match(/charset=([\w-]+)/) || [])[1];
    if (!cs) cs = (buf.subarray(0, 2048).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
    let txt; try { txt = new TextDecoder(cs.toLowerCase()).decode(buf); } catch { txt = new TextDecoder('utf-8').decode(buf); }
    return { final: u.href, tipo, corpo: txt };
  }
  throw new Error('redirecionamentos demais');
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', euro: '€', middot: '·', bull: '•', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const entidades = s => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m);
const meta = (h, re) => { const m = h.match(re); return m ? entidades(m[1]).trim() : ''; };
function htmlParaTexto(html, base) {
  const titulo = meta(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const desc = meta(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || meta(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)/i);
  const og = meta(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)/i);
  // dados estruturados (JSON-LD) costumam trazer nome, preço, endereço
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1].trim()).join('\n').slice(0, 3000);
  const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map(m => { try { return { url: new URL(entidades(m[1]), base).href, txt: m[2].replace(/<[^>]+>/g, ' ').trim() }; } catch { return null; } }).filter(Boolean);
  let t = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<h([1-3])[^>]*>/gi, '\n# ')
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|li|ul|ol|tr|table|h[1-6]|blockquote|figure|figcaption|dt|dd|nav|form|label|button)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  t = entidades(t).replace(/[ \t\u00a0]+/g, ' ').split('\n').map(l => l.trim()).filter(l => l.length > 1);
  const vistos = new Set(); t = t.filter(l => (vistos.has(l) ? false : vistos.add(l))).join('\n');
  return { titulo: og || titulo, descricao: desc, texto: (ld ? `Dados estruturados: ${ld}\n` : '') + t, links };
}
async function lerUma(u) {
  const { final, tipo, corpo } = await baixar(u);
  const html = /html|xml/.test(tipo) || /^\s*<(!doctype|html)/i.test(corpo);
  const r = html ? htmlParaTexto(corpo, final) : { titulo: '', descricao: '', texto: corpo.replace(/\r/g, ''), links: [] };
  return { url: u.href, final, ...r };
}

// urls: lista do usuário; seguir: também lê até `extras` páginas internas relevantes do 1º site
export async function lerLinks(urls, { seguir = true, extras = 4 } = {}) {
  const lista = []; const erros = [];
  for (const raw of urls.slice(0, 5)) { try { const u = ajustarUrl(raw); if (u) lista.push(u); } catch { erros.push({ url: String(raw).slice(0, 200), erro: 'link inválido' }); } }
  const paginas = [...erros]; const vistos = new Set();
  for (const u of lista) {
    if (vistos.has(u.href)) continue; vistos.add(u.href);
    try {
      const p = await lerUma(u);
      paginas.push(p);
      if (seguir && p.links?.length) {
        const fim = new URL(p.final), host = fim.hostname.replace(/^www\./, '');
        // link de uma página interna (ex.: github.com/org/projeto): só segue o que estiver dentro do mesmo caminho
        const seg = fim.pathname.split('/').filter(Boolean)[0];
        const dentro = x => !seg || x.pathname === '/' + seg || x.pathname.startsWith('/' + seg + '/');
        const cand = p.links.filter(l => { try { const x = new URL(l.url); return /^https?:$/.test(x.protocol) && x.hostname.replace(/^www\./, '') === host && dentro(x) && (INTERNAS.test(x.pathname) || INTERNAS.test(l.txt)) && !/\.(pdf|jpe?g|png|gif|webp|zip|mp4|svg)$/i.test(x.pathname); } catch { return false; } });
        const unicos = [...new Map(cand.map(l => [l.url.replace(/[?#].*$/, '').replace(/\/$/, ''), l])).values()].filter(l => !vistos.has(l.url)).slice(0, extras);
        const lidas = await Promise.allSettled(unicos.map(l => { vistos.add(l.url); return lerUma(new URL(l.url)); }));
        lidas.forEach((r, i) => paginas.push(r.status === 'fulfilled' ? { ...r.value, interna: true } : { url: unicos[i].url, interna: true, erro: r.reason.message }));
      }
    } catch (e) { paginas.push({ url: u.href, erro: e.message }); }
  }
  // tira das páginas internas as linhas que já apareceram (menus, rodapés)
  const comuns = new Set();
  return paginas.map(p => {
    if (p.erro) return { url: p.url, interna: !!p.interna, erro: p.erro };
    let linhas = (p.texto || '').split('\n');
    if (p.interna) linhas = linhas.filter(l => l.length > 60 || !comuns.has(l));
    linhas.forEach(l => comuns.add(l));
    const texto = linhas.join('\n').slice(0, MAX_TEXTO);
    const aviso = texto.length < 300 ? 'pouco texto: o site pode ser montado por JavaScript; se faltar informação, cole o texto na descrição' : '';
    return { url: p.url, final: p.final, interna: !!p.interna, titulo: (p.titulo || '').slice(0, 200), descricao: (p.descricao || '').slice(0, 500), texto, chars: texto.length, aviso };
  });
}
