# SHARK — Estúdio de mercado

**https://shark.m3d.pro**

Você cola o link do projeto (site, landing page, Google Docs público) e/ou descreve o projeto num texto. O SHARK:

1. **lê o link**, inclusive as páginas internas importantes (Sobre, Produtos, Preços, Equipe), monta um **dossiê** com os fatos e cálculos encontrados e extrai o perfil (setor, estágio, público, mercado alvo, modelo, números). Com a opção marcada, **gera todas as análises sozinho** em seguida;
2. **mostra o que falta**, com o motivo, como conseguir e as fontes, e usa uma estimativa provisória para não travar;
3. **gera 8 módulos** para o mercado alvo:
   - visão geral (prontidão, critérios, próximos passos e roadmap);
   - estudo de mercado e estratégias;
   - canais de engajamento e plano de ação;
   - perguntas base, preparação para o Shark Tank e pitch;
4. **salva cada projeto** e **exporta um PDF** com as seções escolhidas.

```
shark/
├─ server/
│  ├─ public/index.html   ← a interface inteira
│  ├─ server.js           ← API: IA (failsafe), projetos, senha de acesso — sem dependências npm
│  ├─ .env.example        ← modelo de configuração
│  └─ package.json
├─ deploy/
│  ├─ vps-preparar.sh     ← instala/atualiza na VPS: porta livre > 1000, proxy reverso, HTTPS, backup
│  └─ shark.service       ← serviço systemd
└─ .github/workflows/deploy.yml   ← publica na VPS a cada push na main
```

## AURA BOARD (v0.1.0-alpha)

**https://shark.m3d.pro/board.html** (mesma senha do SHARK)

Torre de controle de portfólio do ecossistema m3d.pro. O board começa **vazio**: você cadastra os projetos, importa os que já foram analisados no SHARK ou carrega o exemplo.

- **Minicards:** cada projeto tem um avatar 3D animado, cuja expressão acompanha a saúde do projeto.
- **Linha do tempo:** ao passar o mouse, mostra o estado de cada projeto naquele mês, ilustrado pelo avatar.
- **Indicadores e simulador:** KPIs com mini gráficos, bolhas risco × retorno, prontidão IPO, matriz de risco e simulador de cenário.
- **Idiomas:** português, inglês, espanhol, chinês, hindi e italiano. O conteúdo que você cadastra é traduzido pela IA configurada no `.env`.
- **Gravação:** o portfólio fica em `server/data/board.json` e entra no backup diário.

Um arquivo só: `server/public/board.html`. O histórico de mudanças está no `CHANGELOG.md`.

## Produção (VPS 159.223.22.82)

O deploy segue o mesmo modelo do APPET:

- **Porta:** escolhida sozinha na primeira instalação: a primeira livre a partir de 3200. Fica gravada em `/opt/shark/server/.env`, e o app escuta só em `127.0.0.1`.
- **Proxy reverso:** nginx (ou Caddy, se for o que já roda na VPS) leva `shark.m3d.pro` para essa porta, com HTTPS do Let's Encrypt e streaming liberado.
- **IA:** as credenciais são copiadas de `/opt/appet/server/.env` a cada deploy: `GEMINI_API_KEY`, `GEMINI_FALLBACK_MODELS`, `POLLINATIONS_*`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` e os modelos. A ordem do SHARK fica em `SHARK_AI_ORDER` (padrão: Gemini → Pollinations → Claude → OpenAI → Pollinations sem chave). Ao trocar uma chave no APPET, o próximo deploy do SHARK já usa a nova.
- **Acesso:** protegido por usuário e senha (`SHARK_USER`/`SHARK_PASSWORD`). A senha é gerada na primeira instalação.
- **Backup:** diário dos projetos, às 03:45, em `/opt/shark/backups` (14 cópias).

### Publicar

**Opção A — automático pelo GitHub:**

1. Em **Settings > Secrets and variables > Actions > New repository secret**, crie `VPS_SSH_KEY` com a mesma chave SSH do APPET.
2. Rode **Actions > Publicar na VPS > Run workflow**. Depois disso, cada push na `main` publica sozinho.

**Opção B — direto na VPS, como root:**

```bash
git clone https://github.com/LACibermedicina/shark /opt/shark
bash /opt/shark/deploy/vps-preparar.sh --dominio shark.m3d.pro
```

Atualizar depois: `cd /opt/shark && git pull && bash deploy/vps-preparar.sh`.

No final, o script mostra a porta escolhida e a senha de acesso. Para rever a senha:

```bash
grep SHARK_PASSWORD /opt/shark/server/.env
```

### Comandos úteis na VPS

```bash
systemctl status shark            # estado do serviço
journalctl -u shark -n 50         # registros (mostra qual IA está ativa e falhas)
grep ^PORT /opt/shark/server/.env # porta interna
shark-backup                      # backup na hora
bash /opt/shark/deploy/configurar-ia.sh   # cadastrar chaves reserva do Gemini
```

## Rodar no seu computador

```bash
cd server
cp .env.example .env    # preencha uma chave de IA e, se quiser, SHARK_PASSWORD
node server.js          # http://localhost:3000
```

## Leitura de links

- Lê páginas HTML e texto, Google Docs, Slides e Sheets públicos, convertidos para texto. PDF ainda não é lido: cole o texto do PDF na descrição.
- Lê até 5 links e, a partir do primeiro, até 4 páginas internas relevantes, sempre dentro do mesmo site e do mesmo caminho.
- Sites montados só por JavaScript trazem pouco texto. O app avisa quando isso acontece; nesse caso, complete com a descrição.
- Segurança: só endereços públicos via http/https. Rede interna, localhost e endereços de metadados de nuvem são bloqueados, e cada redirecionamento é conferido. Há limite de 3 MB e de 15 s por página.

## Configuração de IA

| Modo | Variáveis |
|---|---|
| Failsafe (padrão) | `SHARK_AI_ORDER=gemini,pollinations,claude,openai,pollinations_free`, com as chaves copiadas do APPET: `GEMINI_API_KEY`, `POLLINATIONS_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` |
| Chaves reserva do Gemini | `SHARK_GEMINI_API_KEYS` (só do SHARK; cadastre com `bash /opt/shark/deploy/configurar-ia.sh`), além de `GEMINI_API_KEY_2`, `_3`… e `GEMINI_FALLBACK_API_KEYS` vindas do APPET |
| Gemini com problema | cota esgotada, chave recusada ou sobrecarga: tenta a próxima chave, depois os modelos de `GEMINI_FALLBACK_MODELS`; se tudo der 429/503, espera 2,5 s e repete uma vez antes de ir para o Pollinations |
| Modelos do Claude | `CLAUDE_MODEL` (rápido) e `CLAUDE_MODEL_MAIN` (principal; padrão `claude-sonnet-5-5`) |
| Modelos do Gemini e da OpenAI | `GEMINI_MODEL` / `GEMINI_MODEL_MAIN` e `OPENAI_MODEL` / `OPENAI_MODEL_MAIN` |
| Um só provedor | `AI_PROVIDER` (`anthropic`, `openai`, `google`, `ollama`, `openai-compatible`), `AI_API_KEY`, `AI_MODEL`, `AI_MODEL_FAST`, `AI_BASE_URL` |

Se um provedor falhar antes de começar a responder (chave inválida, cota, fora do ar), o próximo da lista assume.

O selo **IA**, no topo da tela, mostra a cadeia de provedores e o modelo em uso.

As chaves ficam só no servidor. Nunca faça commit do `.env`.
