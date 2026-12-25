#!/usr/bin/env bash
# Instala ou atualiza o SHARK numa VPS Linux (Ubuntu/Debian), atrás de proxy reverso com HTTPS.
# Uso (root ou sudo), na pasta do app (/opt/shark):
#   bash deploy/vps-preparar.sh [--dominio shark.m3d.pro] [--email voce@exemplo.com] [--porta 3200] [--env /tmp/shark.env] [--chaves-de /opt/appet/server/.env] [--sem-appet]
# É o que o GitHub Actions roda a cada push na main. Pode rodar quantas vezes quiser:
#   1. confere o DNS e instala o Node.js 20 se faltar;
#   2. escolhe uma porta livre acima de 1000 (só na 1ª vez; fica gravada em server/.env) e prende o app em 127.0.0.1;
#   3. copia as credenciais de IA do APPET (mesma VPS), gera a senha de acesso e (re)inicia o serviço "shark";
#   4. configura o proxy reverso do subdomínio (nginx existente, Caddy existente ou instala o nginx) e o HTTPS;
#   5. agenda backup diário dos projetos e confere se tudo responde.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then exec sudo -E bash "$0" "$@"; fi
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
APP_USER="shark"

DOMINIO="shark.m3d.pro"; EMAIL=""; PORTA_PEDIDA=""; ENV_NOVO=""; APPET_ENV="/opt/appet/server/.env"; USAR_APPET=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dominio) DOMINIO="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --porta) PORTA_PEDIDA="${2:-}"; shift 2 ;;
    --env) ENV_NOVO="${2:-}"; shift 2 ;;
    --chaves-de) APPET_ENV="${2:-}"; shift 2 ;;
    --sem-appet) USAR_APPET=0; shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $1" >&2; exit 2 ;;
  esac
done
URL="https://$DOMINIO"

