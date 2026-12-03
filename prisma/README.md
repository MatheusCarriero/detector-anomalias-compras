# PostgreSQL da plataforma Procurement V2

Estado vigente: commit `68ebce18636a5be5796f782a9a1d0406f9d930b0`, conclusão funcional de 02/12/2026. O banco autorizado da aplicação local é **`synthetic_detector_anomalias_compras_test`**, em **`127.0.0.1:5432`**, PostgreSQL **18**. A versão 18.6 foi informada na validação local; esta revisão não abriu conexão para confirmá-la.

## Schemas e fonte de verdade

O schema `procurement` possui **quatro tabelas** da plataforma. O schema `app` preserva **13 tabelas de domínio** da infraestrutura anterior. A tabela técnica `app._prisma_migrations` não integra essas contagens. O [schema Prisma](schema.prisma) representa a infraestrutura `app`; as tabelas e funções Procurement são definidas nas [migrations SQL](migrations/) e acessadas por `Prisma.sql` parametrizado.

Não usar `db push` para reconstruir o banco: a representação Prisma não substitui funções, ACLs, triggers e invariantes SQL. Existência de oito arquivos versionados não prova aplicação em um servidor específico.

## Entidades Procurement

| Tabela | Chave e vínculos | Responsabilidade |
|---|---|---|
| `source_version` | PK `sha256` | Identidade da fonte sintética autorizada, população/período, unidade monetária, publicação e registro administrativo da importação. |
| `historical_line` | PK `(source_sha256,line_number)`; FK para fonte; UNIQUE `(source_sha256,po_id,order_date,occurrence)` | 47.128 linhas originais, atributos consultáveis e JSONB com 16 campos originais. |
| `operation` | PK UUID `id`; UNIQUE UUID `idempotency_key`; FK para fonte | Novas operações sintéticas, requisição original, valores exatos e instante de cadastro. |
| `analysis_result` | PK UUID `id`; FK para fonte e vínculo discriminado com operação ou linha histórica | Histórico imutável de respostas científicas, score, indicador, modelo e instante de persistência. |

```mermaid
erDiagram
    source_version ||--o{ historical_line : contem
    source_version ||--o{ operation : contextualiza
    source_version ||--o{ analysis_result : identifica_fonte
    historical_line o|--o{ analysis_result : referencia_importada
    operation o|--o{ analysis_result : referencia_cadastrada
    source_version {
        text sha256 PK
        integer row_count
        date start_date
        date end_date
        boolean published
    }
    historical_line {
        text source_sha256 PK,FK
        integer line_number PK
        integer occurrence
        text po_id
        date order_date
        jsonb original
    }
    operation {
        uuid id PK
        uuid idempotency_key UK
        text source_sha256 FK
        date order_date
        numeric unit_price
        jsonb original_request
        timestamptz recorded_at
    }
    analysis_result {
        uuid id PK
        text origin
        text operation_id
        text source_sha256 FK
        uuid registered_id FK
        integer line_number FK
        text status
        float8 score
        numeric indicator
        text model_sha256
        jsonb response
        timestamptz recorded_at
    }
```

O diagrama apresenta vínculos opcionais; um CHECK exige **exatamente um** destino conforme `origin`: `registered_id` para cadastradas ou `(source_sha256,line_number)` para importadas. `operation_id` mantém o UUID textual ou `<source_sha256>:<linha com cinco dígitos>`. Não é UUID fictício de importação.

Preço/total são `numeric`, com igualdade `line_total = unit_price × quantity`; JSON público preserva decimais como strings. Score é `double precision` finito, conforme o cálculo do modelo; indicador é `numeric` entre 0 e 100. A fonte usa `unspecified_source_unit`, nunca BRL.

A publicação exige população, datas e ocorrências consistentes. Depois de publicada, a fonte não aceita novas linhas. Triggers impedem alteração/exclusão de linhas e operações; análises também têm bloqueio de TRUNCATE. Runtime não tem acesso direto às tabelas. Essas proteções não impedem um administrador de alterar deliberadamente o schema.

## Interfaces autorizadas

No perfil final **`dashboard-v1`**, são **16 funções** no schema `procurement`: 11 interfaces executáveis por `detector_runtime` e cinco helpers privados.

| Assinatura | Uso |
|---|---|
| `procurement.v1_catalog()` | Catálogo extraído da fonte publicada. |
| `procurement.v1_get(uuid,boolean)` | Recibo por UUID ou chave. |
| `procurement.v1_create(jsonb)` | Cadastro transacional e idempotente. |
| `procurement.v1_snapshot(uuid)` | Operação cadastrada e referências originais anteriores. |
| `procurement.v1_list(integer,timestamptz,uuid)` | Histórico anterior de cadastradas. |
| `procurement.v1_unified_list(jsonb,integer,jsonb)` | UNION ALL das duas origens, filtros, contagens e cursor. |
| `procurement.v1_unified_get(text,text)` | Detalhes por origem e identidade. |
| `procurement.v1_imported_snapshot(text)` | Snapshot importado, restrito a operações de janeiro–junho/2026. |
| `procurement.v1_analysis_save(jsonb)` | Acrescenta uma resposta científica validada. |
| `procurement.v1_analysis_list(text,text,integer)` | Análises por operação, mais recentes primeiro. |
| `procurement.v1_dashboard()` | Contagens atuais de compras e resultados. |

