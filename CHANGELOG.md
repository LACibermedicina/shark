# Changelog

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), e as versões seguem o [SemVer](https://semver.org/lang/pt-BR/).

## AURA HUB (antes AURA BOARD)

### [0.2.0-alpha] — 2026-12-18
#### Adicionado
- **Hub do grupo:** o app virou um ecossistema de gestão de **empresas** e dos **projetos dentro de cada empresa**. A tela inicial é compacta, cabe numa tela só e reúne:
  - indicadores do grupo: empresas, projetos, capex, ROI médio, prontidão IPO, runway consolidado e alertas críticos;
  - um card por empresa, com ícone facetado, prontidão, projetos, capex, ROI, barra de saúde e os avatares dos projetos;
  - os aplicativos do ecossistema: estudo de mercado (SHARK), portfólio do grupo, prontidão IPO, matriz de risco, importar do SHARK, nova empresa, novo projeto e configurações;
  - a lista de atenção do Conselho e os próximos marcos (6 meses);
  - a linha do tempo do grupo, com uma faixa por empresa; ao passar o mouse, mostra os projetos da empresa naquele mês.
- **Cadastro de empresas:** nome, setor, país ou região, descrição, caixa e queima mensal (usados no runway), ícone (10 opções) e cor. Excluir uma empresa pede confirmação e remove os projetos dela.
- **Board por empresa:** a trilha "Hub › empresa" e um seletor de empresa (ou "Todas as empresas") filtram o board. Na visão consolidada, os projetos mostram o selo da empresa.
- **Projetos ligados a uma empresa:** o formulário pede a empresa, e a importação do SHARK pergunta para qual empresa os projetos vão.
- **Identidade visual da logo do Grupo M3D:** a logo aparece no cabeçalho, os verdes da logo viraram a paleta (`#78c0a8` → `#0c6c66`), e os ícones facetados de empresa e de aplicativo seguem o estilo origami da marca.
- **Nome do grupo** editável nas configurações.

#### Alterado
- O modelo de dados passou para a versão 2: os projetos antigos sem empresa vão automaticamente para uma "Empresa principal".
- O runway passou a ser calculado com o caixa e a queima de cada empresa, ou com a soma delas na visão do grupo.
- A tecla Esc no board volta ao hub.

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

### [0.11.0-alpha] — 2027-01-01
#### Adicionado
- **Senha provisória com troca obrigatória:** quem entra com uma senha provisória vai para a página "Defina sua senha" e só acessa o hub depois de escolher uma senha nova (mínimo de 8 caracteres, diferente da atual, sem senhas óbvias).
- Link **Senha** no cabeçalho do hub para trocar a própria senha quando quiser (página `/trocar-senha.html`; rota `POST /api/me/senha`).
- Linha de comando: `criar` aceita o e-mail no lugar do usuário e a opção `--trocar`; novo comando `exigir <usuario>`.
- Usuários criados pelo hub, ou com senha redefinida por um administrador, recebem uma senha provisória.

#### Corrigido
- Mudanças feitas pela linha de comando passam a valer no serviço em execução sem reiniciar.

### [0.10.2-alpha] — 2026-12-28
#### Alterado
- A página de entrada mostra sempre os botões com os ícones do Google, da Microsoft e da Apple. Enquanto um deles não estiver configurado, o botão fica mais claro e avisa que ainda não foi ativado.

### [0.10.1-alpha] — 2026-12-25
#### Adicionado
- Nova página de entrada: "Continuar com Google", "Continuar com Microsoft", "Continuar com Apple", divisória "OU" e "Continuar com e-mail".
- Login com **Microsoft** (contas pessoais e corporativas, Entra ID).
- **Código de acesso por e-mail** (6 dígitos, vale 10 minutos, até 5 tentativas, 1 envio por minuto), enviado por SMTP sem dependências; só chega a quem tem acesso.
- O e-mail cadastrado também funciona no lugar do nome de usuário com senha.

### Base (antes do versionamento)
- Estudo de mercado por link ou descrição, com dossiê, oito módulos, PDF, failsafe de IA (Gemini → Pollinations → Claude → OpenAI), chaves reserva do Gemini, implantação na VPS com proxy reverso e HTTPS.
