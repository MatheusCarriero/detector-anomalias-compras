# Detector Inteligente de Anomalias em Compras — Procurement V2

Projeto acadêmico de Sistemas de Informação da PUC-Campinas. A **Procurement V2** é a versão definitiva: uma plataforma local para cadastrar operações sintéticas, consultar compras e priorizar revisão humana por meio de análise estatística não supervisionada.

Conclusão funcional: **02/12/2026**, [PR #20](https://github.com/MatheusCarriero/detector-anomalias-compras/pull/20), commit `68ebce18636a5be5796f782a9a1d0406f9d930b0`, integrado à `main`. Esta documentação descreve essa base; não autoriza novas execuções científicas.

## Problema e proposta

Grandes históricos de compras dificultam a revisão individual de preços, quantidades e padrões de recorrência. A plataforma organiza essas informações e aplica um Isolation Forest a cinco features temporais. O resultado orienta investigação humana: **não comprova fraude, irregularidade ou prejuízo financeiro**.

## Funcionalidades

| Área | Implementação definitiva |
|---|---|
| Visão geral | Contagens consultadas no PostgreSQL: compras importadas/cadastradas, análises salvas, operações distintas analisadas e disponibilidade |
| Nova compra | Cadastro dentro do catálogo e do período sintético autorizado, com validação monetária e idempotência |
| Histórico | Consulta unificada com origem, filtros no banco, pesquisa literal, cursor, detalhes e contagens reais |
| Análise | Execução explícita para compras cadastradas e linhas importadas elegíveis do primeiro semestre de 2026 |
| Resultados | Persistência de execuções e recuperação da última análise salva sem nova inferência |
| Demonstração | Sete casos autorizados da fonte, em fluxo independente das análises persistidas |

Rotas de navegação: `/#visao-geral`, `/demo/procurement-new`, `/#historico` e `/demo/procurement-v2`. As implementações anteriores não integram a navegação principal.

## Dados e método

A fonte `procurement-spend` contém **47.128 linhas sintéticas**, de 01/01/2023 a 30/06/2026. Sua unidade monetária não é identificada: os valores **não devem ser apresentados como BRL ou USD**. O catálogo possui 50 itens e 106 fornecedores, conforme a EDA preservada. A unidade de análise é a linha, não necessariamente um pedido único.

Novos cadastros são mantidos separadamente da população histórica congelada. Eles aparecem no histórico unificado, mas não passam a integrar as referências do modelo nem provocam retreinamento. O total de 47.133 observado em uma validação corresponde a cinco cadastros naquela execução; não é uma constante da plataforma.

As cinco entradas do modelo são razões de preço e quantidade em relação à mediana do material, IQR relativo do preço e contagens de linhas fornecedor–material e unidade de negócio. A janela é `[data − 90 dias, data)`, excluindo o mesmo dia e o futuro. Referências estatísticas exigem 20 observações; ausência de dados não é substituída por zero.

O modelo `procurement_v2_isolation_forest_p5_9_v1` foi ajustado a 23.671 linhas elegíveis de abril/2023 a dezembro/2024. Usa 200 árvores e seed 42. O score é `-score_samples`: valores maiores indicam maior atipicidade estatística. Não há limiar operacional de fraude.

O **indicador de risco estimado (0–100)** é o percentil empírico midrank desse score em uma referência congelada de **13.386 scores de 2025**. Não é probabilidade, certeza ou classificação supervisionada. Os períodos posteriores foram explorados na EDA; a avaliação de 2026 é retrospectiva, não cega.

- [Metodologia, features, resultados e limitações](docs/procurement-v2/methodology.md)
- [Indicador e integridade da calibração](docs/procurement-risk-indicator.md)

## Arquitetura

```mermaid
flowchart LR
  U[HTML CSS JavaScript no navegador] --> D[Demo NestJS local porta 3001]
  D -->|proxy HTTP restrito| A[API NestJS local porta 3002]
  A -->|Prisma e consultas parametrizadas| DB[(PostgreSQL 18)]
  A -->|JSON stdin stdout| P[Subprocesso Python isolado]
  P --> M[Modelo e calibração confiáveis locais]
  DB -->|snapshot histórico| A
```

São dois processos locais da aplicação NestJS, mais subprocessos Python sob demanda; não há implantação distribuída de microsserviços. A demonstração fixa também possui seu próprio runner Python no processo Demo. Treinamento e construção da calibração são experimentos offline, separados do atendimento HTTP.

| Tecnologia | Papel e versão de referência |
|---|---|
| Python | Preparação e inferência; 3.14.3 |
| pandas / NumPy | Matrizes experimentais / estatísticas; 2.3.3 / 2.5.2 |
| scikit-learn | Isolation Forest; 1.9.0 |
| NestJS / TypeScript | API, validação e subprocessos; lockfile 12.2.0 / 6.0.3 |
| Node / npm | Execução e dependências; CI 24.20.0 / 11.14.0 |
| PostgreSQL / Prisma | Persistência SQL e acesso transacional; PostgreSQL 18, Prisma 7.10.0 |
| HTML / CSS / JavaScript | Interface existente, sem React |
| Pytest / Vitest | Testes Python e backend; 9.1.1 / lockfile 4.1.12 |
| Ruff / Oxlint | Análise estática; 0.16.5 / lockfile 1.89.0 |
| Git / GitHub Actions | Versionamento e verificações automatizadas |

## Organização

- `backend/src/procurement/`: API integrada, repositório, contratos e executor Python.
- `backend/src/demo/`: páginas, proxy local e demonstração.
- `ml/procurement_v2/`: ciência de dados, runners e carregadores confiáveis.
- `prisma/migrations/`: oito migrations versionadas; autoridade das funções SQL Procurement.
- `tests/procurement_v2/` e `backend/test/`: verificações científicas e de integração de software.
- `docs/`: documentação atual e registros históricos identificados.

<a id="instalação"></a>

## Instalação, configuração e execução

O clone **não é autossuficiente**. CSV, modelo e calibração estão fora do versionamento e devem ser fornecidos pelo responsável, com os hashes aprovados. Não gere outro modelo ou outra calibração para contornar sua ausência.

Em Windows, com Python 3.14.3, Node 24 e npm 11 já instalados, na raiz:

```powershell
py -3.14 -I -m venv .venv-procurement
.\.venv-procurement\Scripts\python.exe -I -m pip --isolated install --only-binary=:all: -r requirements.txt
npm.cmd ci --ignore-scripts --no-fund --no-audit
npm.cmd --prefix backend ci --ignore-scripts --no-fund --no-audit
npm.cmd --prefix backend run build
```

`py -3.14` deve apontar exatamente para 3.14.3; o carregador recusa versões diferentes. Não recrie ambientes existentes sem planejamento. O build gera o Prisma Client, mas **não aplica migrations**.

A análise integrada usa `.venv-procurement`. A demonstração fixa dos sete casos usa outro caminho, `.venv`, definido em `procurement-demo.service.ts`. Para disponibilizar também essa demonstração, execute o bloco abaixo **somente se `.venv` ainda não existir**, com o mesmo Python 3.14.3:

```powershell
py -3.14 -I -m venv .venv
.\.venv\Scripts\python.exe -I -m pip --isolated install --only-binary=:all: -r requirements.txt
```

Se `.venv` já existir, confira seu isolamento e suas versões antes de utilizá-la; não a sobrescreva. Os dois ambientes são locais e não devem ser copiados entre computadores.

Antes de iniciar a aplicação, siga a [preparação autorizada do banco](prisma/README.md) e as [instruções de execução local](backend/README.md): banco/papéis, oito migrations, importação explícita e dois terminais separados. A aplicação não aplica schema nem importa dados ao iniciar.

## Qualidade

No commit de consolidação, os logs da CI registram 2.377 testes backend, 202 E2E, 22 Prisma, cinco contratos SQL e 1.549 testes Python aprovados. As suítes não devem ser somadas como casos necessariamente únicos. Há 14 avisos Oxlint e zero erros. Build, TypeScript e Ruff foram aprovados naquela execução.

Consulte [evidências, comandos offline e ressalvas](docs/procurement-v2/quality-assurance.md). Esses resultados não significam eficácia na detecção de fraude nem substituem validação conectada autorizada.

## Limitações e evolução histórica

A plataforma demonstra uma população sintética com moeda desconhecida e disponibilidade temporal assumida pela simulação. Não é um sistema de produção, autenticação humana ou autorização de despesas. O acesso é restrito a loopback. Não há aprendizado automático com novos cadastros, rótulos independentes de fraude ou faixas de risco validadas. A cobertura de Machinery é particularmente limitada.

Invoice V1, Supplier Risk, o antigo estudo Purchase Risk e o cadastro P4 de construção civil em BRL permanecem preservados no repositório. **Purchase Risk histórico não é Procurement V2.** Seus datasets, modelos, avaliações e protocolos não são resultados da plataforma definitiva. A reutilização de infraestrutura P4 não torna compras antigas em BRL compatíveis com este modelo.

[Backend e operação local](backend/README.md) · [Banco e permissões](prisma/README.md) · [Estado e histórico do projeto](docs/implementation_roadmap.md)

## Fontes e reconstrução

Para a versão definitiva, os arquivos externos e suas identidades estão na [metodologia V2](docs/procurement-v2/methodology.md#artefatos-e-rastreabilidade), e o procedimento de importação está no [guia PostgreSQL](prisma/README.md). Instalação não implica reconstrução de modelos, calibração ou avaliações.

O registro local `docs/data_strategy.md` preserva as fontes e decisões dos domínios anteriores, mas está ignorado pelo Git e não é garantido no clone; os protocolos [Invoice](docs/invoice_academic_evaluation_protocol.md), [Supplier](docs/supplier_risk_model.md) e [Purchase Risk histórico](docs/purchase_risk_model.md) continuam separados. Não reprocessar TEST ou regenerar evidências para executar a Procurement V2.
