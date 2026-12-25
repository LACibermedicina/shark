#!/usr/bin/env bash
# Ativa o login com Google, Microsoft, Apple e/ou código por e-mail no SHARK — rodar NA VPS, como root:
#   bash /opt/shark/deploy/configurar-login.sh
# Pergunta as credenciais (os segredos não aparecem na tela), grava em server/.env e reinicia o serviço.
# Enter sem digitar nada mantém o valor atual.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then exec sudo bash "$0" "$@"; fi
APP="$(cd "$(dirname "$0")/.." && pwd)"; ENVF="$APP/server/.env"
[ -f "$ENVF" ] || { echo "❌ Não achei $ENVF. Rode antes: bash deploy/vps-preparar.sh"; exit 1; }
cp "$ENVF" "$ENVF.bak.$(date +%s)"
lerenv(){ { grep -E "^$1=" "$ENVF" || true; } | tail -1 | cut -d= -f2-; }
gravar(){ local tmp; tmp="$(mktemp)"; { grep -vE "^$1=" "$ENVF" || true; printf '%s=%s\n' "$1" "$2"; } > "$tmp"; cat "$tmp" > "$ENVF"; rm -f "$tmp"; }
limpar(){ printf '%s' "$1" | sed -e 's/\x1b\[20[01]~//g' | tr -d '\r\n\t"'"'"''; }
perguntar(){ # $1 variável, $2 texto, $3 "s" se segredo
  local atual v; atual="$(lerenv "$1")"
  if [ "${3:-}" = s ]; then printf '   %s %s: ' "$2" "$( [ -n "$atual" ] && echo "[configurado, Enter mantém]" )"; read -rs v; echo
  else printf '   %s %s: ' "$2" "$( [ -n "$atual" ] && echo "[$atual]" )"; read -r v; fi
  v="$(limpar "$v")"; [ -n "$v" ] && gravar "$1" "$v"; return 0
}
printf '\033[?2004l'; trap 'printf "\033[?2004h"' EXIT
URL="$(lerenv SHARK_PUBLIC_URL)"; URL="${URL:-https://shark.m3d.pro}"
echo "── Login do SHARK"
perguntar SHARK_PUBLIC_URL "Endereço público (ex.: https://shark.m3d.pro)"; URL="$(lerenv SHARK_PUBLIC_URL)"; URL="${URL:-https://shark.m3d.pro}"; gravar SHARK_PUBLIC_URL "${URL%/}"; URL="${URL%/}"

echo
echo "── Google (console.cloud.google.com > APIs e serviços > Credenciais > Criar credenciais > ID do cliente OAuth > Aplicativo da Web)"
echo "   Origem JavaScript autorizada:   $URL"
echo "   URI de redirecionamento:        $URL/auth/google/callback"
echo "   (Enter em branco para pular o Google)"
perguntar GOOGLE_CLIENT_ID "ID do cliente (termina em .apps.googleusercontent.com)"
perguntar GOOGLE_CLIENT_SECRET "Chave secreta do cliente" s

echo
echo "── Apple (developer.apple.com > Certificates, IDs & Profiles; exige conta Apple Developer)"
echo "   1) Identifiers > App IDs: ative \"Sign in with Apple\" no App ID principal."
echo "   2) Identifiers > Services IDs: crie um (ex.: pro.m3d.shark), ative Sign in with Apple e configure:"
echo "        Domains and Subdomains:  ${URL#https://}"
echo "        Return URLs:             $URL/auth/apple/callback"
echo "   3) Keys: crie uma chave com Sign in with Apple e baixe o arquivo .p8 (só dá para baixar uma vez)."
echo "   (Enter em branco para pular a Apple)"
perguntar APPLE_SERVICES_ID "Services ID (ex.: pro.m3d.shark)"
perguntar APPLE_TEAM_ID "Team ID (10 caracteres, no canto superior direito do portal)"
perguntar APPLE_KEY_ID "Key ID da chave .p8"
printf '   Caminho do arquivo .p8 nesta VPS (envie antes com scp; Enter mantém): '; read -r P8; P8="$(limpar "$P8")"
if [ -n "$P8" ]; then
  [ -f "$P8" ] || { echo "   ❌ Arquivo não encontrado: $P8"; exit 1; }
  grep -q "BEGIN PRIVATE KEY" "$P8" || { echo "   ❌ Não parece uma chave .p8"; exit 1; }
  DEST="$APP/server/apple-authkey.p8"; install -m 600 "$P8" "$DEST"
  DONO="$(stat -c %U "$APP/server/data" 2>/dev/null || stat -c %U "$APP/server")"; chown "$DONO" "$DEST" 2>/dev/null || true
  gravar APPLE_PRIVATE_KEY_FILE "$DEST"; echo "   ✔ Chave copiada para $DEST (só o serviço lê)"
fi

echo
echo "── Microsoft (portal.azure.com > Microsoft Entra ID > Registros de aplicativo > Novo registro)"
echo "   Tipos de conta: \"Contas em qualquer diretório organizacional e contas Microsoft pessoais\""
echo "   URI de redirecionamento (Web): $URL/auth/microsoft/callback"
echo "   Depois: Certificados e segredos > Novo segredo do cliente (copie o VALOR, não o ID)."
echo "   (Enter em branco para pular a Microsoft)"
perguntar MICROSOFT_CLIENT_ID "ID do aplicativo (cliente)"
perguntar MICROSOFT_CLIENT_SECRET "Valor do segredo do cliente" s
perguntar MICROSOFT_TENANT "Locatário: common (qualquer conta), organizations ou o ID da sua organização"

echo
echo "── Código de acesso por e-mail (SMTP) — permite entrar só com o e-mail, sem senha"
echo "   Use o SMTP do seu provedor de e-mail (ex.: smtp.gmail.com com senha de app, Zoho, SES, Brevo)."
echo "   (Enter em branco para pular)"
perguntar SMTP_HOST "Servidor SMTP"
perguntar SMTP_PORT "Porta (465 = SSL, 587 = STARTTLS)"
perguntar SMTP_USER "Usuário SMTP"
perguntar SMTP_PASS "Senha SMTP" s
perguntar SMTP_FROM "Remetente (ex.: SHARK <shark@m3d.pro>)"

echo
echo "── Quem pode entrar com Google/Microsoft/Apple/código"
echo "   Por padrão só entram e-mails cadastrados em Usuários (no hub ou: node server/usuarios.js email <usuario> <email>)."
perguntar SHARK_ADMIN_EMAILS "E-mails administradores, separados por vírgula"
perguntar SHARK_ALLOWED_DOMAINS "Domínios liberados para entrar sozinhos (ex.: m3d.pro), separados por vírgula"
perguntar SHARK_DEFAULT_ROLE "Papel de quem entra por domínio liberado (admin, editor ou leitor)"

systemctl restart shark && sleep 1
echo
echo "✔ Serviço reiniciado. Opções ativas: $(curl -fsS --max-time 5 "http://127.0.0.1:$(lerenv PORT)/auth/opcoes" 2>/dev/null || echo '(não consegui consultar)')"
echo "  Teste em $URL/login.html"
