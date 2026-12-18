# Changelog

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), e as versões seguem o [SemVer](https://semver.org/lang/pt-BR/).

## AURA BOARD

### [0.1.0-alpha] — 2026-12-18
#### Adicionado
- **Portfólio zerado por padrão:** o board começa vazio, com três opções: cadastrar um projeto, importar do SHARK ou carregar o exemplo (dados fictícios).
- **Cadastro e edição de projetos** no painel lateral:
  - dados financeiros e de risco;
  - datas de início e término;
  - marcos (`AAAA-MM texto`) e riscos (`!` no começo da linha marca um risco como crítico);
  - avatar com cor e formato escolhidos.
- **Minicards com avatar 3D por projeto.** O avatar é um SVG com volume e animações discretas (respira, pisca, pula ao passar o mouse). A expressão segue a saúde do projeto: saudável, atenção, crítico, ainda não iniciado ou concluído.
- **Linha do tempo do portfólio:**
  - uma faixa por projeto, com progresso, marcos e a marca de hoje;
  - ao passar o mouse, um cursor mostra o estado de cada projeto naquele mês, ilustrado pelo mini avatar: fase, % concluído, gasto estimado, marco próximo e uma fala do avatar;
  - clicar numa faixa abre o detalhe do projeto.
- **Importação do SHARK:** os projetos analisados viram projetos do board. O risco sai das notas dos critérios, a prontidão para IPO da pontuação de prontidão, e os marcos do roadmap.
- **Seis idiomas:** português, inglês (bandeira do Reino Unido), espanhol, chinês, hindi e italiano.
- **Tradução por IA do conteúdo cadastrado:** nomes, resumos, teses, riscos e marcos são traduzidos em lote. As traduções ficam guardadas e são refeitas quando o texto muda. A IA usada é a do SHARK (`.env`) ou, dentro do Claude, o próprio Claude.
- **Gravação do portfólio:** no servidor do SHARK (`/api/board`, em `server/data/board.json`), na conta Claude, quando aberto lá, ou no navegador, como reserva.
- **Configuração da empresa** (caixa e queima mensal, usados no runway) e um botão para zerar o portfólio, com confirmação.
- **Fechar o painel lateral com clique duplo fora dele.**
- **Número da versão no cabeçalho.**

#### Alterado
- Os cards grandes deram lugar a minicards compactos, que se ajustam à largura disponível.
- As visões de prontidão IPO e matriz de risco agora mostram os avatares.

### Base (antes do versionamento)
- Tela única com KPIs e mini gráficos, gráfico de bolhas risco × retorno, prontidão IPO, matriz de risco, simulador de cenários, painel lateral, modo apresentação e modo calmo.

## SHARK (estúdio de mercado)

### Base (antes do versionamento)
- Estudo de mercado por link ou descrição, com dossiê, oito módulos, PDF, failsafe de IA (Gemini → Pollinations → Claude → OpenAI), chaves reserva do Gemini, implantação na VPS com proxy reverso e HTTPS.
