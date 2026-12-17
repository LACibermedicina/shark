#!/usr/bin/env bash
# Cadastra chaves reserva (failsafe) do Gemini só para o SHARK — rodar NA VPS, como root:
#   bash /opt/shark/deploy/configurar-ia.sh
# A chave é digitada sem aparecer na tela, testada no Google antes de ser gravada em SHARK_GEMINI_API_KEYS
# (o deploy nunca sobrescreve essa variável) e o serviço é reiniciado. Enter sem digitar nada encerra.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then exec sudo bash "$0" "$@"; fi
ENVF="$(cd "$(dirname "$0")/.." && pwd)/server/.env"
[ -f "$ENVF" ] || { echo "❌ Não achei $ENVF. Rode antes: bash deploy/vps-preparar.sh"; exit 1; }
cp "$ENVF" "$ENVF.bak.$(date +%s)"
lerenv(){ { grep -E "^$1=" "$ENVF" || true; } | tail -1 | cut -d= -f2-; }
gravar(){ local tmp; tmp="$(mktemp)"; { grep -vE "^$1=" "$ENVF" || true; printf '%s=%s\n' "$1" "$2"; } > "$tmp"; cat "$tmp" > "$ENVF"; rm -f "$tmp"; }
RESP="$(mktemp)"; trap 'rm -f "$RESP"; printf "\033[?2004h"' EXIT
testar(){ # devolve o código HTTP de uma chamada mínima ao Gemini; a resposta fica em $RESP
  local modelo; modelo="$(lerenv GEMINI_MODEL)"; modelo="${modelo:-gemini-flash-latest}"
  curl -s -o "$RESP" -w '%{http_code}' --max-time 30 -H "x-goog-api-key: $1" -H 'content-type: application/json' \
    -d '{"contents":[{"parts":[{"text":"Responda so: ok"}]}],"generationConfig":{"maxOutputTokens":5}}' \
    "https://generativelanguage.googleapis.com/v1beta/models/$modelo:generateContent" || echo 000
}
motivo(){ # motivo do Google, sem a chave
  local m r; m="$(grep -o '"message": *"[^"]*"' "$RESP" | head -1 | cut -d'"' -f4)"; r="$(grep -o '"reason": *"[^"]*"' "$RESP" | head -1 | cut -d'"' -f4)"
  echo "      Google: ${r:+$r — }${m:-sem detalhes}"
  case "$r$m" in
    *SERVICE_DISABLED*|*has\ not\ been\ used*|*is\ disabled*) echo "      → Ative a \"Generative Language API\" no projeto desta chave (console.cloud.google.com > APIs e serviços) ou crie a chave pelo aistudio.google.com/apikey";;
    *API_KEY_SERVICE_BLOCKED*|*blocked*) echo "      → A chave tem restrição de API: em Credenciais, libere \"Generative Language API\" para ela";;
    *IP_ADDRESS_BLOCKED*|*REFERRER*|*referer*|*IP\ address*) echo "      → A chave tem restrição de IP/site: libere o IP da VPS ($(curl -fsS4 --max-time 5 https://api.ipify.org 2>/dev/null || echo 159.223.22.82)) ou remova a restrição";;
    *ACCESS_TOKEN_TYPE_UNSUPPORTED*) echo "      → Chave AQ. recusada para o modelo $(lerenv GEMINI_MODEL): projetos novos podem não ter acesso a ele. Teste outro modelo em GEMINI_MODEL/GEMINI_FALLBACK_MODELS ou crie uma chave AIza no console.cloud.google.com (Credenciais)";;
    *API_KEY_INVALID*|*not\ valid*) echo "      → Chave inválida ou apagada: copie de novo em aistudio.google.com/apikey";;
    *location*|*region*|*FAILED_PRECONDITION*) echo "      → O plano gratuito não atende a região do servidor: ative o faturamento no projeto da chave";;
  esac
}
limpar(){ # tira marcadores de colagem do terminal, espaços, aspas e um eventual "NOME=" na frente
  printf '%s' "$1" | sed -e 's/\x1b\[20[01]~//g' -e 's/^.*=//' | tr -d '\r\n\t "'"'"'' | tr -cd '[:alnum:]._-'
}