Todas retornam JSONB. As públicas são `SECURITY DEFINER`, `search_path=pg_catalog`, com referências qualificadas. As leituras são `STABLE`; cadastro e salvamento são `VOLATILE`. O runtime não pode executar `immutable()`, `line_guard()`, `publish_guard()`, `require_source()` ou `receipt(procurement.operation)` diretamente.

O proprietário confiável é `detector_migrator`. `detector_runtime` recebe USAGE no schema e EXECUTE apenas nas assinaturas permitidas, sem SELECT, escrita direta, CREATE, ownership ou associação ao proprietário. A validação inclui privilégios efetivos, ACLs, grants por coluna, memberships, `prokind`, volatilidade e search_path: [procurement-permissions.ts](../backend/src/procurement/procurement-permissions.ts). Não usar `GRANT ... ON ALL FUNCTIONS` nem SELECT nas tabelas para resolver falhas.

### Histórico, snapshots e resultados

A listagem unificada aplica filtros antes da paginação, trata pesquisa como texto literal, usa limite padrão 20/máximo 100 e retorna contagens calculadas sobre toda a seleção. O cursor contém identidade, origem, data e filtros; não usa OFFSET. A ordenação decrescente e os desempates são definidos pela migration. Páginas de requisições independentes não são um snapshot congelado.

A unificação é apenas de consulta: `v1_snapshot` e `v1_imported_snapshot` usam **somente `historical_line`**, na janela `[t−90 dias,t)`. Cadastros não ampliam a população científica. O timestamp de snapshot é o instante da consulta, não prova de disponibilidade comercial histórica.

`v1_analysis_save` verifica fonte, identidade, vínculo, data permitida, status, score finito, indicador, campos nulos e consistência entre JSONB e colunas. Só persiste `available`/`unavailable`; falhas técnicas não são convertidas em resultados. Um score disponível pode coexistir com indicador indisponível se a calibração faltar. A validação científica mais ampla ocorre na aplicação; SQL **não repete o modelo nem autentica criptograficamente a origem de um score fornecido pelo runtime confiável**.

Cada salvamento produz UUID e data próprios, preservando execuções anteriores. `v1_analysis_list` ordena por `recorded_at DESC,id DESC`; a API usa limite 1 para recuperar a última análise, sem nova inferência. Não há idempotência por conteúdo da análise equivalente à chave de cadastro.

## Migrations versionadas

| Ordem | Diretório | Escopo |
|---:|---|---|
| 1 | `20261020000100_first_increment` | Infraestrutura anterior `app`, 11 tabelas. |
| 2 | `20261116000100_p4_read_interfaces` | Leituras restritas P4. |
| 3 | `20261119000100_p4_comparability` | Duas tabelas de comparabilidade P4; total `app` = 13. |
| 4 | `20261129000100_procurement_integrated` | Fonte, linhas históricas, operações e cinco interfaces iniciais. |
| 5 | `20261201000100_procurement_unified_history` | Listagem/detalhes unificados. |
| 6 | `20261201000200_procurement_imported_analysis` | Snapshot importado. |
| 7 | `20261201000300_procurement_analysis_results` | Quarta tabela e persistência/consulta de análises. |
| 8 | `20261202000100_procurement_dashboard` | Contagens do Dashboard. |

São três migrations de infraestrutura anterior e cinco Procurement. Hashes LF/CRLF autorizados estão em [purchase-provisioning.ts](../backend/src/purchases/purchase-provisioning.ts) e [procurement-migration.ts](../backend/src/procurement/procurement-migration.ts). Não editar SQL aplicado nem atualizar checksums no banco. Somente representações integralmente LF ou CRLF do conteúdo canônico são aceitas. Tentativas antigas corretamente revertidas podem permanecer em `_prisma_migrations`; falhas não resolvidas, nomes desconhecidos ou migrations incompletas são recusados.

Perfis anteriores continuam explícitos: `integrated-v1` (4 migrations totais), `unified-history-v1` (5), `imported-analysis-v1` (6), `analysis-results-v1` (7) e **`dashboard-v1` (8)**. Usar o perfil final na instalação consolidada; defaults antigos não significam detecção automática do estado atual.

## Preparação de uma instalação nova

**Procedimento para execução posterior e autorizada. Nenhum comando conectado foi executado na auditoria documental.** Não usar estas instruções para recriar um banco existente. Verificar previamente identidade, backups, papéis e ausência de conflitos. O banco `synthetic_p4_comparability_test` foi usado em etapas anteriores e não é o alvo autorizado da aplicação definitiva.

