// SHARK — envio de e-mail por SMTP sem dependências (porta 465 com TLS direto ou 587/25 com STARTTLS).
// Configuração: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM.
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';

export const smtpConfigurado = () => !!(process.env.SMTP_HOST && (process.env.SMTP_FROM || process.env.SMTP_USER));

function leitor(sock) {
  let buf = '', espera = null;
  const tentar = () => {
    if (!espera) return;
    const linhas = buf.split('\r\n');
    for (let i = 0; i < linhas.length - 1; i++) {
      if (/^\d{3} /.test(linhas[i])) { const resp = linhas.slice(0, i + 1).join('\n'); buf = linhas.slice(i + 1).join('\r\n'); const e = espera; espera = null; e.ok({ code: +linhas[i].slice(0, 3), text: resp }); return; }
    }
  };
  const onData = d => { buf += d.toString('utf8'); tentar(); };
  sock.on('data', onData);
  return {
    proxima: () => new Promise((ok, ko) => { espera = { ok, ko }; const t = setTimeout(() => { if (espera) { espera = null; ko(new Error('SMTP: tempo esgotado')); } }, 20000); const ok2 = espera.ok; espera.ok = r => { clearTimeout(t); ok2(r); }; tentar(); }),
    soltar: () => sock.off('data', onData)
  };
}
const enc = s => `=?UTF-8?B?${Buffer.from(String(s)).toString('base64')}?=`;
const addr = s => (String(s).match(/<([^>]+)>/) || [null, String(s).trim()])[1];

export async function enviarEmail({ to, subject, text }) {
  const E = process.env, host = E.SMTP_HOST, port = +(E.SMTP_PORT || 587), from = E.SMTP_FROM || E.SMTP_USER;
  if (!host) throw new Error('SMTP não configurado');
  let sock = port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  sock.setTimeout(30000, () => sock.destroy(new Error('SMTP: conexão parada')));
  await new Promise((ok, ko) => { sock.once(port === 465 ? 'secureConnect' : 'connect', ok); sock.once('error', ko); });
  let L = leitor(sock);
  const cmd = async (linha, esperado) => { if (linha != null) sock.write(linha + '\r\n'); const r = await L.proxima(); if (esperado && !esperado.includes(r.code)) throw new Error(`SMTP ${r.code}: ${r.text.split('\n').pop().slice(4, 200)}`); return r; };
  try {
    await cmd(null, [220]);
    const nome = os.hostname() || 'shark';
    let ehlo = await cmd(`EHLO ${nome}`, [250]);
    if (port !== 465 && /STARTTLS/i.test(ehlo.text)) {
      await cmd('STARTTLS', [220]); L.soltar();
      sock = tls.connect({ socket: sock, servername: host }); await new Promise((ok, ko) => { sock.once('secureConnect', ok); sock.once('error', ko); });
      L = leitor(sock); ehlo = await cmd(`EHLO ${nome}`, [250]);
    }
    if (E.SMTP_USER) { await cmd('AUTH LOGIN', [334]); await cmd(Buffer.from(E.SMTP_USER).toString('base64'), [334]); await cmd(Buffer.from(E.SMTP_PASS || '').toString('base64'), [235]); }
    await cmd(`MAIL FROM:<${addr(from)}>`, [250]);
    await cmd(`RCPT TO:<${addr(to)}>`, [250, 251]);
    await cmd('DATA', [354]);
    const corpo = Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\r\n');
    const msg = [`From: ${/</.test(from) ? from : `SHARK <${from}>`}`, `To: <${addr(to)}>`, `Subject: ${enc(subject)}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@${(addr(from).split('@')[1] || 'shark')}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', corpo, '.'].join('\r\n');
    await cmd(msg, [250]);
    await cmd('QUIT').catch(() => {});
  } finally { sock.end(); }
}