ATUAIS="$(lerenv SHARK_GEMINI_API_KEYS)"
echo "── Gemini: chaves reserva do SHARK"
echo "   Principal (vem do APPET): $( [ -n "$(lerenv GEMINI_API_KEY)" ] && echo "configurada (…$(lerenv GEMINI_API_KEY | tail -c 5))" || echo "ausente")"
n=0; [ -n "$ATUAIS" ] && n=$(printf '%s' "$ATUAIS" | tr ',' '\n' | sed '/^$/d' | wc -l)
echo "   Reservas já cadastradas: $n"
if [ "$n" -gt 0 ]; then
  read -r -p "   Apagar as reservas atuais antes de adicionar? [s/N] " r < /dev/tty
  [[ "$r" =~ ^[sS] ]] && ATUAIS=""
fi
echo "   Aceita chaves AIza… e as novas AQ.… do AI Studio. Crie em https://aistudio.google.com/apikey — de preferência em outro projeto do Google Cloud,"
echo "   para que a cota de uma não seja a mesma da outra."
printf '\033[?2004l'   # desliga a "colagem com marcadores" do terminal enquanto lê as chaves
while true; do
  read -r -s -p "   Cole a chave reserva (Enter vazio termina): " bruto < /dev/tty; echo
  k="$(limpar "$bruto")"
  [ -z "$bruto" ] && break
  [ -z "$k" ] && { echo "    ⚠️  nada aproveitável no que foi colado"; continue; }
  echo "    recebido: ${k:0:4}…${k: -4} (${#k} caracteres)"
  # formatos do Google: AIza… (chave antiga, 39 caracteres) e AQ.… (chave de autenticação nova do AI Studio)
  if [[ "$k" == sk-* ]]; then echo "    ⚠️  parece uma chave da OpenAI/Claude, não do Google. Ignorada."; continue; fi
  [[ "$k" == AIza* || "$k" == AQ.* ]] || echo "    · formato não reconhecido (esperado AIza… ou AQ.…); testando assim mesmo"
  c="$(testar "$k")"
  case "$c" in
    200) echo "    ✓ chave válida e respondendo";;
    429) echo "    ✓ chave válida, mas sem cota agora (fica como reserva)";;
    503|500) echo "    ✓ chave aceita; o modelo está sobrecarregado agora";;
    404) echo "    ✓ chave aceita (o modelo $(lerenv GEMINI_MODEL) não existe para ela; os modelos reserva serão usados)";;
    400|401|403) echo "    ✗ recusada pelo Google (HTTP $c) — não gravada"; motivo; continue;;
    *) echo "    ? não consegui testar (HTTP $c) — gravando mesmo assim";;
  esac
  ATUAIS="${ATUAIS:+$ATUAIS,}$k"
done
ATUAIS="$(printf '%s' "$ATUAIS" | tr ',' '\n' | sed '/^$/d' | awk '!v[$0]++' | paste -sd, -)"
gravar SHARK_GEMINI_API_KEYS "$ATUAIS"
chmod 600 "$ENVF"; chown "$(stat -c %U "$(dirname "$ENVF")")" "$ENVF" 2>/dev/null || true
total=$(printf '%s' "$ATUAIS" | tr ',' '\n' | sed '/^$/d' | wc -l)
echo "── Reservas gravadas: $total. Reiniciando o SHARK…"
systemctl restart shark; sleep 2
PORTA="$(lerenv PORT)"
curl -fsS --max-time 10 "http://127.0.0.1:$PORTA/api/health" && echo
journalctl -u shark -n 5 --no-pager | grep -E "IA:" | tail -1 || true
echo "Pronto."
