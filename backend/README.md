# Backend da plataforma Procurement V2

Estado vigente: conclusão funcional de 02/12/2026, commit `68ebce18636a5be5796f782a9a1d0406f9d930b0`. A interface principal oferece somente Procurement V2. Código e rotas legados permanecem preservados, sem representar funcionalidades da plataforma definitiva.

## Responsabilidades e processos

| Componente | Responsabilidade |
|---|---|
| `src/demo/public/` | Dashboard, cadastro, histórico unificado e demonstração; HTML/CSS/JavaScript, sem React. |
| `src/demo-main.ts` e módulo Demo | Servidor local em `127.0.0.1:3001`, arquivos estáticos, proxies restritos e demonstradores. |
| `src/p4-main.ts` / `purchases/purchase-api.ts` | Entrada da API local em `127.0.0.1:3002`; nome histórico do script mantido. |
| `src/procurement/` | Controller, contratos, repositório, executor Python, permissões e importador da plataforma. |
| `PrismaModule` / `PrismaService` | Cliente compartilhado na API; transações e SQL parametrizado para funções autorizadas. |
| `ProcurementPython` | Subprocesso transitório do runner Python, sem shell, concorrência limitada e erros sanitizados. |
| `ml/procurement_v2/` | Preparação canônica, artefato confiável, inferência e percentil calibrado. |

São **dois processos HTTP locais**, não uma arquitetura de microsserviços distribuídos. O navegador usa a origem da porta 3001; o proxy chama o destino fixo 3002. A API reúne `PurchaseModule` legado e `ProcurementModule`, com um cliente Prisma compartilhado. A presença do módulo antigo não mistura as populações BRL e Procurement.

O processo Demo também mantém handlers legados, mas a navegação principal não carrega os scripts de Invoice/P4. A demonstração de sete casos V2 é separada do fluxo integrado e não grava análises no banco. Quando elegível, seu resultado usa `status=scored` e `anomaly_score`, sem o percentil da calibração; os estados e contratos de persistência descritos abaixo pertencem ao fluxo integrado.

## Fluxo de análise

```mermaid
sequenceDiagram
    participant U as Usuário
    participant W as Dashboard 3001
    participant A as API 3002
    participant D as PostgreSQL
    participant P as Runner Python
    U->>W: Solicita análise explicitamente
    W->>A: POST local com corpo vazio
    A->>D: Snapshot autorizado da operação e histórico
    D-->>A: Fonte publicada e janela de 90 dias
    A->>P: JSON em stdin, analyze ou analyze-imported
    P->>P: Valida snapshot e prepara cinco features
    alt Features elegíveis
        P->>P: Carrega artefato confiável e calcula score
        P->>P: Calcula percentil se referência estiver disponível
    else Histórico ou features indisponíveis
        P->>P: Preserva diagnósticos, sem inferência
    end
    P-->>A: Resposta científica em stdout
    A->>A: Valida contrato, identidade e vínculo com snapshot
    A->>D: v1_analysis_save com resposta válida
    D-->>A: Resultado persistido
    A-->>W: Resposta científica
    W-->>U: Resultado ou indisponibilidade explicada
```

Falhas técnicas interrompem o fluxo; não são resultados científicos `unavailable`. A API só confirma sucesso de análise integrada depois da persistência. O cadastro é uma operação distinta: falha de análise não desfaz nem repete o cadastro.

```mermaid
flowchart LR
    S[Resposta científica validada] --> F[v1_analysis_save]
    F --> T[(analysis_result imutável)]
    U[Consulta explícita da última análise] --> G[GET analysis/latest]
    G --> L[v1_analysis_list com limite 1]
    T --> L
    L --> R[UUID, data de persistência e resposta salva]
    R --> U
```

Essa consulta não chama Python. Nova execução de análise gera outro registro; não sobrescreve a anterior. Não existe chave de idempotência para a execução de análise equivalente à do cadastro: não repetir automaticamente um POST de análise diante de resposta incerta.

## Contratos HTTP vigentes

Fonte: [controller](src/procurement/procurement.controller.ts), [contrato integrado](src/procurement/procurement-contract.ts), [histórico unificado](src/procurement/procurement-unified-contract.ts), [persistência de análises](src/procurement/procurement-analysis-storage.ts) e [proxy](src/demo/procurement-integrated-proxy.ts).

Todas as rotas abaixo têm prefixo API **`/procurement`**. No navegador, o prefixo correspondente é **`/demo/procurement-integrated`**.

| Método e sufixo | Comportamento |
|---|---|
| `GET /catalog` | Materiais, fornecedores e unidades da fonte publicada. |
| `POST /operations` | Cadastro sintético; 201 novo, 200 replay da mesma chave/conteúdo, 409 conflito. |
| `GET /operations/by-key/:key` | Recuperação de cadastro por chave de idempotência. |
| `GET /operations/:id` | Recibo de operação cadastrada. |
| `GET /operations` | Listagem anterior, somente cadastradas; mantida por compatibilidade. |
| `GET /operations/:id/history` | Snapshot histórico autorizado para a operação cadastrada. |
| `GET /history` | Histórico unificado, filtros, contagens reais e cursor. |
| `GET /history/:origin/:id` | Detalhes de linha importada ou operação cadastrada. |
| `POST /operations/:id/analysis` | Inferência explícita de operação cadastrada e persistência da resposta. |
| `POST /history/imported/:id/analysis` | Inferência explícita de linha importada de janeiro–junho/2026 e persistência. |
| `GET /history/:origin/:id/analysis/latest` | Última análise salva; lista vazia quando a compra existe e não possui análise. |
| `GET /dashboard` | Contagens de compras, execuções, operações distintas analisadas e disponibilidade. |

POSTs de análise exigem JSON `{}` e ausência de query parameters. As leituras não executam inferência. O modelo não aprende com os cadastros. O total importado é fixado pela fonte autorizada; o número de cadastros e análises é consultado, não hardcoded.

O cadastro usa `procurement-integrated/1.0`, UUID v4 de idempotência, data `YYYY-MM-DD`, material/fornecedor/unidade do catálogo, quantidade inteira positiva até 1.000.000 e preço como **string decimal**, maior que zero, menor que 1 bilhão e com até seis casas. A data comercial está restrita a 01/01/2023–30/06/2026; não é um cadastro empresarial irrestrito de compras atuais. A moeda permanece `unspecified_source_unit`.

O histórico usa `procurement-unified-history/1.0`, origens `imported`/`registered` e filtros `origin`, `date_from`, `date_to`, `item`, `supplier_id`, `business_unit`, `search`. A pesquisa ocorre no banco, antes da paginação. `limit` é 20 por padrão, máximo 100. `cursor` é JSON serializado e codificado como valor de query string; não é um token opaco de autenticação. O validador limita tamanho e vincula o cursor aos filtros. A ordenação SQL é por data comercial decrescente, origem e identidade estável, com desempates explícitos. Não há snapshot congelado entre páginas independentes.

Identidade importada: `<sha256-da-fonte>:<linha-com-cinco-dígitos>`; cadastrada: UUID original. Não usar `po_id` sozinho. Quantias retornam como strings decimais exatas; não aplicar limites exclusivos do cadastro aos valores históricos nem convertê-los para BRL.

A resposta de inferência cadastrada mantém `procurement-integrated/1.0`, ação `analyze`. A importada usa `procurement-imported-analysis/1.0`, ação `analyze-imported`, `operation_origin=imported`. Em ambas, `origin=synthetic` indica procedência da fonte. A recuperação persistida usa `procurement-analysis-results/1.0`. O dashboard usa o contrato definido em [procurement-dashboard.ts](src/procurement/procurement-dashboard.ts).

### Estados e falhas

- Preparação elegível não equivale a análise executada. Os resultados persistíveis são `available` ou `unavailable`, nunca apenas `eligible`.
- Histórico insuficiente ou janela parcial: resposta científica indisponível, com motivos e score/modelo nulos; não é erro de cadastro.
- Calibração indisponível: o score válido pode ser preservado, com indicador indisponível; não inventar percentil.
- Erros HTTP incluem 400 entrada inválida, 403 acesso não local, 404 compra inexistente, 409 conflito/execução ocupada, 500 integridade, 502 resposta científica inválida, 503 fonte/ambiente/armazenamento indisponível e 504 timeout. Mensagens e códigos seguem [procurement-http.ts](src/procurement/procurement-http.ts), sem detalhes internos do PostgreSQL.
- Recibos, chave e payload são preservados diante de envio incerto; consultar pela mesma chave antes de reenviar cadastro.

## Segurança e execução Python

Host, Origin, conexão loopback e `X-P4-Local` são verificados. O header é uma proteção local, **não autenticação humana**. Não publicar as portas na rede nem remover guards para facilitar acesso remoto. O destino do proxy é fixo; não aceita URLs de usuário.

O executor usa `.venv-procurement/Scripts/python.exe` no Windows, com `-I -B -X utf8`, caminho fixo de `integrated_runner.py`, JSON por stdin e stdout, sem shell. Preserva somente variáveis ambientais necessárias ao processo Windows. O limite de entrada é 16 MiB, saída 64 KiB, timeout 30 segundos e uma análise ativa por instância do executor, com liberação da trava vinculada ao encerramento do filho. O proxy limita concorrência e tempo próprios; isso não é uma fila distribuída.

Os loaders validam fonte, modelo, metadados, referência e compatibilidade científica. Não carregar joblib de terceiros. O arquivo de hash ao lado de um modelo não substitui as âncoras fixadas no código.

