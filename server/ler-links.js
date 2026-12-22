// Leitura de links do projeto (site, página, Google Docs público) para alimentar a análise.
// Segurança: só http/https, só endereços públicos (bloqueia rede interna, localhost e metadados de nuvem),
// cada redirecionamento é conferido de novo, tamanho e tempo limitados.
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_TEXTO = 20000;          // caracteres guardados por página
const TEMPO_MS = 15000;
const MAX_REDIR = 4;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 SharkEstudio/1.1';
// leitor de reserva para sites montados por JavaScript, PDFs e arquivos do Drive: r.jina.ai renderiza a página e devolve o texto.
// SHARK_LEITOR_JS=off desliga; JINA_API_KEY (opcional) aumenta o limite de uso; SHARK_LEITOR_URL troca o endereço do leitor.
const leitorOff = () => (process.env.SHARK_LEITOR_JS || 'jina').toLowerCase() === 'off';// lido na hora: o .env é carregado depois dos imports
const MIN_TEXTO = 600;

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
  m = u.href.match(/^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/);
  if (m) return new URL(`https://drive.google.com/uc?export=download&id=${m[1]}`);
  u.hash = '';
  return u;
}
async function lerComLeitor(u) {
  if (leitorOff()) throw new Error('leitor desligado');
  await conferirHost(u);
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
  try {
    const h = { accept: 'text/plain', 'x-return-format': 'text', 'x-timeout': '25' };
    if (process.env.JINA_API_KEY) h.authorization = 'Bearer ' + process.env.JINA_API_KEY;
    const r = await fetch((process.env.SHARK_LEITOR_URL || 'https://r.jina.ai/') + u.href, { headers: h, signal: ac.signal });
    if (!r.ok) throw new Error('leitor respondeu ' + r.status);
    const txt = (await r.text()).slice(0, 200000);
    const titulo = (txt.match(/^Title:\s*(.+)$/m) || [])[1] || '';
    const corpo = txt.replace(/^(Title|URL Source|Published Time|Warning):.*$/gm, '').replace(/^Markdown Content:\s*$/m, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
    return { titulo, texto: corpo };
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'leitor: tempo esgotado' : e.message); }
  finally { clearTimeout(t); }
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
    if (tipo.includes('pdf') || /octet-stream|officedocument|msword/.test(tipo)) { clearTimeout(t); ac.abort(); throw Object.assign(new Error('arquivo (PDF ou Office): lido pelo leitor'), { leitor: true }); }
    if (tipo && !/text\/|html|xml|json|csv/.test(tipo)) { clearTimeout(t); ac.abort(); throw Object.assign(new Error(`tipo de arquivo não suportado (${tipo.split(';')[0]})`), { leitor: true }); }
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
  const estado = [];
  for (const m of html.matchAll(/<script[^>]+(?:id=["']__NEXT_DATA__["']|type=["']application\/json["'])[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const vis = new Set(); const walk = v => { if (estado.join(' ').length > 8000) return; if (typeof v === 'string') { const x = v.trim(); if (x.length > 25 && !/^(https?:|\/|data:|[\w-]+\.(js|css|png|jpe?g|svg|webp))/i.test(x) && /\s/.test(x) && !vis.has(x)) { vis.add(x); estado.push(x.replace(/<[^>]+>/g, ' ')); } } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); }; walk(JSON.parse(m[1])); } catch {}
  }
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
  return { titulo: og || titulo, descricao: desc, texto: (ld ? `Dados estruturados: ${ld}\n` : '') + t + (estado.length ? `\nConteúdo da página: ${estado.join('\n')}` : ''), links };
}
async function lerUma(u) {
  let base;
  try {
    const { final, tipo, corpo } = await baixar(u);
    const html = /html|xml/.test(tipo) || /^\s*<(!doctype|html)/i.test(corpo);
    base = { url: u.href, final, ...(html ? htmlParaTexto(corpo, final) : { titulo: '', descricao: '', texto: corpo.replace(/\r/g, ''), links: [] }) };
  } catch (e) {
    if (!e.leitor && leitorOff()) throw e;
    try { const j = await lerComLeitor(u); return { url: u.href, final: u.href, titulo: j.titulo, descricao: '', texto: j.texto, links: [], via: 'leitor' }; }
    catch (e2) { throw new Error(e.leitor ? e.message.replace(': lido pelo leitor', '') + ' · ' + e2.message : e.message); }
  }
  // pouco texto: provavelmente montado por JavaScript; tenta o leitor que renderiza a página
  if ((base.texto || '').replace(/\s+/g, ' ').length < MIN_TEXTO && !leitorOff()) {
    try { const j = await lerComLeitor(new URL(base.final || u.href)); if (j.texto.length > (base.texto || '').length) return { ...base, titulo: base.titulo || j.titulo, texto: [base.descricao, base.texto, j.texto].filter(Boolean).join('\n'), via: 'leitor' }; } catch {}
  }
  return base;
}
async function lerSitemap(origem) {
  try { const { corpo } = await baixar(new URL('/sitemap.xml', origem)); return [...corpo.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => ({ url: entidades(m[1]), txt: '' })).slice(0, 300); } catch { return []; }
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
      if (seguir && !p.links?.length) p.links = await lerSitemap(p.final);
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
    return { url: p.url, final: p.final, interna: !!p.interna, titulo: (p.titulo || '').slice(0, 200), descricao: (p.descricao || '').slice(0, 500), texto, chars: texto.length, via: p.via || 'direto', aviso };
  });
}