1. Instalar dependências e preparar Python/Prisma/build conforme [README](../README.md#instalação-configuração-e-execução).
2. Um administrador local deve criar o banco e papéis dedicados, sem reutilizar papéis privilegiados ou com memberships desconhecidas. Exemplo SQL **somente para nomes ainda inexistentes**, em sessão administrativa identificada:

```sql
CREATE ROLE detector_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE detector_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE synthetic_detector_anomalias_compras_test OWNER detector_migrator;
```

Definir senhas por prompt seguro do cliente administrativo, por exemplo `\password detector_migrator` e `\password detector_runtime` no psql; não inserir senhas em exemplos versionados. Papéis existentes exigem inspeção, não alteração automática. Configurar autenticação local e CONNECT de acordo com a instalação, mantendo a aplicação no runtime restrito.

3. No **novo banco**, conectado diretamente como `detector_migrator`, preparar o requisito de defaults privados antes do deploy:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE detector_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
```

Esse requisito é conferido pelas migrations P4: o default global desse proprietário, **nesse banco**, deve permitir EXECUTE somente ao proprietário, sem grants adicionais no schema `app`. Um REVOKE apenas `IN SCHEMA app` não remove o default global PUBLIC do PostgreSQL. Não aplicar essa mudança cegamente a um proprietário compartilhado em banco existente. O schema `app` pode ser criado pela primeira migration ou existir vazio/contendo apenas metadados Prisma, sempre sob o migrador. Não conceder CREATE em `app` a outros papéis.

4. Na raiz, em terminal de migração, fornecer `DATABASE_URL` localmente para `detector_migrator`, banco autorizado e **`?schema=app`**. A configuração Prisma não carrega `.env` automaticamente. Após conferir alvo e migrations pendentes:

```powershell
npm.cmd exec -- prisma migrate status
npm.cmd exec -- prisma migrate deploy
npm.cmd exec -- prisma migrate status
```

O deploy aplica todas as migrations pendentes versionadas, não importa dados. Não usar `migrate reset`, `db push` ou contornar uma falha de checksum. Em instalação existente, conferir exatamente quais migrations estão pendentes antes de autorizar escrita.

5. Conferir permissões após o deploy. As migrations Procurement concedem suas assinaturas explicitamente. A primeira migration legada não cria runtime nem concede suas oito interfaces; para uma instalação nova, o proprietário deve conceder apenas o conjunto que já integra o contrato preservado:

```sql
GRANT USAGE ON SCHEMA app TO detector_runtime;
GRANT EXECUTE ON FUNCTION
  app.write_supplier(uuid,uuid,jsonb,uuid,uuid,text,text),
  app.write_department(uuid,uuid,jsonb,uuid,uuid,text,text),
  app.write_purchase_order_line(uuid,uuid,jsonb,uuid,uuid,uuid,uuid,uuid,text,text),
  app.register_source_identity(text,text,text,uuid),
  app.resolve_source_identity(uuid,uuid,uuid,uuid,uuid),
  app.observe_source(text,text,uuid,uuid,text,text,text,text,jsonb,text),
  app.capture_line(uuid,uuid),
  app.seal_snapshot(uuid,uuid)
TO detector_runtime;
```

As quatro leituras P4 e as duas funções públicas de comparabilidade são concedidas pelas migrations complementares: total 14 interfaces em `app`. O perfil final de `procurement` acrescenta suas 11 interfaces, sem SELECT direto. Conferir ACLs e herança, não apenas executar GRANT. Grants adicionais preexistentes não são corrigidos automaticamente por estes comandos.

6. Distribuir o CSV e bundle científico confiáveis nos [caminhos fixos](../backend/README.md#instalação-e-arquivos-externos). Em outro terminal exclusivo, sem DATABASE_URL, PG*, DB_TEST_* ou P4_*, fornecer `PROC_IMPORT_URL` localmente para `detector_migrator`, mesmo alvo e **sem query string**. Após autorização de importação:

```powershell
$env:PROC_IMPORT_PROFILE = 'dashboard-v1'
$env:PROC_IMPORT_CONFIRM = 'procurement-spend/1.0:47128:synthetic-only:dashboard-v1'
$env:PROC_IMPORT_TLS = 'local-plaintext'
node backend/dist/procurement/procurement-import-cli.js --import-synthetic-procurement
```

O [importador](../backend/src/procurement/procurement-import-cli.ts) verifica artefatos locais antes da conexão; valida alvo, oito migrations e permissões; importa/publica a fonte em transação com trava. Reexecução idêntica retorna `reused` após comparar as linhas; conteúdo incompatível é rejeitado, não sobrescrito. Não executa treinamento. Não aplica migrations. Falhas `COMMIT_UNKNOWN`, `ROLLBACK_UNKNOWN` ou de desconexão exigem inspeção do resultado antes de qualquer repetição.

O catálogo Procurement vem das linhas publicadas. O provisionador de BRL/fornecedores/departamentos P4 **não é um seed do catálogo Procurement**. Ele permanece disponível somente para reprodução dos fluxos legados, com autorização própria e perfil `p4-api-procurement-dashboard-v1`, confirmação `synthetic-p4-api-procurement-dashboard-catalog/1.0`, `P4_PROVISION_TLS=local-plaintext` e `P4_PROVISION_URL` do migrador sem query string:

```powershell
node backend/dist/purchases/purchase-provision-cli.js --execute-synthetic-p4
```

Esses registros antigos em BRL não alimentam a análise V2. O provisionador não cria tabelas nem aplica migrations.

7. Iniciar separadamente API 3002 e Dashboard 3001 conforme [backend](../backend/README.md#inicialização-local), usando **`detector_runtime`** na aplicação e nunca o migrador. A inicialização não altera schema nem importa a fonte automaticamente.

## Validação posterior e limites

A inspeção de implantação deve confirmar migrations concluídas com checksums aprovados, ownership, 13 tabelas `app`, quatro `procurement`, 16 funções Procurement/11 interfaces runtime, cinco helpers privados, ausência de privilégios diretos por tabela/coluna, fonte publicada e 47.128 linhas originais.

Há roteiros somente leitura para [histórico unificado](../backend/test/connected/procurement-unified/read-only.sql) e [snapshot importado](../backend/test/connected/procurement-imported-analysis/read-only.sql). Os cenários de fonte indisponível ficam em arquivos separados e não devem despublicar uma fonte existente. Testes conectados e escritas de cadastro/análise requerem autorização específica; CI offline não os substitui.

A análise integrada persiste respostas, portanto um POST de análise não é consulta somente leitura. A recuperação da última análise e os indicadores são leituras. O total de cinco cadastros relatado no fechamento não é invariante SQL nem contagem permanente.

## Arquivo histórico do banco P4

A seção recolhida abaixo preserva decisões e contratos anteriores. Seus estados de execução, três migrations e tabelas `app` descrevem o P4 histórico. Não são o inventário completo nem o procedimento vigente da Procurement V2; usar as instruções acima para a plataforma consolidada.

<details>
<summary>Documentação histórica P4 preservada</summary>

# Banco operacional P4

PostgreSQL 18, Prisma ORM 7.10.0, schema `app`. O P4 atual possui três migrations,
cadastro e histórico via API local e metadados de comparabilidade versionados.
Não há importador, seed automático, autenticação humana ou scoring ML das compras.
O banco não é um pipeline Purchase nem acessa datasets acadêmicos.

## Estado da entrega

- Schema Prisma e migration foram preparados offline.
- A migration foi aplicada e validada no banco sintético identificado para esta entrega.
  Nesse ambiente foram criados os papéis `detector_migrator` e `detector_runtime`.
- `prisma validate`/`generate` validam a representação Prisma, não as invariantes SQL.
- Os testes de integração exigem PostgreSQL 18 e dois papéis identificados.
  A execução no ambiente sintético validou concorrência, SQL customizado e permissões.
- O incremento foi validado no banco sintético; isso não constitui implantação em produção.

O estado das verificações desta entrega consta do relatório da tarefa. Não
reutilizar uma contagem antiga de testes como comprovação de uma nova execução.

## Escopo físico

| Grupo lógico | Tabelas no schema `app` |
|---|---|
| Core | `currencies`, `departments`, `users`, `suppliers` |
| Procurement | `purchase_order_lines` |
| Audit | `source_identities`, `source_references`, `record_versions`, `decision_snapshots`, `snapshot_members`, `audit_events` |
| Comparabilidade P4 | `p4_comparability_definitions`, `p4_comparability_revisions` |

São 13 tabelas de domínio na estrutura atual: 11 do primeiro incremento e duas
da migration `20261119000100_p4_comparability`. Quando Prisma Migrate for usado com uma URL que
seleciona `schema=app`, sua tabela técnica `_prisma_migrations` deverá ficar nesse
schema e ser conferida separadamente. Ela não é uma tabela de domínio.

O bootstrap da migration aceita `app` ausente, vazio ou contendo somente a
tabela técnica do Prisma e seus objetos associados, sob o mesmo proprietário
da migração. Objetos de domínio preexistentes ou outro proprietário causam erro;
não são reaproveitados silenciosamente. O DDL fixa `search_path=app,pg_catalog`
na transação. Essa compatibilidade com o bootstrap ainda precisa ser exercitada
com `migrate deploy` no banco sintético identificado.

Não existem cabeçalhos de pedido, contratos, aprovações, catálogo de itens,
entregas, faturas, pagamentos ou tabelas ML. Uma linha pode existir sem fornecedor
ou departamento comprovados. Identificadores externos não são PKs internas.

### Estado operacional e versões

| Proprietário | Atributos escalares versionados | FKs versionadas separadamente |
|---|---|---|
| Supplier | `name`, `country_code`, `status`, `tier` | Nenhuma |
| Department | `name`, `code` | Nenhuma |
| Purchase line | `description`, `po_date`, `quantity`, `unit_price`, `amount` | `supplier_id`, `department_id`, `currency_id` |

Esses campos não mapeiam automaticamente o Excel. `po_date` é uma data civil,
não aprovação. Status/tier não possuem interpretação de risco. Não há fórmula
imposta entre quantidade, preço e montante, nem política de sinal/tributação
inventada. Nome é obrigatório nos cadastros; os campos de linha podem permanecer
ausentes. Campos desconhecidos não são ignorados silenciosamente.

`record_versions.payload_schema=1` define um objeto com os campos escalares
acima, inclusive chaves nulas. Decimais são strings canônicas com a escala da
coluna; datas civis usam `YYYY-MM-DD`. FKs ficam em colunas reais, fora do payload.
`id`, `current_version_id`, `created_at` e `updated_at` são campos técnicos.
`revision_no` existe apenas na versão.

As rotinas recebem a **substituição completa** do estado, não um patch. Um campo
opcional omitido vira NULL; a atualização exige o head esperado. Não há merge
silencioso ou retry automático. Correções criam nova versão, inclusive para
vigência: uma versão existente nunca é fechada por UPDATE.

### Interfaces SQL de escrita

Todas as funções estão em `app`. Não usar o CRUD gerado pelo Prisma para gravar
entidades versionadas: ele não substitui as transações abaixo.

```text
write_supplier(entity uuid, expected uuid, state jsonb, actor uuid,
               source uuid = NULL, valid_from text = NULL, valid_to text = NULL)
write_department(entity uuid, expected uuid, state jsonb, actor uuid,
                 source uuid = NULL, valid_from text = NULL, valid_to text = NULL)
write_purchase_order_line(entity uuid, expected uuid, state jsonb,
                          supplier uuid, department uuid, currency uuid, actor uuid,
                          source uuid = NULL, valid_from text = NULL, valid_to text = NULL)
→ TABLE(entity_id uuid, version_id uuid, revision_no integer)

register_source_identity(namespace text, kind text, external_id text, actor uuid) → uuid
resolve_source_identity(identity_id uuid, supplier uuid, department uuid, line uuid, actor uuid) → void
observe_source(namespace text, kind text, actor uuid, identity_id uuid = NULL,
               source_version text = NULL, record_key text = NULL, locator text = NULL,
               content_hash text = NULL, original_content jsonb = NULL, available_at text = NULL) → uuid

capture_line(line_id uuid, actor uuid) → uuid
seal_snapshot(snapshot uuid, actor uuid) → text (SHA-256)
```

Para criar, `entity` e `expected` são NULL. Para revisar, ambos são obrigatórios.
Os três writers usam UUIDs internos gerados pelo PostgreSQL e devolvem a nova
identidade/head. Os parâmetros `source`, `valid_from` e `valid_to` são opcionais
e não certificam disponibilidade histórica.

Identidade canônica: UNIQUE(namespace, kind, external_id), com tipo controlado
(`supplier`, `department`, `purchase_order_line`). Zero proprietários significa
não resolvida; exatamente um proprietário tipado significa resolvida. Não há
merge nem remapeamento de uma identidade resolvida. `source_references` registra
observações imutáveis; não cria outra identidade canônica.

Autoria é atribuída ao `actor` ativo informado pelo chamador; `session_user`
também é registrado. **Isso não implementa autenticação humana nem comprova
que a pessoa controlava a sessão.** Associação com JWT/identidade autenticada
pertence à futura aplicação. Não guardar tokens/senhas em conteúdo ou contexto.
O cadastramento inicial de usuários/moedas exige administração separada; não há
seed de pessoas reais ou catálogo inventado.

### Leituras restritas do P4

A migration `20261116000100_p4_read_interfaces` acrescenta quatro interfaces
`SECURITY DEFINER`, sob o proprietário existente de `app`, sem alterar as 11
tabelas originais, os oito writers ou a migration inicial. Sua aplicação e validação
devem ser conferidas em cada ambiente. O repositório P4 depende deste complemento e do
provisionamento abaixo; não existe fallback para SELECT direto.

| Função em `app` | Retorno JSONB `p4-storage/1.0` |
|---|---|
| `p4_v1_context()` | Ator técnico ativo, BRL e mapeamentos dos três fornecedores e três departamentos de `p4-catalog/1.0` |
| `p4_v1_receipt_by_key(uuid)` | Recibo pela chave de idempotência, ou `status=absent` |
| `p4_v1_receipt_by_id(uuid)` | Recibo de criação pela identidade interna, ou `status=absent` |
| `p4_v1_history(integer,timestamptz,uuid)` | Até 100 recibos, ordenados por `recorded_at DESC, id DESC`, com cursor ou `null` |

O cursor inicial usa dois NULLs; páginas seguintes usam o par devolvido. A
paginação representa histórico de criação (revisão 1), sem prometer uma visão
congelada entre requisições. Não há consulta de conteúdo arbitrário de outras
origens. Antes do retorno, são conferidos namespace `p4-manual/1.0`, tipo,
identidade resolvida, versão, origem, chave, contrato `p4-purchase/1.0`, conteúdo
e mapeamentos autorizados. Recibos inconsistentes, inclusive órfãos P4, geram
SQLSTATE `23514`; contexto não provisionado/inativo gera `55000`; argumentos
inválidos das interfaces geram `22023`. Ausência legítima é distinta desses erros.

O helper privado `p4_v1_checked_receipt(uuid)` centraliza a conferência e não é
executável pelo runtime. As quatro interfaces públicas são `STABLE`, com
`search_path=pg_catalog,app,pg_temp`, SQL qualificado e sem escrita ou SQL
dinâmico. Apenas suas assinaturas recebem EXECUTE para `detector_runtime`.
Não há GRANT SELECT nas tabelas. CREATE, REVOKE de PUBLIC/runtime e GRANT das
quatro assinaturas permanecem na mesma transação. A migration não altera defaults:
confere a ACL global efetiva do proprietário e os grants adicionais de `app`,
exigindo EXECUTE somente para o proprietário. PUBLIC implícito, outros beneficiários
ou ausência de EXECUTE do proprietário interrompem a aplicação com `42501`.
Também são recusados grants CREATE em `app` para outros beneficiários e papéis
não superusuários que possam criar por herança ou assumir o proprietário via
SET ROLE. Outros administradores não superusuários exigem revisão explícita;
superusuários continuam sendo uma responsabilidade administrativa separada.
Nenhuma permissão é corrigida automaticamente. Um banco novo com o default global
PUBLIC EXECUTE precisa de configuração administrativa separada antes deste complemento.

O SQL valida estrutura e associações; o NestJS recalcula o hash do conteúdo
canônico P4.2. `jsonb::text` não substitui a serialização ordenada desse contrato.
A data comercial deve ser válida e não posterior ao dia de `recorded_at` da
revisão, em `America/Sao_Paulo`; compras retroativas e do próprio dia são aceitas.
SQL e leitura do repositório usam esse instante fixo, não o relógio da consulta.
A submissão de uma compra nova continua validada pelo relógio do servidor no P4.2.
O fluxo permanece `register_source_identity → observe_source(identity_id=NULL)
→ write_purchase_order_line → resolve_source_identity → recibo → constraints
imediatas → commit`. A versão aponta para a referência imutável; a identidade
canônica aponta para a linha. Não se inventa revisão 2 nem se altera uma origem
para contornar o trigger. Produto, unidade e prazo permanecem na entrada original.
A análise de compras manuais continua `unavailable`, incompatível com a V2.

**Provisionamento sintético — execução explícita e autorizada:**

1. Confirmar banco sintético, proprietário e papel runtime separado; revisar e
   aplicar as migrations apenas com autorização própria. Na instalação atual,
   conferir 13 tabelas, oito writers originais, quatro leitores P4 e duas interfaces
   de comparabilidade; helpers e triggers permanecem inacessíveis ao runtime.
2. Em transação administrativa separada, conferir/criar BRL e um usuário ativo
   com `auth_issuer=p4-demo`, `auth_subject=manual-purchase-service`. Esses campos
   identificam um ator técnico; não são credenciais nem autenticação humana.
3. Provisionar fornecedores `sup-obra`, `sup-base`, `sup-estrutura` e departamentos
   `dep-obras`, `dep-manutencao`, `dep-almoxarifado`, com os nomes exatos de
   `backend/src/purchases/purchase-catalog.ts`. Usar os writers existentes para
   criar versão/auditoria e registrar/resolver as identidades em `p4-catalog/1.0`.
   Os UUIDs são internos; os identificadores externos estáveis permitem conferir
   uma repetição. Divergência ou identidade não resolvida interrompe o procedimento;
   não sobrescrever nem remapear silenciosamente. Não criar tabela de produtos.
4. Validar `p4_v1_context()` com runtime e, em autorização posterior para escrita,
   testar cadastro, replay, conflito, rollback e concorrência com dados sintéticos.
   Incluir recibos inválidos/órfãos, isolamento de namespace, paginação, negação de
   SELECT direto e EXECUTE do helper. Os testes offline usam mocks/inspeção textual;
   não comprovam compilação PL/pgSQL, ACL efetiva ou concorrência real.

O executor administrativo é `backend/src/purchases/purchase-provision-cli.ts`; sua rotina está
em `backend/src/purchases/purchase-provisioning.ts`, fora dos módulos/endpoints
NestJS. Reutiliza o catálogo P4.2 e o driver `pg` já instalado, com uma única
conexão administrativa dedicada à execução, sem alterar o pool da aplicação.
Não é um seed automático nem é chamado por build, CI ou inicialização do servidor.

Antes da execução autorizada para a API atual, confirmar a aplicação das três migrations
e executar a inspeção de catálogo somente leitura. A rotina também exige seus
checksums registrados, PostgreSQL 18, schema `app` pertencente a
`detector_migrator`, runtime restrito e as assinaturas permitidas. Não aplica
migrations nem corrige privilégios. Recusa superusuário e papéis administrativos
amplos; usa somente o proprietário identificado, sem fallback para runtime.

| `P4_PROVISION_PROFILE` | Banco autorizado | Migrations / tabelas | `P4_PROVISION_CONFIRM` |
|---|---|---|---|
| `p4-v1` (padrão legado) | `synthetic_detector_anomalias_compras_test` | 2 / 11 | `synthetic-p4-catalog/1.0` |
| `comparability-v1` | `synthetic_p4_comparability_test` | 3 / 13 | `synthetic-p4-comparability-catalog/1.0` |
| `p4-api-comparability-v1` | `synthetic_detector_anomalias_compras_test` | 3 / 13 | `synthetic-p4-api-comparability-catalog/1.0` |

Não há detecção ou troca automática de perfil. Os perfis com três migrations
exigem 41 funções no schema e exatamente 14 interfaces executáveis pelo runtime,
incluindo `app.p4_cmp_write(text,jsonb)` e `app.p4_cmp_read(uuid,integer)`.
O perfil legado continua rejeitando a terceira migration. Ver a
[sequência de instalação nova](../backend/README.md#p49a--reprodução-e-recuperação-local).

Preparar primeiro o build, sem credenciais:

```powershell
# Partindo da raiz do projeto:
Set-Location backend
npm.cmd run build
```

Somente após autorização específica, em um processo local com ambiente limpo,
fornecer `P4_PROVISION_URL` por meio seguro, sem imprimir/gravar sua senha. A URL
deve usar `detector_migrator`, `127.0.0.1:5432` e exclusivamente
`synthetic_detector_anomalias_compras_test`, sem query string ou fragmento.
O schema é qualificado pelo SQL; não adicionar `?schema=app`. Outras variáveis
de banco (`PG*`, `DATABASE_URL`, `DB_TEST_*`), CI e opções de debug são recusadas.

```powershell
$env:P4_PROVISION_PROFILE = 'p4-api-comparability-v1'
$env:P4_PROVISION_CONFIRM = 'synthetic-p4-api-comparability-catalog/1.0'
$env:P4_PROVISION_TLS = 'local-plaintext'
node dist/purchases/purchase-provision-cli.js --execute-synthetic-p4
```

Remover as quatro variáveis `P4_PROVISION_*` do processo após o uso. Não compartilhar
a URL. O transporte sem TLS é exclusivo do loopback identificado. Há limites de
3 s para conexão, 5 s por instrução, 2 s para locks e 60 s para o processo.

A transação bloqueia brevemente alterações nas seis tabelas de cadastro/origem,
confere/cria `BRL` (`Real brasileiro`) e o ator
`p4-demo/manual-purchase-service` (`Serviço técnico P4 — catálogo sintético`),
sem e-mail ou departamento. Reutilização exige compatibilidade exata. Fornecedores
têm país/status/tier nulos; departamentos têm `code` nulo, sem inferir classificações.
Para os seis cadastros versionados, a sequência é identidade → origem com
`source_identity_id=NULL` → writer → resolução da identidade. São verificados
revisão 1, projeção, origem, hash, auditoria e contexto final; constraints diferidas
são forçadas antes do commit. Uma repetição íntegra não cria versões/origens extras.

Moeda e usuário não são proprietários tipados de `source_identities` no schema
existente. Sua procedência fica em observações imutáveis de `p4-catalog/1.0`,
com UUID interno no conteúdo e auditoria `source_observe`; não se inventa uma
versão de entidade que o banco não suporta. Não há criação de papel PostgreSQL,
produto, compra, credencial humana ou análise V2.

Em erro, a rotina tenta rollback e encerra a conexão. Timeout, interrupção ou
perda da resposta ao COMMIT podem deixar o resultado desconhecido: não alegar
rollback nem repetir automaticamente; inspecionar o estado somente leitura.
Os testes usam mocks e fixtures e não certificam locks, rollback, permissões ou
integridade referencial reais. Esses pontos permanecem para execução autorizada.

O contrato de catálogo conectado legado (`p4-v1`) exige as duas migrations revisadas,
preservando o hash da primeira. Executá-lo antes do complemento deve recusar o
catálogo incompleto. Os testes históricos de `tests/database/` continuam cobrindo
o primeiro incremento; não constituem validação conectada deste complemento.

### Dinheiro e tempo

- Montantes: NUMERIC(24,6); preço unitário: NUMERIC(24,8); quantidade: NUMERIC(20,6).
- As rotinas recebem decimais em texto. Recusam NaN/infinito, números JSON,
  excesso de escala ou faixa **antes** do cast. Não converter para Number/float.
- Preço ou montante exige moeda; não há câmbio nem soma entre moedas diferentes.
  `currencies.code` tem três letras, mas isso sozinho não certifica ISO/semântica.
- Instantes recebidos são texto ISO com offset explícito e até três casas;
  datas civis são DATE. Não converter primeiro para JavaScript Date e só depois
  tentar detectar precisão perdida.
- Instantes gerados pelo servidor usam milissegundos. UUID não ordena eventos.
- Não existe alegação de disponibilidade pré-aprovação. Hash prova integridade
  dos bytes representados, não procedência empresarial ou temporal.

### Captura e selagem

Somente `purpose=record_capture`, uma raiz de linha e captura contemporânea.
`capture_line` exige READ COMMITTED, bloqueia linha → fornecedor → departamento,
obtém os heads sob locks e registra raiz/contextos que existem. Não cria relações
ausentes. `captured_at` e `knowledge_cutoff_at` são gerados pelo servidor.

Membros usam FKs compostas (versão, proprietário), XOR e unicidade. O root aponta
para um membro do mesmo snapshot. Alterações de membros e selagem compartilham
o lock do snapshot. `seal_snapshot` confere composição e calcula o hash antes de
atualizar estado e auditoria na mesma transação.

`snapshot/1` é SHA-256 do JSONB textual produzido pelo PostgreSQL 18, convertido
para UTF-8, com timezone UTC/DateStyle ISO, lista de membros ordenada por
role/UUID e versões completas. Inclui identidade, ator, corte e instante da
captura. Duas capturas distintas não precisam ter o mesmo hash. Não é um formato
de canonicalização JSON universal; uma mudança de formato exige nova versão.
`content_hash`, `sealed_at` e o estado final não entram recursivamente no hash.

Após selagem não há alteração/reabertura nem exclusão de evidências. Um draft
não é evidência selada nem pode ser apresentado como aprovação/scoring.

## Prisma × SQL

| Representação | Garantias |
|---|---|
| Prisma | 11 modelos, tipos/precisões, UUID, nulidade, PK, UNIQUE, relações/FKs compostas, índices normais e ações referenciais |
| SQL customizado | XOR/CHECKs, índices parciais dos membros, FKs diferidas de head/root, cadeia linear, comparação da projeção, auditoria por versão, parsers sem arredondamento silencioso, locks, selagem/hash e imutabilidade |
| Permissões PostgreSQL | Sem execução pública de funções nem DML público; implantação do papel runtime sem ownership e com allowlist de funções |

Não usar `db push`, `migrate reset` ou migração regenerada somente do schema para
substituir o SQL revisado. Prisma não descreve todas as invariantes. A migration
inicial contém BEGIN/COMMIT e não pode ser editada depois de aplicada. Correções
posteriores precisam de uma nova migration e revisão.

## Operação offline

Node 24, dependências locais fixadas e lockfile. Nenhum lifecycle do projeto
aplica migrations ou faz seed. Os comandos abaixo não conectam ao banco:

```powershell
npm.cmd ci --ignore-scripts --no-fund --no-audit
npm.cmd test
npm.cmd run db:validate
npm.cmd run db:generate
npm.cmd ls --all
```

O client gerado fica em `generated/prisma/`, ignorado pelo Git.
Não é um backend e não instancia conexão automaticamente.

## Antes de qualquer conexão

Parar e identificar host, porta, banco exclusivo, usuário de migração, papel da
aplicação, schema `app` e operação. Exibir **AGORA É NO POSTGRESQL** e o comando
exato antes de executá-lo. Não registrar senha em comandos compartilhados ou Git.
Não criar banco/role por inferência. Não aplicar em produção.

Depois dessa identificação, o comando de aplicação será:

```powershell
npm.cmd exec -- prisma migrate deploy
```

Ele usa `DATABASE_URL` fornecida externamente, com o banco identificado e
`schema=app`. A configuração não carrega `.env` automaticamente nem possui
alvo padrão. Não executar o comando acima antes da identificação.

O papel runtime deve ser distinto do migrador e não possuir SUPERUSER,
CREATEDB, CREATEROLE, BYPASSRLS, ownership do schema/tabelas/funções nem membership
no papel proprietário. Não usar um papel preexistente com grants desconhecidos.
Na etapa de implantação, conferir grants herdados/default ACLs: `REVOKE ... FROM
PUBLIC` não remove privilégios individuais preexistentes.

Conceder apenas USAGE no schema e EXECUTE nas oito interfaces públicas de escrita
do primeiro incremento. Com a migration complementar P4, acrescentam-se as quatro
interfaces de leitura restrita descritas neste guia, sem SELECT direto nas tabelas.
Com a terceira migration, acrescentam-se exclusivamente
`app.p4_cmp_write(text,jsonb)` e `app.p4_cmp_read(uuid,integer)` para comparabilidade,
sem acesso direto às duas novas tabelas. A allowlist atual soma 14 interfaces.
Não conceder EXECUTE em helpers,
`internal_write_record` ou funções de trigger; nem INSERT/UPDATE/DELETE/TRUNCATE,
CREATE/ALTER ou poder de desativar triggers. Não usar `GRANT ... ON ALL FUNCTIONS`.
As funções públicas de escrita e os validadores diferidos usam SECURITY DEFINER
com referências qualificadas e search_path fixo; o proprietário é confiável.
Um administrador/proprietário pode alterar o esquema: não há proteção contra
um DBA que deliberadamente remova controles.

No ambiente sintético identificado para esta validação, os grants do papel
runtime foram aplicados e validados. Em um novo ambiente, esses grants continuam
sendo uma etapa explícita de implantação e devem ser concedidos somente após a
identificação do banco, do migrador e do papel runtime.

## Testes sintéticos no PostgreSQL

Os testes de integração não criam ou removem bancos. Exigem configuração
separada e recusam fallback para `DATABASE_URL`:

```text
DB_TEST_CONFIRM=synthetic-only
DB_TEST_HOST=<localhost, 127.0.0.1 ou [::1]>
DB_TEST_PORT=<porta explícita>
DB_TEST_DATABASE=<nome exclusivo começando com synthetic_>
DB_TEST_MIGRATOR=<usuário proprietário do incremento no banco de teste>
DB_TEST_RUNTIME=<usuário runtime distinto, com grants mínimos>
DB_TEST_MIGRATION_URL=<URL do migrador que corresponde exatamente ao alvo>
DB_TEST_RUNTIME_URL=<URL runtime que corresponde exatamente ao alvo>
```

URLs de teste não admitem parâmetros/redirecionamentos nem fragmentos. As
queries qualificam `app` explicitamente. Os papéis e a finalidade descartável
do banco ainda precisam ser confirmados por quem administra a instância;
prefixo e variáveis não substituem essa decisão.

Depois da identificação/anúncio, `npm.cmd run db:test` executará somente
`tests/database/*.integration.test.mjs`. Nenhum teste lê arquivos científicos.
Asserções negativas verificam SQLSTATE; constraints diferidas chegam a
`SET CONSTRAINTS ALL IMMEDIATE` ou COMMIT. Testes concorrentes abrem duas
conexões e observam locks reais.

Os casos preparados incluem as duas ordens de concorrência entre selagem e
INSERT/UPDATE/DELETE de membros ou mudança da raiz, além de captura versus
nova versão de linha/fornecedor/departamento. A verificação do papel runtime
inspeciona ACLs efetivas de tabelas, colunas e funções e tenta captura/selagem
pelas interfaces permitidas. O caso de rollback injeta uma falha de auditoria
depois da escrita da versão e da projeção; a função/trigger de teste é revertida
na mesma transação. Esses cenários foram executados e validados no banco sintético.

Casos com COMMIT deixam fixtures claramente sintéticas no banco exclusivo.
Não contornar imutabilidade com DELETE/TRUNCATE para limpeza. Descarte desse
banco é uma operação futura explícita, nunca um teardown automático.

## Limites atuais

Purchase continua sem modelo/target aprovado. Invoice e Supplier acadêmicos não
foram importados nem executados. O incremento não escolhe regras de risco,
políticas de alerta, câmbio, metas de desempenho ou critérios de aprovação.

Testes SQL, concorrência e permissões foram executados no PostgreSQL 18 e
passaram integralmente no banco sintético. A infraestrutura deste incremento
foi validada nesse ambiente. A simples existência desta migration e um
`prisma validate` bem-sucedido não bastam para caracterizar uma implantação
em produção.

</details>
