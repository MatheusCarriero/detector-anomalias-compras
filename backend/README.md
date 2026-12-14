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

## Histórico preservado

Os contratos, decisões e procedimentos das etapas anteriores estão no [arquivo histórico](../docs/archive/backend-history.md). Consulte esse material somente no contexto da etapa registrada; as instruções vigentes estão acima.