ok()  { printf '\033[32m✔\033[0m %s\n' "$*"; }
av()  { printf '\033[33m!\033[0m %s\n' "$*"; }
erro(){ printf '\033[31m✘\033[0m %s\n' "$*" >&2; }
titulo(){ printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
export DEBIAN_FRONTEND=noninteractive
apt_instalar(){ command -v apt-get >/dev/null 2>&1 || { erro "Sem apt-get: instale manualmente: $*"; return 1; }; apt-get update -qq >/dev/null; apt-get install -y -qq "$@" >/dev/null; }

# ---------- 0) DNS ----------
titulo "DNS de $DOMINIO"
command -v curl >/dev/null 2>&1 || apt_instalar curl ca-certificates
IP_VPS="$(curl -fsS4 --max-time 6 https://api.ipify.org 2>/dev/null || { hostname -I 2>/dev/null || true; } | awk '{print $1}')"
IP_DNS="$( { getent ahostsv4 "$DOMINIO" 2>/dev/null || true; } | awk 'NR==1{print $1}')"
DNS_OK=0
if [ -z "$IP_DNS" ]; then av "$DOMINIO ainda não resolve. Crie um registro A: $DOMINIO -> $IP_VPS (o HTTPS fica para a próxima execução)."
elif [ "$IP_DNS" != "$IP_VPS" ]; then av "$DOMINIO aponta para $IP_DNS, mas esta VPS é $IP_VPS (Cloudflare com proxy laranja também causa isso)."
else DNS_OK=1; ok "$DOMINIO -> $IP_VPS"; fi

# ---------- 1) Node.js ----------
titulo "Node.js"
command -v ss >/dev/null 2>&1 || apt_instalar iproute2
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  av "Instalando Node.js 20…"; curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null; apt_instalar nodejs
fi
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$APP_USER"
# O serviço roda como "$APP_USER" sem acesso a /root e /home: um Node instalado pelo nvm (ex.: /root/.nvm)
# não serve. Usa um Node do sistema (>= 18); se não houver, copia o executável para dentro do app.
versao_ok(){ [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; }
NODE_BIN=""
for c in /usr/bin/node /usr/local/bin/node; do versao_ok "$c" && { NODE_BIN="$c"; break; }; done
if [ -z "$NODE_BIN" ]; then
  ORIG="$(readlink -f "$(command -v node)")"
  mkdir -p "$APP_DIR/runtime"
  install -m 755 "$ORIG" "$APP_DIR/runtime/node"
  NODE_BIN="$APP_DIR/runtime/node"
  ok "Node do nvm ($ORIG) copiado para $NODE_BIN"
fi
sudo -u "$APP_USER" "$NODE_BIN" -v >/dev/null 2>&1 || { erro "O usuário $APP_USER não consegue executar $NODE_BIN"; exit 1; }
ok "Node $("$NODE_BIN" -v) em $NODE_BIN (o SHARK não tem dependências npm)"

# ---------- 2) porta, credenciais de IA e senha ----------
titulo "Porta e credenciais"
ENVC="$APP_DIR/server/.env"
[ -f "$ENVC" ] || { cp "$APP_DIR/server/.env.example" "$ENVC"; sed -i '/^PORT=/d' "$ENVC"; }
lerenv(){ { grep -E "^$1=" "$2" 2>/dev/null || true; } | tail -1 | cut -d= -f2-; }
gravar(){ local tmp; tmp="$(mktemp)"; { grep -vE "^$1=" "$ENVC" || true; printf '%s=%s\n' "$1" "$2"; } > "$tmp"; cat "$tmp" > "$ENVC"; rm -f "$tmp"; }
ocupada(){ ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$1\$"; }
livre_a_partir(){ local p="$1"; while ocupada "$p"; do p=$((p+1)); done; echo "$p"; }

if [ -n "$ENV_NOVO" ] && [ -f "$ENV_NOVO" ]; then
  SALVO_PORTA="$(lerenv PORT "$ENVC")"; SALVA_SENHA="$(lerenv SHARK_PASSWORD "$ENVC")"
  NOVA_SENHA="$(lerenv SHARK_PASSWORD "$ENV_NOVO" | tr -d '\r')"
  { grep -vE '^(PORT|PUBLIC_URL|HOST|SHARK_PASSWORD)=' "$ENV_NOVO" | tr -d '\r'; } > "$ENVC.novo"
  if [ -n "$SALVO_PORTA" ]; then echo "PORT=$SALVO_PORTA" >> "$ENVC.novo"; fi
  if [ -n "$NOVA_SENHA" ]; then echo "SHARK_PASSWORD=$NOVA_SENHA" >> "$ENVC.novo"; elif [ -n "$SALVA_SENHA" ]; then echo "SHARK_PASSWORD=$SALVA_SENHA" >> "$ENVC.novo"; fi
  cat "$ENVC.novo" > "$ENVC"; rm -f "$ENVC.novo" "$ENV_NOVO"; ok "Configuração atualizada a partir do segredo SHARK_ENV"
fi

# credenciais de IA do APPET (mesma VPS): copiadas a cada execução para acompanhar trocas de chave
CHAVES_IA="AI_ORDER ANTHROPIC_API_KEY CLAUDE_MODEL GEMINI_API_KEY GEMINI_MODEL GEMINI_FALLBACK_MODELS POLLINATIONS_API_KEY POLLINATIONS_BASE_URL POLLINATIONS_MODEL AI_POLLINATIONS_ANON OPENAI_API_KEY OPENAI_BASE_URL OPENAI_MODEL OPENAI_ALT_API_KEY OPENAI_ALT_BASE_URL OPENAI_ALT_MODEL"
if [ "$USAR_APPET" -eq 1 ] && [ -r "$APPET_ENV" ]; then
  n=0
  EXTRAS="$(grep -oE '^GEMINI_API_KEY_[0-9]+=' "$APPET_ENV" | tr -d '=' | tr '\n' ' ' || true) GEMINI_FALLBACK_API_KEYS"
  for k in $CHAVES_IA $EXTRAS; do v="$(lerenv "$k" "$APPET_ENV" | tr -d '\r')"; if [ -n "$v" ]; then gravar "$k" "$v"; n=$((n+1)); fi; done
  ok "Credenciais de IA copiadas do APPET ($APPET_ENV): $n variáveis"
elif [ "$USAR_APPET" -eq 1 ]; then av "Não achei $APPET_ENV: usando só as chaves que já estão em server/.env"; fi
[ -n "$(lerenv SHARK_AI_ORDER "$ENVC")" ] || gravar SHARK_AI_ORDER "gemini,pollinations,claude,openai,pollinations_free"
NG=$(for k in GEMINI_API_KEY $(grep -oE "^GEMINI_API_KEY_[0-9]+=" "$ENVC" | tr -d "=") ; do lerenv $k "$ENVC"; done; lerenv GEMINI_FALLBACK_API_KEYS "$ENVC" | tr "," "\n"; lerenv SHARK_GEMINI_API_KEYS "$ENVC" | tr "," "\n")
NG=$(printf "%s\n" "$NG" | sed "/^\s*$/d" | sort -u | wc -l)
[ "$NG" -gt 1 ] && ok "Gemini com $NG chaves (failsafe)" || av "Gemini com 1 chave só. Para cadastrar uma reserva: bash $APP_DIR/deploy/configurar-ia.sh"
ok "Ordem da IA no SHARK: $(lerenv SHARK_AI_ORDER "$ENVC") (mude SHARK_AI_ORDER em $ENVC)"
[ -n "$(lerenv SHARK_PUBLIC_URL "$ENVC")" ] || gravar SHARK_PUBLIC_URL "https://$DOMINIO"
if [ -n "$(lerenv GOOGLE_CLIENT_ID "$ENVC")$(lerenv APPLE_SERVICES_ID "$ENVC")" ]; then ok "Login: $( [ -n "$(lerenv GOOGLE_CLIENT_ID "$ENVC")" ] && echo "Google " )$( [ -n "$(lerenv APPLE_SERVICES_ID "$ENVC")" ] && echo "Apple " )+ usuário/senha"; else av "Login com Google/Apple não configurado. Para ativar: bash $APP_DIR/deploy/configurar-login.sh"; fi
tem_ia=0; for k in ANTHROPIC_API_KEY GEMINI_API_KEY OPENAI_API_KEY POLLINATIONS_API_KEY AI_API_KEY AI_PROVIDER; do [ -n "$(lerenv $k "$ENVC")" ] && tem_ia=1; done
[ "$tem_ia" -eq 1 ] && ok "IA configurada" || av "Nenhuma chave de IA: edite $ENVC (ANTHROPIC_API_KEY, GEMINI_API_KEY ou OPENAI_API_KEY) e rode de novo"

if [ -z "$(lerenv PORT "$ENVC")" ]; then
  if [ -n "$PORTA_PEDIDA" ]; then
    [ "$PORTA_PEDIDA" -gt 1000 ] 2>/dev/null || { erro "--porta deve ser maior que 1000"; exit 2; }
    ocupada "$PORTA_PEDIDA" && { erro "A porta $PORTA_PEDIDA já está em uso."; exit 1; }
    gravar PORT "$PORTA_PEDIDA"
  else gravar PORT "$(livre_a_partir 3200)"; fi
fi
PORTA="$(lerenv PORT "$ENVC")"
SENHA_NOVA=""
if [ -z "$(lerenv SHARK_PASSWORD "$ENVC")" ]; then SENHA_NOVA="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"; gravar SHARK_PASSWORD "$SENHA_NOVA"; fi
[ -n "$(lerenv SHARK_USER "$ENVC")" ] || gravar SHARK_USER shark
gravar PUBLIC_URL "$URL"
gravar HOST "127.0.0.1"
chown "$APP_USER:$APP_USER" "$ENVC"; chmod 600 "$ENVC"
ok "Porta interna: $PORTA (somente 127.0.0.1)"

# ---------- 3) serviço ----------
titulo "Serviço"
mkdir -p "$APP_DIR/server/data/projects"
# só a pasta server/ é do usuário do serviço; o resto fica com o root (assim o "git pull" continua funcionando)
chown -R "$APP_USER:$APP_USER" "$APP_DIR/server"
sed -e "s#__DIR__#$APP_DIR#g" -e "s#__USER__#$APP_USER#g" -e "s#__NODE__#$NODE_BIN#g" "$APP_DIR/deploy/shark.service" > /etc/systemd/system/shark.service
systemctl daemon-reload
systemctl enable shark >/dev/null 2>&1
systemctl restart shark
sleep 2
systemctl is-active --quiet shark && ok "Serviço shark ativo" || { erro "O serviço não subiu: journalctl -u shark -n 50"; journalctl -u shark -n 30 --no-pager || true; exit 1; }

# ---------- 4) proxy reverso + HTTPS ----------
titulo "Proxy reverso $DOMINIO -> 127.0.0.1:$PORTA"
ativo(){ systemctl is-active --quiet "$1" 2>/dev/null; }
dono_porta(){ ss -ltnpH "( sport = :$1 )" 2>/dev/null | grep -o 'users:(("[^"]*' | head -1 | cut -d'"' -f2; }
MODO=""
if ativo nginx; then MODO=nginx
elif ativo caddy; then MODO=caddy
else
  D80="$(dono_porta 80)"; D443="$(dono_porta 443)"
  if [ -n "$D80$D443" ]; then
    erro "As portas 80/443 estão com outro programa (${D80:-?}/${D443:-?}), que não é nginx nem Caddy."
    echo "   Configure nele: $DOMINIO -> http://127.0.0.1:$PORTA"; exit 1
  fi
  av "Nenhum proxy encontrado: instalando o nginx…"; apt_instalar nginx; systemctl enable --now nginx >/dev/null 2>&1; MODO=nginx
fi
if [ "$MODO" = nginx ]; then
  if [ -d /etc/nginx/sites-available ]; then CONF="/etc/nginx/sites-available/$DOMINIO.conf"; LINK="/etc/nginx/sites-enabled/$DOMINIO.conf"
  else CONF="/etc/nginx/conf.d/$DOMINIO.conf"; LINK=""; fi
  CERT="/etc/letsencrypt/live/$DOMINIO"
  bloco_proxy="    client_max_body_size 8m;
    location / {
        proxy_pass http://127.0.0.1:$PORTA;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$shark_conexao;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Authorization \$http_authorization;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 330s;
        proxy_send_timeout 330s;
    }"
  escrever_conf(){
    {
      echo "# SHARK — gerado por deploy/vps-preparar.sh (é regravado a cada atualização)"
      echo "map \$http_upgrade \$shark_conexao { default upgrade; '' close; }"
      if [ -f "$CERT/fullchain.pem" ]; then
        echo "server { listen 80; listen [::]:80; server_name $DOMINIO;"
        echo "    location /.well-known/acme-challenge/ { root /var/www/html; }"
        echo "    location / { return 301 https://\$host\$request_uri; } }"
        echo "server { listen 443 ssl; listen [::]:443 ssl; http2 on; server_name $DOMINIO;"
        echo "    ssl_certificate $CERT/fullchain.pem; ssl_certificate_key $CERT/privkey.pem;"
        echo "    access_log /var/log/nginx/shark.access.log;"
        [ -f /etc/letsencrypt/options-ssl-nginx.conf ] && echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"
        echo "$bloco_proxy"; echo "}"
      else
        echo "server { listen 80; listen [::]:80; server_name $DOMINIO;"
        echo "    location /.well-known/acme-challenge/ { root /var/www/html; }"
        echo "$bloco_proxy"; echo "}"
      fi
    } > "$CONF"
    [ -n "$LINK" ] && ln -sf "$CONF" "$LINK"
    if ! nginx -t >/dev/null 2>&1; then
      sed -i 's/listen 443 ssl; listen \[::\]:443 ssl; http2 on;/listen 443 ssl http2; listen [::]:443 ssl http2;/' "$CONF"
    fi
    if ! nginx -t >/dev/null 2>&1; then erro "Configuração do nginx inválida:"; nginx -t || true; rm -f "$LINK"; exit 1; fi
    systemctl reload nginx
  }
  mkdir -p /var/www/html
  escrever_conf
  ok "nginx: $CONF"
  if [ ! -f "$CERT/fullchain.pem" ]; then
    if [ "$DNS_OK" -eq 1 ]; then
      command -v certbot >/dev/null 2>&1 || apt_instalar certbot
      if [ -n "$EMAIL" ]; then CB_MAIL=(-m "$EMAIL"); else CB_MAIL=(--register-unsafely-without-email); fi
      if certbot certonly --webroot -w /var/www/html -d "$DOMINIO" --non-interactive --agree-tos "${CB_MAIL[@]}" >/dev/null 2>&1; then
        escrever_conf; ok "HTTPS ativo (Let's Encrypt; renovação automática pelo certbot)"
      else av "Não consegui o certificado agora (o DNS propagou? a porta 80 está aberta?). Roda de novo no próximo push."; fi
    else av "Sem HTTPS por enquanto: o DNS de $DOMINIO ainda não aponta para esta VPS."; fi
  else ok "Certificado HTTPS já existente"; fi
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy 2>/dev/null && printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/recarregar-nginx.sh && chmod +x /etc/letsencrypt/renewal-hooks/deploy/recarregar-nginx.sh || true
else
  CF=/etc/caddy/Caddyfile; touch "$CF"
  sed -i '/# shark-inicio/,/# shark-fim/d' "$CF"
  printf '# shark-inicio (gerado por deploy/vps-preparar.sh)\n%s {\n    reverse_proxy 127.0.0.1:%s {\n        flush_interval -1\n    }\n}\n# shark-fim\n' "$DOMINIO" "$PORTA" >> "$CF"
  caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1 && systemctl reload caddy
  ok "Caddy: $DOMINIO -> 127.0.0.1:$PORTA (o Caddy cuida do HTTPS sozinho)"
fi
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ok "Firewall (ufw): 80 e 443 liberadas"; fi

# ---------- 5) backup e conferência ----------
titulo "Backup diário dos projetos"
cat > /usr/local/bin/shark-backup <<BK
#!/bin/bash
# Backup do SHARK: projetos e configuração. Guarda 14 cópias em $APP_DIR/backups (só root).
set -e
DST=$APP_DIR/backups; mkdir -p "\$DST"; chmod 700 "\$DST"
cd $APP_DIR/server && tar -czf "\$DST/shark-\$(date +%Y%m%d-%H%M).tar.gz" data .env 2>/dev/null
chmod 600 "\$DST"/*.tar.gz; ls -1t "\$DST"/shark-*.tar.gz | tail -n +15 | xargs -r rm -f
BK
chmod 755 /usr/local/bin/shark-backup
echo "45 3 * * * root /usr/local/bin/shark-backup >> /var/log/shark-backup.log 2>&1" > /etc/cron.d/shark-backup; chmod 644 /etc/cron.d/shark-backup
ok "Backup agendado para todo dia às 03:45 em $APP_DIR/backups"

titulo "Atualização automática"
cat > /usr/local/bin/shark-atualizar <<UP
#!/bin/bash
# Busca a versão nova no GitHub a cada 5 minutos e reinicia o SHARK só quando houver mudança.
cd $APP_DIR || exit 1
git fetch -q origin main || exit 0
[ "\$(git rev-parse HEAD)" = "\$(git rev-parse origin/main)" ] && exit 0
echo "\$(date '+%F %T') atualizando \$(git rev-parse --short HEAD) -> \$(git rev-parse --short origin/main)"
git reset -q --hard origin/main
chown -R $APP_USER:$APP_USER $APP_DIR/server
systemctl restart shark && echo "\$(date '+%F %T') ok"
UP
chmod 755 /usr/local/bin/shark-atualizar
echo "*/5 * * * * root /usr/local/bin/shark-atualizar >> /var/log/shark-atualizar.log 2>&1" > /etc/cron.d/shark-atualizar; chmod 644 /etc/cron.d/shark-atualizar
ok "Versões novas do GitHub entram sozinhas a cada 5 minutos (log: /var/log/shark-atualizar.log)"
ok "Versão instalada: $(git -C "$APP_DIR" log -1 --format='%h %s' 2>/dev/null)"

titulo "Conferência"
falhou=0
for i in $(seq 1 20); do curl -fsS --max-time 3 "http://127.0.0.1:$PORTA/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS --max-time 10 "http://127.0.0.1:$PORTA/api/health" && echo || { erro "app não responde em 127.0.0.1:$PORTA (journalctl -u shark)"; falhou=1; }
if curl -fsS --max-time 15 "$URL/api/health" >/dev/null 2>&1; then ok "$URL no ar"
elif curl -fsS --max-time 15 -H "Host: $DOMINIO" "http://127.0.0.1/api/health" >/dev/null 2>&1; then av "O proxy funciona, mas $URL ainda não abre de fora (DNS/HTTPS)."
else av "$URL ainda não responde."; fi
[ "$falhou" -eq 0 ] || exit 1
echo
ok "Pronto: $URL  (porta interna $PORTA)"
if [ -n "$SENHA_NOVA" ]; then
  echo "   Acesso — usuário: $(lerenv SHARK_USER "$ENVC")   senha: $SENHA_NOVA"
  echo "   (guarde; também fica em $ENVC como SHARK_PASSWORD)"
else
  echo "   Acesso — usuário: $(lerenv SHARK_USER "$ENVC")   senha: em $ENVC (SHARK_PASSWORD)"
fi