A demonstração fixa usa `procurement-demo.service.ts`, `.venv/Scripts/python.exe` e `demo_runner.py`. Esse ambiente é distinto de `.venv-procurement`; preparar apenas o ambiente integrado não habilita o runner da demonstração. Ambos exigem as versões científicas compatíveis com o artefato. Os comandos de criação estão no guia da raiz.

## Instalação e arquivos externos

Execute a instalação da [raiz](../README.md#instalação-configuração-e-execução) antes do build. O script `build` executa `prisma:prepare` e Nest build, sem modificar o banco. Prisma 7 usa o adapter PostgreSQL; as funções Procurement são chamadas via SQL parametrizado, sem necessidade de modelos Prisma para as quatro tabelas SQL.

Arquivos externos necessários, nos caminhos fixos:

- `data/external/procurement_spend/purchase_orders.csv` — fonte autorizada para importação e demonstração.
- `ml/procurement_v2/artifacts/baseline_v1/model.joblib`, `metadata.json`, `model.sha256` — bundle confiável do modelo.
- `ml/procurement_v2/artifacts/calibration_v1/reference_scores.json` — percentil de referência.
- `.venv-procurement/` — ambiente isolado criado localmente, não copiado como artefato portátil.
- `.venv/` — ambiente isolado adicional para a demonstração fixa dos sete casos.

Hashes e versões estão na [metodologia](../docs/procurement-v2/methodology.md#artefatos-e-rastreabilidade). O histórico integrado vem do PostgreSQL após importação; a demonstração fixa e a verificação de evidências também dependem do CSV local. Resultados P5.12/P5.13 e notebooks não são necessários para servir os endpoints de execução local, mas são evidências acadêmicas a preservar.

## Inicialização local

Primeiro preparar banco, migrations e importação conforme o [guia PostgreSQL](../prisma/README.md). Os comandos seguintes são instruções para execução posterior, não operações realizadas na revisão documental.

**Terminal exclusivo da API**, na raiz, com `DATABASE_URL` previamente fornecida por meio local seguro:

```powershell
$env:P4_API_CONFIRM = 'local-synthetic-p4/1.0'
$env:P4_API_TLS = 'local-plaintext'
npm.cmd --prefix backend run start:p4
```

A URL deve usar `detector_runtime`, `127.0.0.1:5432`, banco `synthetic_detector_anomalias_compras_test`, senha codificada corretamente e **nenhuma query string ou fragmento**. Não usar `?schema=app` na aplicação; as consultas qualificam schemas. Não reutilizar credenciais administrativas. O validador rejeita variáveis conflitantes `PG*`, `DB_TEST_*`, `P4_PROVISION_*`, `DIRECT_URL`, `SHADOW_DATABASE_URL`, opções de debug, `CI` e configurações P4_API desconhecidas. Não imprimir nem versionar URLs com senhas.

**Outro terminal, sem credenciais de banco**, na raiz:

```powershell
npm.cmd --prefix backend run start:demo
```

Abrir `http://127.0.0.1:3001/`. A navegação utiliza `/#visao-geral`, `/demo/procurement-new`, `/#historico` e `/demo/procurement-v2`. Usar o mesmo host autorizado; não supor equivalência automática de `localhost` ou um IP da rede.

Para encerrar, usar Ctrl+C nos terminais dos processos iniciados. Não matar processos desconhecidos nem reiniciar um servidor de outra sessão automaticamente. Se uma porta estiver ocupada, identificar o PID antes de decidir o encerramento. A API habilita shutdown hooks; o executor encerra o subprocesso que controla.

### Recuperação de problemas de instalação

| Sintoma | Verificação adequada |
|---|---|
| `P4_API_CONFIG` | Identidade da URL, runtime correto e ausência de variáveis conflitantes. |
| Fonte indisponível | Importação explícita concluída e fonte publicada; iniciar a API não importa dados. |
| Falha de permissões/migrations | Conferir perfil final `dashboard-v1`, oito migrations e ACLs; não conceder SELECT para contornar. |
| Inferência indisponível | Ambiente isolado, versões, caminho fixo e hashes do bundle. Não retreinar. |
| Indicador indisponível com score | Referência de calibração confiável ausente ou incompatível. |
| Resultado de POST incerto | Consultar cadastro pela chave ou última análise; não repetir automaticamente. |

A reprodução em outro computador depende de PostgreSQL provisionado, arquivos externos confiáveis e versões exatas. A execução local já relatada não é prova de portabilidade testada em outra máquina.

## Qualidade e fontes complementares

Comandos offline e resultados da CI: [qualidade](../docs/procurement-v2/quality-assurance.md). Estrutura/ACLs SQL: [banco](../prisma/README.md). Contratos científicos: [metodologia](../docs/procurement-v2/methodology.md) e [indicador](../docs/procurement-risk-indicator.md).

## Arquivo histórico do backend

O conteúdo a seguir registra incrementos anteriores. Declarações como “não há endpoints”, “P4 atual” e procedimentos com perfis antigos descrevem aquela etapa, **não o estado vigente nem o procedimento de instalação da Procurement V2**. Mantido para rastreabilidade; não restaura módulos legados na interface.

<details>
<summary>Contratos e instruções históricos preservados</summary>

# Backend — NestJS + Prisma

Infraestrutura TypeScript/ESM do Detector Inteligente de Anomalias em Compras.
O backend possui integração Prisma e testes offline/controle de acesso ao banco
sintético. O demonstrador Invoice P2 possui uma entrada local separada, descrita
abaixo. Não há integração de inferência com o banco nem endpoints de negócio.

## Contrato inicial do demonstrador Invoice — P0

O contrato `invoice-demo/1.0` está em
[`invoice_demo_contract.py`](../ml/scripts/invoice_demo_contract.py), com uma
[fixture de três registros artificiais](../tests/invoice/fixtures/invoice_demo_v1.json).
O P0 valida somente entrada e saída em memória. Não carrega o modelo,
não calcula scores e não implementa API, subprocesso Python ou persistência.

Entrada: `contract`, `origin=synthetic`, `feature_names` na ordem oficial das
19 features e `rows`, cada uma com `id` e `values`. IDs únicos seguem
`demo-[a-z0-9-]{1,40}`. O lote aceita de 1 a 100 registros: limite inicial do
demonstrador, não capacidade medida. Valores são números finitos, sem coerção
de strings/booleanos, imputação ou features adicionais. Labels, caminhos de
datasets/modelos e outros campos são recusados. A ordem publicada é comparada
estaticamente com `FEATURES`; o treino e seus parâmetros não foram modificados.

Saída: `contract`, `origin=synthetic`, `source_reconciled=false`,
`model_sha256`, `score_kind=negative_score_samples`,
`score_direction=higher_is_more_anomalous` e `rows` com `id`, `score`, `rank`.
Todos os IDs da entrada devem aparecer uma única vez, em ordem decrescente de
score, com desempate pelo ID e rank iniciado em 1. Não há probabilidade de fraude,
threshold novo, classificação de risco ou métrica científica nessa resposta.
O validador do contrato verifica somente a representação do digest. O carregador
P1.5 abaixo verifica os bytes contra a identidade previamente registrada.

A fixture foi escrita manualmente. Seu contexto inventado usa médias de valor
100, desvio de fornecedor 50 e frequências 0,1/0,5/0,2/0,05, respectivamente para
fornecedor/país/departamento/par fornecedor-departamento. As codificações cíclicas
representam hora 0, segunda-feira e janeiro; tipo 0 representa GOODS. Não há
linhas derivadas de dados acadêmicos nem hipótese sobre o ranking esperado.
Os testes verificam log, razões, z-score e pares cíclicos dessa fixture; isso não
certifica semântica ou disponibilidade temporal de entradas externas.

`origin=synthetic` é uma declaração, não comprovação de procedência. O primeiro
MVP deve usar a fixture revisada, sem upload irrestrito. Os valores de score nos
testes são inventados e não são salvos como evidência. A futura leitura JSON
deverá impor limites de bytes, rejeitar chaves duplicadas e validar este contrato
antes de qualquer carregamento de modelo. Essa camada de transporte ainda não
faz parte do núcleo em memória implementado abaixo.

### Núcleo Python de inferência — P1, primeira parte

[`invoice_demo_scoring.py`](../ml/scripts/invoice_demo_scoring.py) oferece
`score_demo(request, estimator, *, model_sha256)`. O chamador fornece um estimador
já carregado, ajustado e validado; não há carregamento automático de arquivos.
`feature_names_in_` deve corresponder às 19 features na ordem do contrato e
`n_features_in_` deve ser 19. A função monta um DataFrame numérico com essas
colunas, sem IDs ou labels, e chama `score_samples` uma única vez.

O score de anomalia é `-score_samples`. A função exige um vetor unidimensional
numérico e finito, com um valor por linha. Associa cada saída ao ID da posição
original, ordena por score decrescente e desempata pelo ID. Também rejeita
alterações do DataFrame pelo estimador e valida a resposta com `validate_response`.
O estimador confiável precisa respeitar a ordem das linhas ao retornar os scores;
o núcleo não consegue detectar uma permutação interna de um vetor sem IDs.

`model_sha256` vem do carregador confiável e é copiado para a resposta. Aqui se
verifica somente o formato do digest; verificar os bytes do artefato, sua
compatibilidade e seu estado ajustado é responsabilidade do carregador.
Não há `fit`, `predict`, alteração de threshold, API ou persistência neste núcleo.
Falhas do estimador resultam em `DEMO_SCORING_FAILED`, sem mensagem original e
sem nova tentativa automática.

Os testes usam exclusivamente um estimador simulado e a fixture artificial do
P0. Eles verificam o contrato técnico, não a eficácia do Isolation Forest.
Scores e hashes simulados não são evidências científicas, probabilidades de
fraude ou demonstrações de risco empresarial. `source_reconciled=false` continua
preservado; esta implementação não comprova a procedência do treinamento legado.
Nenhuma avaliação histórica de VALIDATION ou TEST faz parte da demonstração.

Verificação offline a partir da raiz, com as dependências de desenvolvimento:

```powershell
.\.venv\Scripts\python.exe -I -B -m pytest tests/invoice/test_invoice_demo_contract.py tests/invoice/test_invoice_demo_scoring.py tests/invoice/test_invoice_demo_loader.py -q -p no:cacheprovider
```

### Carregador controlado — P1.5

[`invoice_demo_loader.py`](../ml/scripts/invoice_demo_loader.py) implementa
`load_demo_model(project_root, *, deserialize=None)`. A chamada é explícita;
importar o módulo não abre artefatos. A raiz vem da aplicação confiável, nunca
da requisição do demonstrador. Os dois caminhos são fixos, relativos à raiz:

| Arquivo esperado | SHA-256 esperado |
|---|---|
| `ml/models/isolation_forest.joblib` | `c9c0f51a9c962fac5ea6b34db5e0b74f09c120896bf9e7bf3a87418df2adba1b` |
| `ml/models/model_metadata.json` | `ba07485e8dda458e45376b6edc4bd164926efe2c6ca8385cde32f7309db86595` |

Essas referências vêm da seção 4 do
[protocolo acadêmico](../docs/invoice_academic_evaluation_protocol.md#4-especificação-prévia-para-eventual-avaliação-final),
não do hash calculado do próprio arquivo durante a carga. Uma divergência encerra
a operação antes de desserializar; não há atualização automática das referências,
busca de outro modelo ou aceitação de um hash enviado pelo usuário. Links
simbólicos/junctions nos caminhos são recusados. Isso pressupõe um checkout e
diretório local confiáveis, sem alterações concorrentes; não constitui sandbox.

A metadata é conferida antes do joblib. O carregador lê os bytes do modelo uma
vez, compara o SHA-256 e entrega esse mesmo conteúdo em memória a
`deserialize_joblib`, a interface que encapsula `joblib.load`. Os testes substituem
essa interface ou a chamada de joblib por mocks. Não foi feita desserialização
real no P1.5. Validar tipo depois da carga não protege contra código executável
de pickle: somente o artefato local previamente confiável pode chegar à interface.

O retorno contém `estimator` e `model_sha256`, usados diretamente pelo núcleo
P1. A validação exige `IsolationForest` (sem subclasses), estado ajustado,
19 features na ordem oficial, 200 árvores, parâmetros documentados e offset
`-0.5211491197816622`. Confere ainda `max_samples_=256` e `_n_samples=210000`,
conforme a [auditoria do artefato legado](../docs/invoice_methodological_audit.md#6-procedência-do-isolation-forest).
Não chama `fit`, `score_samples`, `predict` ou avaliação durante a carga.

O ambiente exigido é Python 3.14.3, NumPy 2.5.2, Pandas 2.3.3, scikit-learn 1.9.0,
joblib 1.6.0 e SciPy 1.18.1, alinhado aos pins atuais. Divergências de ambiente
são recusadas antes de abrir os arquivos; `InconsistentVersionWarning` do
scikit-learn também interrompe a carga. O ambiente original do treinamento não
consta da metadata: essa conferência técnica não o certifica, nem substitui
`source_reconciled=false`. Erros de desserialização são sanitizados, sem retry.

Para a primeira inferência real, em etapa explicitamente autorizada: usar uma
venv isolada com os pins e testes offline aprovados; confirmar a procedência
local confiável dos dois arquivos e as referências acima; validar primeiro o
lote sintético revisado do P0; chamar o carregador sem mocks e passar seu retorno
ao `score_demo`. Qualquer recusa deve ser investigada sem trocar hashes, refazer
o modelo ou ignorar avisos. O resultado será apenas demonstração sintética em
memória, sem métricas científicas, persistência ou acesso a TRAIN/VALIDATION/TEST/raw.
API, subprocesso e transporte JSON continuam fora desta etapa.

### Executor local — P1.6

[`invoice_demo_runner.py`](../ml/scripts/invoice_demo_runner.py) usa exclusivamente
a fixture P0 revisada e o carregador P1.5, seguido pelo scoring P1. Não aceita
argumentos, uploads ou caminhos alternativos. Na raiz do projeto:

```powershell
.\.venv\Scripts\python.exe -I -B ml/scripts/invoice_demo_runner.py
```

Esse comando **carrega o modelo real e executa uma inferência demonstrativa**.
Não integra os testes offline nem deve ser executado automaticamente pela CI.
Em sucesso, imprime somente a resposta `invoice-demo/1.0` no stdout e retorna 0;
em falha, imprime um diagnóstico fixo no stderr e retorna 1 (2 para argumentos).
Não grava resultados nem faz retry. O SHA-256 da fixture também é conferido antes
da carga. Os testes de integração em `test_invoice_demo_runner.py` usam mocks;
scores da demonstração são indicadores de anomalia, não probabilidades de fraude.

### Procurement V2 — demonstração local

A aplicação `DemoModule` mantém três áreas separadas: Invoice V1 (19 features),
formulário comercial P4 (sem scoring) e Procurement V2 (cinco features temporais).
A V2 consulta sete operações sintéticas autorizadas, prepara o histórico de 90 dias
e usa exclusivamente o artefato P5.14. A V2 não usa PostgreSQL nem persistência,
importação de compras ou ligação com o catálogo P4 em BRL. Sua moeda permanece
não especificada. O P4 possui integração independente, descrita abaixo.

Em `backend/`, após provisionar as dependências e executar `npm.cmd run build`,
inicie `npm.cmd run start:demo`. Abra `http://127.0.0.1:3001/demo/procurement-v2`.
Não use `npm.cmd start` para esta demonstração: ele inicia a aplicação principal.

| Rota | Comportamento |
|---|---|
| `GET /demo/procurement-v2/operations` | Consulta o catálogo; não carrega modelo |
| `POST /demo/procurement-v2/prepare` | Prepara histórico e features; não calcula score |
| `POST /demo/procurement-v2/runs` | Reprepara e executa inferência real somente se elegível |

A página abre consultando apenas o catálogo. Selecione uma operação, clique em
**Consultar histórico** e depois, se elegível, em **Analisar com IA**. Histórico
insuficiente retorna `unavailable`, sem carregar o modelo. O score decimal é
`-score_samples`: atipicidade estatística, nunca probabilidade ou confirmação de fraude.

O clone não contém estes arquivos locais, que devem vir da cópia confiável aprovada:

- `data/external/procurement_spend/purchase_orders.csv`;
- `ml/procurement_v2/artifacts/baseline_v1/model.joblib`, `metadata.json` e `model.sha256`.

Confira a procedência e os SHA-256 contra os pins independentes em
[`demo.py`](../ml/procurement_v2/demo.py) e [`artifact.py`](../ml/procurement_v2/artifact.py).
O checksum adjacente não substitui a âncora de confiança do código. Não atualize
pins para aceitar arquivos diferentes nem retreine para substituir o artefato.
Preserve LF em `features.py`, `batch.py` e `baseline.py`, conforme `.gitattributes`.

O carregador exige Python **3.14.3**, scikit-learn **1.9.0**, NumPy **2.5.2**,
pandas **2.3.3**, joblib **1.6.0** e SciPy **1.18.1**. O serviço usa exclusivamente
o Python da `.venv` na raiz, com `-I -B -X utf8`, sem caminhos recebidos pela API.

#### Ambiente Python isolado (P5.16)

Uma venv temporária com `include-system-site-packages = false` passou nos 362
testes selecionados, Ruff e `pip check`. Todas as distribuições visíveis e as
bibliotecas importadas vieram dessa venv. Uma única chamada real do runner, com
`-I -B -X utf8` e diretório de trabalho externo ao repositório, reproduziu exatamente
`0.4807226999252244` para `PO-2025-27239` (2025-01-23, ocorrência 1), mantendo as
cinco entradas e os hashes aprovados. Não houve treinamento.

Para preparar outro ambiente no Windows, execute na raiz, com o launcher `py`
e Python 3.14.3 instalados. Os manifests incluem os pins de execução e testes:

```powershell
py -3.14 -I -B -c "import sys; assert sys.version.split()[0] == '3.14.3'"
if ($LASTEXITCODE -ne 0) { throw 'Python incompatível' }
$v2Env = Join-Path $env:TEMP ('procurement-v2-' + [guid]::NewGuid().ToString('N'))
py -3.14 -I -B -m venv $v2Env
if ($LASTEXITCODE -ne 0) { throw 'Falha ao criar ambiente' }
$v2Python = Join-Path $v2Env 'Scripts/python.exe'
& $v2Python -I -B -m pip --isolated install --only-binary=:all: --index-url https://pypi.org/simple --no-cache-dir --disable-pip-version-check -r requirements-dev.txt
if ($LASTEXITCODE -ne 0) { throw 'Dependências indisponíveis' }
& $v2Python -I -B -m pip check
Get-Content (Join-Path $v2Env 'pyvenv.cfg')
& $v2Python -I -B -c "import sys, site; from pathlib import Path; from importlib.metadata import distributions; p=Path(sys.prefix).resolve(); assert sys.prefix != sys.base_prefix and not site.ENABLE_USER_SITE; assert all(Path(x).resolve().is_relative_to(p) for x in sys.path if 'site-packages' in x.lower()); assert all(Path(d.locate_file('')).resolve().is_relative_to(p) for d in distributions()); print(sys.path)"
& $v2Python -I -B -m pytest -q -p no:cacheprovider --basetemp ($v2Env + '-pytest') tests/procurement_v2/test_features.py tests/procurement_v2/test_batch.py tests/procurement_v2/test_artifact.py tests/procurement_v2/test_demo.py tests/procurement_v2/test_demo_runner.py tests/procurement_v2/test_demo_inference.py
& $v2Python -I -B -m ruff check ml/procurement_v2 tests/procurement_v2 --no-cache
```

Os testes acima usam fixtures e estimadores simulados; não exigem o modelo real.
Para inferência, forneça separadamente os quatro arquivos confiáveis listados acima
e preserve os pins e finais LF. Não obtenha isolamento copiando pacotes da venv antiga.
O P5.16 validou este computador, não outra máquina ou sistema operacional. A `.venv`
original continua intacta e admite pacotes globais; o NestJS ainda aponta para ela.
Substituí-la exige uma etapa posterior controlada. Esta preparação não executa inferência.

O prazo HTTP do subprocesso é de 30 segundos. Timeout, falha de stdin e shutdown
encerram a espera com erros sanitizados e solicitam término no máximo uma vez.
Sem confirmação `close`, novas execuções recebem
`PROCUREMENT_TERMINATION_UNCONFIRMED` (503); o bloqueio não é liberado por `kill()`
nem por `exit`. Um `close` tardio limpa os recursos. No shutdown não há espera
indefinida, mas também não há garantia de término de processos remanescentes:
essa verificação no Windows ainda exige um teste controlado, sem ML. Não reinicie
automaticamente para contornar um processo de terminação desconhecida.

### API local do demonstrador — P2

O módulo `InvoiceDemoModule` expõe `POST /demo/invoice-runs` em uma aplicação
separada do `AppModule`/Prisma. Depois do build, iniciar essa aplicação não
conecta ao PostgreSQL nem carrega o modelo. A partir de `backend/`:

```powershell
npm.cmd run build
npm.cmd run start:demo
```

O servidor escuta exclusivamente em `127.0.0.1:3001`. Para uma demonstração
posterior, com o ambiente Python e artefatos confiáveis do P1.5 disponíveis:

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3001/demo/invoice-runs
```

**Cada POST aceito executa inferência real sobre as três faturas sintéticas.**
Não há nova avaliação acadêmica. O corpo deve estar ausente ou ser `{}`;
query parameters, uploads, caminhos e dados adicionais são recusados. A API
chama somente `.venv/Scripts/python.exe` (`.venv/bin/python` em Unix), com
`-I -B` e o runner P1.6 fixo. Não aceita override por requisição ou ambiente.

O subprocesso usa `shell: false`, timeout de 30 segundos e limite de 64 KiB
por fluxo de saída. A resposta JSON é validada antes do HTTP 200, incluindo
contrato, hash esperado, três IDs, scores finitos e ordem do ranking. Os scores
representam anomalia, não probabilidade de fraude; `source_reconciled=false`.
Falhas retornam códigos fixos sem stderr, caminhos, credenciais ou retry.
Uma segunda chamada simultânea recebe 409; o bloqueio permanece até o processo
encerrar, mesmo se o cliente HTTP desconectar. O encerramento da aplicação
também solicita o término do subprocesso ativo.

Esta versão é local, sem autenticação, fila ou persistência. Deve haver apenas
uma instância; o bloqueio não coordena processos/servidores diferentes. Não a
exponha por proxy público. `npm.cmd start` mantém o comportamento anterior com
Prisma; use `start:demo` para o demonstrador isolado. Os testes unitários e E2E
simulam o subprocesso e não executam Python, modelo real ou PostgreSQL.

## Preparação local

Use Node 24 e npm 11; as versões da CI estão fixadas no
[workflow offline](../.github/workflows/backend-quality.yml). Em PowerShell,
partindo da raiz do repositório:

```powershell
npm.cmd ci --ignore-scripts --no-fund --no-audit
npm.cmd --prefix backend ci --ignore-scripts --no-fund --no-audit
```

Não é necessário configurar credenciais para gerar o client, compilar ou executar
os testes offline. Iniciar a aplicação e executar testes conectados são operações
separadas, sujeitas às restrições descritas abaixo.

## Build e integração Prisma

### Prisma Client preparation (no database connection)

The Prisma CLI, schema and migrations remain in the repository root. Install
the root and backend dependencies before preparing the client. From `backend/`:

```powershell
npm.cmd run prisma:prepare
npm.cmd run prisma:test
npm.cmd run build
```

`prisma:prepare` runs the root `db:generate` script with npm lifecycle hooks
disabled, then uses the backend's TypeScript compiler and `tsconfig.prisma.json`.
It compiles `../generated/prisma/` to ESM JavaScript and declarations in
`backend/generated/prisma/`, rewriting relative `.ts` imports to `.js`.
Only that compiled output is cleaned. Existing source and output directories
are checked before generation; symbolic links/junctions, linked source children
and unexpected generated assets cause preparation to fail. Neither generated directory is
versioned. No `DATABASE_URL`, migration, seed or database connection is needed.

Generation or source-validation failure leaves any previously compiled client
untouched, but returns a failure and stops the build. Do not treat that retained
client as the result of a successful new build. Compilation failure removes
partial compiled output. Run preparation exclusively, without concurrent writes
to either generated directory; these checks are not a filesystem sandbox.

`build` prepares the client before compiling Nest. The compiled client remains
outside `dist/`, so Nest's output cleanup does not remove it. A future deployment
must include `generated/prisma/` alongside `dist/`, the backend package manifest
and its runtime dependencies. Future services must import the compiled `.js`
entry, not the root's generated TypeScript.

`prisma:test` covers preparation with temporary synthetic fixtures, imports the
real compiled client and checks its constructor with the real PostgreSQL adapter
in separate Node processes. Socket connections are blocked; no `$connect` or
query is executed. Run preparation before this test command.

### Prisma runtime integration

`AppModule` imports a non-global `PrismaModule`, which exports `PrismaService`.
A replaceable `PRISMA_CLIENT` factory constructs the compiled client with
`PrismaPg` and the explicit SQL schema `app`. The service owns the connection
lifecycle; it does not expose domain CRUD or a public raw client. Future writes
must use the authorized SQL functions documented in [the database guide](../prisma/README.md),
not direct Prisma mutations of versioned entities.

At runtime, supply `DATABASE_URL` through the process environment. This module
does not load `.env` or import the root's `prisma.config.ts`. The URL must specify
a PostgreSQL host, port, database, nonempty password and the user
`detector_runtime`. Only the optional query parameter `schema=app` is accepted;
other parameters and duplicates are rejected. The factory passes explicit
connection fields to the adapter, with a fixed `search_path=app,pg_catalog`, so
URL parameters and `PGOPTIONS` cannot replace the intended role or search path.
Errors do not include the URL, password or original driver error.

This checks the intended configuration, not the role's actual grants or the
database identity. Those checks belong to explicitly controlled connections to the synthetic
database; startup alone cannot replace them. TLS deployment configuration is outside
this initial increment; URL-based TLS options are not currently accepted.
The provider does not set `ssl`, so `pg` inherits `PGSSLMODE` (or its default of
no TLS). This includes the insecure `no-verify` mode if supplied externally.
An explicit TLS/certificate policy is required before nonlocal deployment;
the current URL validation does not establish that transport guarantee.

`onModuleInit` awaits `$connect`; `onModuleDestroy` awaits `$disconnect`.
Failed startup attempts cleanup without retrying, and bootstrap enables Nest
shutdown hooks. If HTTP listening fails, bootstrap awaits application cleanup;
a cleanup failure does not replace the original startup error. In this adapter
version, `$connect` initializes a lazy pool;
successful startup alone does not prove PostgreSQL connectivity or permissions.
Starting the application enables its real database lifecycle, so do not use
`start` as an offline verification. No migration or seed is run during bootstrap.

Unit tests replace the adapter/client or the provider and block sockets; E2E
replaces the provider before initialization and blocks real adapter construction.
They need no real `DATABASE_URL`. Preparation, build and the validations for
this increment do not start the real application or connect to PostgreSQL.

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

### Controlled PostgreSQL validation — Stage 0

Stage 0 prepares the connected test harness and verifies its protections offline.
It does not validate a live database. Ordinary `test`, `test:e2e`, `prisma:test`
and the offline CI do not collect `*.integration.test.ts`. The new guard tests
run as unit tests, with synthetic configuration, mocked drivers/processes and
blocked sockets. To run only those offline checks:

```powershell
npm.cmd run test:connected:offline
```

The separate `test:runtime:read` command is reserved for a later, explicitly
approved connection. Do not run it as an offline check. Its runner validates
configuration before launching Vitest; the connected configuration and harness
check it again before constructing the existing `AppModule`/`PrismaModule`.
There is no fallback to `DATABASE_URL`, `.env`, an owner role or a default target.
The internal runner marker prevents accidental direct invocation; it is not an
authorization token or a sandbox against deliberately modified test code.

Required environment settings for that later stage are:

| Setting | Requirement |
|---|---|
| `DB_TEST_CONFIRM` | `synthetic-only` |
| `DB_TEST_HOST` | Literal loopback: `127.0.0.1` or `[::1]`; no DNS/remote host |
| `DB_TEST_PORT` | Explicit port, 1–65535 |
| `DB_TEST_DATABASE` | Exclusive, administrator-confirmed synthetic database; `synthetic_` prefix, at most 63 characters |
| `DB_TEST_RUNTIME` | Exactly `detector_runtime` |
| `DB_TEST_RUNTIME_URL` | Matching PostgreSQL URL, nonempty password, no query parameters or fragment |
| `DB_TEST_TLS` | Explicit `local-plaintext` acknowledgement, for this loopback-only profile |
| `DB_TEST_OPERATION` | `identity-read-only` for identity; `catalog-read-only` for the separate Stage 2 inspection |

The prefix and flags validate intent, not the actual contents or ownership of a
database. Confirm the target and the local transport policy with its administrator
before Stage 1. Verified TLS/remote targets are not supported by this harness;
they require a separately reviewed configuration. Ambient `PG*`, database URLs,
owner credentials, debug/preload settings and CI execution are refused. The
runner forwards only the required target and a small OS environment allowlist.
Secrets are never command-line arguments. Do not print or commit them.

The prepared identity test uses the real Nest provider, without overriding it,
inside a read-only transaction. It checks `session_user`, `current_user`, database,
server address/port, PostgreSQL 18, `search_path`, schema USAGE/CREATE, role flags
and transport. It does not claim to validate the full table/column/function ACL,
ownership or membership graph. The separate Stage 2 inspection below covers
those contracts before any fixture or write. No HTTP server or endpoint is started.

Only one harness invocation/worker is allowed at a time, without retries.
The runtime provider's pool settings are unchanged (the installed `pg` default
allows ten clients); this read-only test requests one transaction and does not
exercise pool capacity. Prisma's acquisition `maxWait` is set to 3 seconds and
transaction timeout to 10 seconds; server statements are limited to 5 seconds
and locks to 2 seconds. Cleanup has a
3-second deadline. A separate 45-second process deadline also bounds lazy
connection/startup failures: Vitest uses a single thread worker, so terminating
its owned Node process terminates that worker. `SIGINT`/`SIGTERM` use the same
failure/termination path. Confirmation has a further 5-second
limit; if the OS does not confirm termination, the runner detaches only its own
child, fails and requests manual inspection. It cannot guarantee OS-level cleanup
in that case. A timeout/failed termination is failure, never proof of graceful
cleanup or rollback. A cleanup failure prevents
reuse of the harness in that process. Node/Nest errors are sanitized, and the
runner does not forward raw child output containing potential driver details.

`test:runtime:contracts` and `test:runtime:concurrency` are separate reserved
entry points that fail before spawning a process. They are not passing placeholder
tests. Future cases belong respectively in `test/connected/sql-contracts/` and
`test/connected/concurrency/`, with `*.integration.test.ts` names, after separate
review/authorization. Writes must use the SQL functions in the database guide;
no direct CRUD, seed, grants or fixture creation is introduced here.

Stage A restores the SQLSTATE helper and its offline tests alongside the declarative
eight-function map in `test/connected/transaction-contracts.ts`. This map records
ordered parameters/defaults, effects, targeted rejections and migration evidence;
it does not execute functions or enable SQL-contract/concurrency suites. Offline
tests compare it with the pinned migration and simulate errors, not database behavior.
The helper accepts `22023` and `25001` where the SQL contract requires them.
The required behavior includes exact PostgreSQL
codes and the installed Prisma adapter's structured error shape. It refuses syntax errors,
aborted-transaction errors and unexpected success as evidence of a legitimate
rejection. Each future negative case uses its own savepoint, forces deferred
constraints and rolls back/releases the savepoint before the next case. Propagate
cleanup failures to the outer transaction. Actual Prisma error mapping, privileges,
SQL invariants, concurrency and cleanup on a real server remain unverified by
Stage 0. The legacy root `db:test` suite connects and can persist synthetic
fixtures; it is not part of this offline workflow.

### Controlled PostgreSQL validation — Stage 2

`test:runtime:catalog` selects `catalog-permissions/*.integration.test.ts` with
`DB_TEST_OPERATION=catalog-read-only`. A mismatched operation/suite is refused
before spawning or constructing the adapter. Ordinary tests, E2E and offline CI
still exclude these connected files. No database access is needed to run the
new `*.spec.ts` tests: they use artificial catalog projections and block sockets.

The inspection reuses the Nest/Prisma lifecycle, identity checks and existing
timeouts. In one `READ COMMITTED`, `READ ONLY` transaction, identity is verified
before eight fixed catalog SELECTs. No business records or `app` functions are
executed. The eight authorized function signatures must be executable; helpers,
overloads, grant options, ownership and role membership/SET paths must not grant
extra runtime powers. Direct table/column writes, schema creation and the ability
to set `session_replication_role` are rejected. The session must use `origin`.
Table SELECT access is not required across all eleven tables: this catalog-only
inspection does not invent a blanket business-read grant. Database TEMP access
is not prohibited by the migration; it is not treated as permission to write
application tables or create fixtures here.

The reviewed migration is read as text and pinned by its SHA-256 after LF
normalization. It is never applied. The comparison covers eleven tables and their
columns/defaults, 26 functions (eight authorized entry points), 32 foreign keys,
13 CHECKs, 52 indexes including PKs, and 30 user triggers. It includes deferred
composite FKs, internal FK triggers, PG18 NOT NULL validation, partial uniqueness,
function arguments/results/defaults/bodies, SECURITY DEFINER and search_path.
Only known CHECK/default deparser equivalents are normalized; unsupported syntax
fails closed. A migration change requires reviewing this test contract explicitly.
The optional Prisma migration bookkeeping table is excluded from the domain
manifest, but its ownership and prohibited runtime privileges are still checked.

Diagnostics remain fixed codes: `CATALOG_ROLES`, `CATALOG_RELATIONS`,
`CATALOG_FUNCTIONS`, `CATALOG_COLUMNS`, `CATALOG_CONSTRAINTS`, `CATALOG_INDEXES`,
`CATALOG_TRIGGERS` and `CATALOG_DEFAULT_ACL`. They identify the inspection that
failed, not a disclosed object/value. Valid boolean default-ACL projections now
distinguish `CATALOG_DEFAULT_ACL_FUNCTIONS`, `CATALOG_DEFAULT_ACL_TABLES` and
`CATALOG_DEFAULT_ACL_BOTH`; malformed projections use `CATALOG_RESULT_SHAPE`.
`CATALOG_DEFAULT_ACL` remains the query-stage code. Query errors also use the existing
`TX_ERROR_*` categories; a syntax or access error is never accepted as a successful
permission rejection. No rows, SQL bodies, URLs, credentials or driver messages
are printed. Failure stops subsequent inspections and requests bounded cleanup.

**Known default-privilege caveat:** the migration revokes PUBLIC EXECUTE from
existing functions. Its per-schema default REVOKE alone cannot remove PostgreSQL's
global default PUBLIC EXECUTE for future functions. The final inspection combines
the owner's global defaults (or built-in fallback) with schema defaults, including
future table privileges. `CATALOG_DEFAULT_ACL` can therefore refuse a database
whose current eight entry points are otherwise correct. This is a separate
future-object risk, not evidence that existing routines are currently public.
Any owner-level default-ACL correction needs a separate administrative review
and explicit authorization; do not change the migration or weaken the check to
obtain a pass. See [PostgreSQL 18 ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/18/sql-alterdefaultprivileges.html).

Default privileges belong to the role actually creating the object, not to its
inherited roles. The migration requires its effective role to own `app`, but this
does not establish the identity of future creators or rule out later ownership
changes. A separate administrative review must confirm each creator, inspect
global and schema grants, and assess the impact on other schemas in the same
database before proposing a global REVOKE. Schema grants may need separate
revocation. Existing-function ACLs remain a separate concern. The all-true offline
fixture represents hardened defaults; it does not certify the migration alone.

Offline mocks and static review do not prove server permissions, SQL execution
or the server's exact deparser representation. The runtime catalog also cannot
certify the identity/trust of the administrative owner, future objects created
by other roles, privileges outside this application's scope, or concurrent DDL.
Plan the future inspection without concurrent grants/DDL. If catalog access is
denied, record the sanitized failure and request a separate administrator's
read-only inspection; never use administrative credentials in this harness.
Function behavior, rejection SQLSTATEs and concurrency still need their separate,
future write-test stages. Metadata inspection does not prove those behaviors.

Future procedure, **only after separate authorization**:

1. Confirm the exclusive synthetic database, PostgreSQL 18, literal loopback,
   runtime role and local-plaintext policy. Confirm no concurrent DDL/grants.
2. Supply the existing required `DB_TEST_*` settings through the secure process
   environment, including its matching runtime URL; do not print credentials,
   store them in files or pass them as command-line arguments. Remove conflicting
   settings according to the gate above. Do not set the internal runner marker.
3. In `backend/`, select and run only the catalog inspection:

   ```powershell
   $env:DB_TEST_OPERATION = 'catalog-read-only'
   npm.cmd run test:runtime:catalog
   ```

4. Require exit code zero and the runner's completion message. A failure or
   timeout is not partial approval; preserve only sanitized diagnostics for
   review. Do not retry automatically, grant privileges, alter objects or advance
   to contracts/concurrency tests. Clear the temporary credential environment.

#### Safe connected-test diagnostics

The runner reports fixed categories instead of forwarding Vitest/driver output.
Configuration failures distinguish `CONFIG_MISSING`, `CONFIG_CONFLICT`,
`CONFIG_TARGET` and `CONFIG_URL`. Child failures identify module import/compilation,
initialization, transaction boundaries/setup, identity query/validation and cleanup.
For example, `IDENTITY_SCHEMA` means a schema check failed; it does not print the
returned value. A primary failure and a cleanup failure are reported separately.

`TRANSACTION_START` is the last boundary before the interactive callback, not proof
of an acquisition failure. With Prisma 7.10 / adapter-pg, `$connect()` initializes
the adapter/pool without necessarily opening a physical connection. The first
`$transaction` then acquires a connection, sends `BEGIN` and sets the isolation
level before invoking the callback. The public API does not expose separate
hooks for these three operations; the harness does not patch driver internals.

| Diagnostic stage | What has been reached |
| --- | --- |
| `TRANSACTION_START` | `$transaction` requested; callback not yet entered. Acquisition, `BEGIN`, isolation setup or a client-side startup failure remain possible. |
| `TRANSACTION_CALLBACK` | Interactive callback entered. No harness SQL has run yet. |
| `READ_ONLY_SETUP` | Awaiting `SET TRANSACTION READ ONLY`. |
| `SESSION_TIMEOUT_SETUP` | Applying the three existing local SQL timeouts. |
| `IDENTITY_QUERY` | Awaiting the identity query and its decoding. |
| `TRANSACTION_FINISH` | Callback completed; awaiting transaction completion/release. |
| `TRANSACTION_RESOLVED` | `$transaction` resolved; identity validation and module cleanup still follow. |

A transaction rejection also reports an allowlisted `TX_ERROR_*` category from
structured Prisma/adapter fields. This is separate from the stage. For example,
`TX_ERROR_API` maps Prisma `P2028`, which covers multiple transaction API failures
and is **not proof of a startup timeout**. `TX_ERROR_UNREACHABLE`,
`TX_ERROR_AUTHENTICATION`, `TX_ERROR_CONNECTION_CLOSED` and `TX_ERROR_CONNECTION_LIMIT`
are emitted only when the structured code/kind supports them. PostgreSQL `57014`
maps to `TX_ERROR_CANCELLED` (not necessarily a timeout); `55P03` maps to
`TX_ERROR_LOCK_UNAVAILABLE` (also possible with NOWAIT), `25006` to
`TX_ERROR_READ_ONLY`, and `42601` to `TX_ERROR_SQL_SYNTAX`. Unknown errors remain
`TX_ERROR_UNKNOWN`; their messages are never used to guess a cause. The classifier
reads only own data properties, without invoking getters or copying error text.

A local validator refusal also rejects the transaction promise. The harness
recognizes its own diagnostic errors by object identity and does not classify
them a second time as `TX_ERROR_UNKNOWN`. External errors, including ones with a
forged diagnostic field, still receive the bounded transaction classification.
This distinction does not certify rollback or cleanup; cleanup failures continue
to be reported separately and prevent reuse of the harness.

Limits remain unchanged: `maxWait=3000ms` covers adapter transaction startup
(acquisition plus `BEGIN`/isolation), and `timeout=10000ms` covers the running
interactive transaction. SQL statement/lock/idle-in-transaction limits are
5s/2s/5s and take effect only after their `SET LOCAL` succeeds. They do not protect
acquisition or `BEGIN`. The provider leaves pg's pool defaults unchanged
(maximum 10 clients, 10s idle timeout, no explicit acquisition/connection timeout).
The module cleanup bound is 3s, the Vitest test budget is 15s and the runner bound
is 45s, followed by up to 5s to confirm forced termination. These are nested
limits: 3s startup + 10s transaction + 3s cleanup already exceeds the test budget,
before module initialization. They are not additive allowances or proof of the
cause of a particular failure, and were not increased to mask this incident.

An expired `maxWait` does not prove pg stopped acquiring a connection. Offline
fixtures cover late acquisition followed by Prisma's rollback/release, as well
as acquisition, `BEGIN`, isolation, read-only setup, query and commit failures.
They use the real client/adapter with simulated pg I/O and blocked sockets.
These tests do not establish what occurred in a real failed attempt or certify
its cleanup. The harness still refuses reuse after an observed cleanup failure.

Endpoint failures distinguish `IDENTITY_ADDRESS_TYPE` / `IDENTITY_PORT_TYPE`
(unexpected JavaScript type, including null) from `IDENTITY_ADDRESS_VALUE` /
`IDENTITY_PORT_VALUE` (a value that does not exactly match the approved target).
The query uses `pg_catalog.host(inet_server_addr())`: PostgreSQL's explicit
`inet::text` cast includes a netmask, whereas `host(inet)` returns the address
alone ([PostgreSQL 18 reference](https://www.postgresql.org/docs/18/functions-net.html)).
No returned value is printed or coerced; masked addresses, numeric strings,
different addresses and different ports remain rejected.

Only exact, allowlisted `DB_TEST_DIAGNOSTIC_V1` frames cross the stderr boundary;
raw text, URLs, passwords, stack traces and malformed/oversized lines are discarded.
`CHILD_BOOTSTRAP` means the process failed before emitting a recognized diagnostic,
not proof of a particular loader error. Timeouts/signals include the last known
safe stage when available. `CHILD_TERMINATION_UNCONFIRMED` still requires manual
inspection; it is not proof that resources closed.

These categories locate a failure but do not certify its underlying cause or
authorize another connection. After a failed controlled run, share only the fixed
codes, review the indicated stage and obtain authorization before retrying. Do not
enable raw driver/debug output, relax identity checks or use an owner credential.

### P4.7A — testes transacionais preparados, execução separada

`npm.cmd run test:runtime:p4` seleciona exclusivamente
`test/connected/p4-purchases/*.integration.test.ts`. Os testes convencionais,
E2E e CI offline não coletam esse arquivo. Os comandos genéricos
`test:runtime:contracts` e `test:runtime:concurrency` continuam bloqueados.
Esta preparação não comprova execução no PostgreSQL: exige autorização separada.

A suíte reutiliza o NestJS/PrismaService e o mesmo pool. Antes de escrever,
confere identidade, PostgreSQL 18, schema, catálogo estrutural/ACLs e corpos das
funções contra as duas migrations fixadas. As migrations e o provisionamento P4.6
precisam estar concluídos; o executor não os aplica. Usa somente `detector_runtime`,
`127.0.0.1:5432`, `synthetic_detector_anomalias_compras_test`, transporte explícito
`local-plaintext`. Recusa outros destinos, credenciais administrativas, variáveis
`P4_PROVISION_*`, configurações conflitantes e execução em CI.

Manifesto fixo (`p4-purchase/1.0`, origem `manual`, namespace `p4-manual/1.0`,
data comercial **2026-11-16**, moeda **BRL**):

| Chave UUID de idempotência | Fornecedor / produto / departamento | Quantidade × preço | Prazo | Resultado esperado |
|---|---|---|---|---|
| `47000001-0000-4000-8000-000000000001` | `sup-obra` / `prod-cimento` / `dep-obras` | 2 × 48,50 = 97,00 | 30 dias | Uma linha persistente; repetição idêntica e conflito de conteúdo |
| `47000002-0000-4000-8000-000000000002` | `sup-base` / `prod-tijolo` / `dep-almoxarifado` | 100 × 1,26 = 126,00 | 15 dias | Duas requisições simultâneas, uma linha persistente |
| `47000003-0000-4000-8000-000000000003` | `sup-estrutura` / `prod-argamassa` / `dep-manutencao` | 1 × 23,90 = 23,90 | À vista | Tentativa revertida, sem registro persistente |

Os UUIDs internos são gerados pelo banco; não são os UUIDs de idempotência.
Todas as compras permanecem com análise `unavailable`, sem inferência V2.
A primeira tentativa inválida usa quantidade zero e deve ser recusada pelo contrato.
O teste de rollback transacional usa o terceiro conteúdo válido, força as constraints
diferidas e provoca `22023` com `p4_v1_history(0,NULL,NULL)` antes do commit.
Confere ausência de identidade/recibo/origem órfã por meio dos leitores autorizados.
As onze verificações de acesso direto usam `SELECT 1 ... LIMIT 0`, cada uma em
transação somente leitura independente, exigindo precisamente `42501`.
`42601`, `25P02`, tabela ausente ou sucesso inesperado são falhas da suíte.

São necessárias as permissões já previstas: USAGE em `app`, EXECUTE em
`register_source_identity`, `observe_source`, `write_purchase_order_line`,
`resolve_source_identity` e nos quatro leitores `p4_v1_*` públicos. O catálogo
confere também as demais funções originalmente autorizadas, sem executá-las.
Não há SELECT/DML direto, acesso ao helper privado, credencial de migrador,
provisionamento, migration, snapshot novo ou limpeza por DELETE/TRUNCATE.
As verificações de versão/origem/auditoria dependem das invariantes dos leitores
e de seus corpos verificados. Uma contagem independente das linhas de auditoria
exige inspeção administrativa somente leitura separada, fora deste harness.

O rendezvous da concorrência espera no máximo 1,5 s por duas transações que já
observaram a chave ausente. Preserva os limites existentes: maxWait 2 s,
transação 10 s, statement 5 s e lock 2 s. A inspeção inicial conserva seus
limites próprios. O caso P4 possui orçamento total de teste de 30 s; o processo
mantém 45 s mais até 5 s para confirmar término forçado, e fechamento Nest de 3 s.
Esses limites não provam rollback em uma interrupção abrupta.

**Execução futura, somente após autorização para este manifesto:** em `backend/`,
execute o build offline. Em uma sessão PowerShell limpa, forneça
`DB_TEST_RUNTIME_URL` por um meio seguro, sem imprimir/gravar credenciais. A URL
deve identificar exatamente o endpoint, banco e `detector_runtime` acima, com
senha, sem parâmetros de query. Não use `DATABASE_URL` ou `P4_PROVISION_URL`.

```powershell
npm.cmd run build
$env:DB_TEST_CONFIRM = 'synthetic-only'
$env:DB_TEST_HOST = '127.0.0.1'
$env:DB_TEST_PORT = '5432'
$env:DB_TEST_DATABASE = 'synthetic_detector_anomalias_compras_test'
$env:DB_TEST_RUNTIME = 'detector_runtime'
$env:DB_TEST_TLS = 'local-plaintext'
$env:DB_TEST_OPERATION = 'p4-purchases-write'
$env:DB_TEST_WRITE_CONFIRM = 'p4-purchases/1.0:two-persistent-lines'
if (-not $env:DB_TEST_RUNTIME_URL) { throw 'Credencial runtime não configurada' }
try {
  npm.cmd run test:runtime:p4
  $p4Exit = $LASTEXITCODE
} finally {
  'DB_TEST_CONFIRM','DB_TEST_HOST','DB_TEST_PORT','DB_TEST_DATABASE',
  'DB_TEST_RUNTIME','DB_TEST_TLS','DB_TEST_OPERATION','DB_TEST_WRITE_CONFIRM',
  'DB_TEST_RUNTIME_URL' | ForEach-Object { Remove-Item "Env:$_" -ErrorAction SilentlyContinue }
}
"Código de saída: $p4Exit"
```

Esperado: código 0 e conclusão dos checks; erros usam códigos fixos `P4_*` e os
diagnósticos existentes, sem mensagens de driver ou dados dos recibos. Não repetir
automaticamente: quaisquer chaves do manifesto já presentes causam
`P4_FIXTURE_EXISTS` antes das escritas. Mesmo uma execução parcialmente falha pode
ter confirmado uma compra anterior. Não trocar UUIDs, excluir evidências ou presumir
limpeza; obter inspeção/autorização antes de outra tentativa. Em sucesso ficam
duas linhas, suas revisões iniciais, origens, mapeamentos e auditoria. O histórico
é percorrido em páginas unitárias, com limite de 100 páginas; não pressupõe banco
vazio nem deve ser executado junto com outros escritores.

### P4.8A — API local de compras persistentes

Inicialização separada: `npm.cmd run start:p4`, somente em
`http://127.0.0.1:3002`. Importa `PurchaseModule` e o PrismaModule existente,
sem outro pool. `main.ts`, `AppModule`, Invoice V1 e Procurement V2 permanecem
independentes. O formulário P4 em `3001` usa o proxy restrito descrito em P4.8B.
Não há autenticação humana ou inferência de compras manuais nesta API.

| Método e rota | Resultado |
|---|---|
| `GET /p4/catalog` | Catálogo sintético controlado: fornecedores, departamentos e produtos; moeda BRL |
| `POST /p4/purchases` | Contrato `p4-purchase/1.0`; 201 na criação, 200 na repetição idêntica, 409 no conflito |
| `GET /p4/purchases/by-key/:key` | Compra pela chave UUID v4 de idempotência, sem criar registros |
| `GET /p4/purchases/:id` | Compra por UUID interno |
| `GET /p4/purchases?limit=20` | Histórico persistente; limite entre 1 e 100 |

Para a página seguinte, enviar **juntos** `after_recorded_at` e `after_id` com
os valores de `next_cursor`, preservando timestamp e UUID. A ordenação é por
registro decrescente, com desempate por UUID; não há snapshot entre páginas.
Os leitores e escritores SQL existentes são reutilizados, sem SELECT direto.

O POST aceita somente JSON UTF-8 sem compressão, até 4 KiB, sem query parameters,
e exige `X-P4-Local: p4-purchase/1.0`. A chave permanece no campo
`idempotency_key` do corpo; não há segunda chave HTTP independente. Exemplo
estrutural de corpo (substituir a chave por um UUID v4 autorizado antes de usar):

```json
{
  "contract": "p4-purchase/1.0",
  "origin": "manual",
  "idempotency_key": "<UUID v4 da submissão>",
  "purchase": {
    "supplier_id": "sup-obra",
    "product_id": "prod-cimento",
    "department_id": "dep-obras",
    "quantity": 3,
    "unit_price": "0.10",
    "currency": "BRL",
    "purchase_date": "2026-11-03",
    "payment_days": 30
  }
}
```

O total é calculado pelo contrato existente com centavos inteiros: neste exemplo,
`"0.30"`. Preço/total permanecem strings decimais; não enviar total, identidade
técnica, score ou análise no corpo. Datas retroativas válidas são aceitas; futuras
são recusadas segundo America/Sao_Paulo. `recorded_at` vem da revisão no banco.

As respostas possuem `contract` e `purchase`, ou `items`/`next_cursor` no histórico.
O POST inclui `outcome: created|replay`. O recibo público contém ID interno,
chave de idempotência, data de registro, revisão, dados comerciais e `analysis`:
`unavailable`, motivo `manual_source_incompatible_with_procurement_v2` e explicação.
Não divulga UUIDs internos de origem/versão, hashes de armazenamento ou usuário
técnico. Erros usam `{contract,error:{code,message}}`; entrada inválida retorna
400, restrição local 403, ausência 404, conflito 409, corpo excessivo 413, mídia
inválida 415, falha interna/integridade 500 e indisponibilidade 503. Nenhum erro
retorna SQL, mensagens do driver, caminhos, senhas ou stacks. Falha/timeout de POST
não comprova ausência de commit: consultar a **mesma chave** antes de repetir.

**Antes da primeira execução conectada da API atual:** confirmar as três migrations,
provisionamento P4.6, identidade/permissões runtime e ausência de outro processo
ocupando `3002`. A inicialização conecta ao banco; não faz migrations, seed nem
cadastro automático. Após autorização, em sessão PowerShell limpa, fornecer
`DATABASE_URL` por meio seguro, exclusivamente para `detector_runtime` em
`127.0.0.1:5432/synthetic_detector_anomalias_compras_test`, com senha, sem parâmetros
de query ou fragmento. Não usar credenciais de migrador, `DB_TEST_*`, `PG*` ou
`P4_PROVISION_*`; configurações conflitantes, debug/preload e CI são recusados.

```powershell
# Em backend/, build offline. Não inicia servidor nem conecta ao banco.
npm.cmd run build
# Somente após autorização para iniciar a API conectada:
$env:P4_API_CONFIRM = 'local-synthetic-p4/1.0'
$env:P4_API_TLS = 'local-plaintext'
npm.cmd run start:p4
```

O bind e a validação de host/peer são fixos; `PORT` não muda o endereço. Não há
CORS. `Origin` deve estar ausente (cliente local) ou ser `http://127.0.0.1:3002`;
chamadas de outras páginas e headers de proxy são recusados. O header público
`X-P4-Local` é proteção contra requisições de navegador entre origens, **não
autenticação**. Outros processos/usuários com acesso ao computador não são
isolados por essa proteção. Não publicar esta API por proxy/túnel.

Primeiro validar somente GET do catálogo e histórico, depois as buscas dos
registros P4.7 existentes por ID e chave. Um POST com nova chave exige autorização
específica; conferir criação, repetição, conflito e ausência de score. Não executar
novamente a suíte P4.7 com suas chaves já persistidas. Encerrar o servidor com
Ctrl+C e remover `DATABASE_URL`, `P4_API_CONFIRM` e `P4_API_TLS` da sessão. Os testes
`purchases.e2e-spec.ts` usam o repositório real com Prisma simulado; não atestam
uma nova execução conectada do HTTP contra PostgreSQL.

### P4.8B — formulário e histórico pela mesma origem

Após `npm.cmd run build`, inicie o demonstrador com `npm.cmd run start:demo` e
abra `http://127.0.0.1:3001/`. A API P4 deve estar iniciada separadamente em
`127.0.0.1:3002`, conforme P4.8A; o demonstrador não carrega Prisma nem recebe
credenciais. Identifique processos existentes antes de iniciar outra instância.

O navegador usa `/demo/p4/catalog`, `/demo/p4/purchases` e as buscas por
ID/chave na mesma origem. O proxy aceita somente essas rotas, métodos e parâmetros,
valida loopback/Host/Origin e encaminha exclusivamente a `127.0.0.1:3002`, sem
cookies, autenticação, headers de encaminhamento, redirects ou retries. Usa prazo
total de 15 s, resposta máxima de 256 KiB e até oito requisições simultâneas. A API
continua sem CORS e com suas permissões originais. Não publicar nenhuma das portas
por túnel/proxy externo; estas proteções locais não autenticam uma pessoa.

O catálogo é consultado ao abrir a página; não há cadastro ou inferência automática.
Preencha, clique em **Conferir resumo** e, somente quando autorizado a gravar,
**Cadastrar compra**. O histórico é consultado explicitamente, em páginas de 20.
Cada envio preserva chave e payload no `sessionStorage` **antes** do POST. Em falha,
timeout ou resposta inválida, os campos ficam bloqueados; **Consultar mesma chave**
não grava e **Repetir mesmo envio** reutiliza os mesmos dados. Até um 404 após timeout
não comprova ausência de commit. Não feche a aba, limpe a sessão ou use outra aba
para contornar um resultado incerto. Recarregar recupera a pendência sem reenviá-la.
Conflitos de conteúdo exigem conferência manual, sem gerar outra chave automaticamente.

**Preparar outra compra** só é liberado após recibo confirmado. Sem armazenamento
de sessão utilizável, o cadastro é bloqueado. A data comercial aceita retroatividade
e rejeita futuro em America/Sao_Paulo; preço e total usam centavos exatos. A análise
permanece `unavailable`, por incompatibilidade científica com a V2. Os testes de
página/proxy usam dados e API simulados, sem acessar PostgreSQL ou executar Python.

### P4.9A — reprodução e recuperação local

Pré-requisitos: Node 24/npm 11, dependências dos dois lockfiles, PostgreSQL 18
local e banco sintético `synthetic_detector_anomalias_compras_test` em
`127.0.0.1:5432`, schema `app`. Em clone limpo, instalar na raiz e em `backend/`
com `npm.cmd ci --ignore-scripts --no-fund --no-audit`.
O P4 não depende de Python, CSV ou artefatos ML para cadastrar/consultar compras.
Os demonstradores de inferência continuam exigindo seus artefatos próprios.

As três migrations e o provisionamento explícito do catálogo precisam estar concluídos: BRL,
usuário técnico, três fornecedores, três departamentos e seis mapeamentos
canônicos. Reutilizar os procedimentos revisados deste guia e do [banco](../prisma/README.md),
com autorização própria; iniciar a aplicação nunca aplica migration ou provisiona.
O responsável informou a validação real de P4.7/P4.8, inclusive 201/200/409 e
cadastro pelo navegador. A revisão P4.9A executa somente verificações offline;
não certifica novamente permissões efetivas ou o estado de outra instância.

**Instalação nova — ordem obrigatória (P4.15):**

1. Instalar dependências dos lockfiles, sem credenciais: na raiz, executar
   `npm.cmd ci --ignore-scripts --no-fund --no-audit`; em `backend/`, repetir.
2. Ainda em `backend/`, executar `npm.cmd run build`. O comando prepara o Prisma
   Client e compila o NestJS offline; não conecta, aplica migrations ou provisiona.
3. Em etapa administrativa autorizada, preparar o banco exclusivo
   `synthetic_detector_anomalias_compras_test` em `127.0.0.1:5432`, PostgreSQL 18,
   e os papéis `detector_migrator` e `detector_runtime`. Conferir ownership,
   privilégios padrão e grants mínimos conforme o [guia SQL](../prisma/README.md#antes-de-qualquer-conexão).
   Não recriar bancos existentes nem conceder SELECT direto ou EXECUTE global.
4. Na raiz, em sessão dedicada e após autorização para migrations, fornecer
   `DATABASE_URL` de `detector_migrator` por meio seguro, com o banco acima e
   `?schema=app`. Executar `npm.cmd exec -- prisma migrate status`, conferir o alvo,
   e então `npm.cmd exec -- prisma migrate deploy`. Interromper em erro; conferir
   novamente o status, checksums, 13 tabelas de domínio e permissões. As três são
   `20261020000100_first_increment`, `20261116000100_p4_read_interfaces` e
   `20261119000100_p4_comparability`. Não usar `db push` ou `migrate reset`.
5. Em outra sessão limpa, após autorização específica, fornecer
   `P4_PROVISION_URL` do migrador para o mesmo banco, **sem query string**.
   Em `backend/`, usar o novo perfil explícito:

   ```powershell
   $env:P4_PROVISION_PROFILE = 'p4-api-comparability-v1'
   $env:P4_PROVISION_CONFIRM = 'synthetic-p4-api-comparability-catalog/1.0'
   $env:P4_PROVISION_TLS = 'local-plaintext'
   node dist/purchases/purchase-provision-cli.js --execute-synthetic-p4
   if ($LASTEXITCODE -ne 0) { throw 'Provisionamento não confirmado; inspecione antes de repetir.' }
   ```

   Esse perfil exige as três migrations, 13 tabelas, 41 funções e a allowlist
   exata de 14 interfaces runtime. Não aplica migrations, modifica permissões
   ou cria compras. Conferir o resultado e os mapeamentos; remover as quatro
   variáveis `P4_PROVISION_*` ao encerrar. Não repetir automaticamente em falha
   ou resultado incerto. Os perfis antigos continuam restritos aos seus alvos;
   `p4-v1` não serve para uma instalação atual com três migrations.
6. Iniciar a API em uma sessão exclusiva, usando `DATABASE_URL` de
   `detector_runtime` para o mesmo banco, sem query string, e
   `P4_API_CONFIRM=local-synthetic-p4/1.0`, `P4_API_TLS=local-plaintext`;
   em `backend/`, executar `npm.cmd run start:p4` (porta 3002). Em outro terminal,
   sem credenciais, executar `npm.cmd run start:demo` (porta 3001).
   A aplicação não aplica migrations nem altera automaticamente o schema.

Nunca compartilhar URLs com senha, colocar credenciais nos exemplos publicados
ou iniciar a aplicação com o papel migrador. Para operação e recuperação:

1. Identificar os listeners de 3001/3002 (`Get-NetTCPConnection -State Listen`)
   e seus processos (`Get-Process -Id <PID>`), sem exibir argumentos/credenciais.
   Não encerrar processos desconhecidos. Para atualizar assets/código, encerrar
   a própria sessão do demonstrador com Ctrl+C antes do build e reiniciá-la.
2. Na sessão exclusiva da API, fornecer `DATABASE_URL` por meio seguro para
   `detector_runtime`, com alvo exato e sem query; definir `P4_API_CONFIRM` e
   `P4_API_TLS` como em P4.8A, então `npm.cmd run start:p4`. Não usar migrador
   na aplicação nem colocar credenciais em arquivos publicados ou comandos compartilhados.
3. Em outro terminal, sem credenciais de banco, executar `npm.cmd run start:demo`
   e abrir **http://127.0.0.1:3001/** (não `localhost`). Conferir catálogo e
   histórico antes de autorizar um novo cadastro. O proxy não inicia a API.
4. Após confirmar uma compra, conferir UUID, valor, chave e histórico. O botão
   permanece desabilitado para aquela submissão; **Preparar outra compra** inicia
   uma nova. Idempotência não é detecção de duplicidade comercial: duas chaves
   diferentes podem cadastrar duas operações com valores idênticos.
5. Em timeout, rede indisponível ou erro, preservar aba/chave/payload. Consultar
   a mesma chave após restabelecer a API; repetir apenas o envio original por
   ação explícita. Não interpretar 404 como prova de rollback, nem trocar a chave
   para contornar 409. Um conflito/inconsistência exige conferência manual.
6. Antes de fechar a aba, resolver pendências e guardar a chave se necessário:
   `sessionStorage` sobrevive ao recarregamento, mas não garante recuperação após
   fechar a aba, limpar dados ou trocar de navegador. A consulta por chave da API
   permite recuperar um recibo conhecido sem criar outra compra.
7. Para encerrar, concluir/reconciliar requisições pendentes e usar Ctrl+C nos
   terminais próprios. A API desconecta o Prisma; o demo cancela seus requests
   pendentes, o que **não prova rollback** no servidor. Remover as variáveis
   `DATABASE_URL`, `P4_API_CONFIRM` e `P4_API_TLS` da sessão da API.

Limites: uma origem sintética, catálogo fixo, sem autenticação humana, edição,
exclusão ou análise por IA de compras manuais. Histórico usa revisão 1, cursor
por registro/UUID e não fornece snapshot entre páginas; atualizar para ver novas
compras. A interface consulta 20 itens por página. O proxy aceita JSON até 1 KiB
(a API direta, 4 KiB) e sanitiza inclusive erros do parser antes do controller.
O transporte sem TLS é exclusivo do loopback; não expor por rede, túnel ou CORS.

### Offline CI

[Backend Quality (offline)](../.github/workflows/backend-quality.yml) runs on
pushes, pull requests and manual dispatches, independently of the existing
Python `Quality` workflow. It uses Windows 2025, Node 24.20.0 and npm 11.14.0.

Both root and backend dependencies are installed with `npm ci --ignore-scripts`
from their lockfiles. Lifecycle hooks stay disabled throughout the job; optional
native packages remain enabled. The cache contains npm downloads, not
`node_modules` or generated clients.

After dependency checks and the root's static database contracts/schema
validation, the job builds the client and NestJS before running unit tests,
isolated E2E tests, `prisma:test`, lint (including `scripts/`) and a no-emit
TypeScript check including tests. It also rejects changes to versioned files
or newly generated files that are not ignored.

No PostgreSQL service, database credentials, migration, seed, academic dataset
or ML evaluation is used. Downloads of Node/npm, packages and Prisma engine
binaries still require network access: offline here means independent of the
database and business data, not an air-gapped runner. E2E uses local HTTP with
the database provider replaced.

A clean checkout needs all integration sources/configuration and both updated
lockfiles committed together with this workflow; ignored generated clients
must not be committed. Local validation is not evidence of a successful
GitHub Actions run. After publication, inspect the real run before requiring
its check in branch protection.

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

</details>
