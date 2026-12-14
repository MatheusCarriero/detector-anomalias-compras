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

## Histórico preservado

Os contratos, decisões e procedimentos das etapas anteriores estão no [arquivo histórico](../docs/archive/database-history.md). Consulte esse material somente no contexto da etapa registrada; as instruções vigentes estão acima.
