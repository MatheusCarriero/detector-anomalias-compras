# Procurement V2 — dados, features e evidências experimentais

Base documental: conclusão funcional de 02/12/2026, commit `68ebce18636a5be5796f782a9a1d0406f9d930b0`. Esta revisão inspecionou código, metadados, hashes e resultados existentes; não executou treinamento, inferência, notebook ou reconstrução da calibração.

## Fonte e alcance

O dataset **procurement-spend** contém 47.128 linhas sintéticas, entre 01/01/2023 e 30/06/2026. A EDA registra 50 materiais, 106 fornecedores e 42 meses. A unidade monetária não é identificada: valores não devem receber símbolos de BRL, USD ou ZAR.

A procedência registrada no [notebook de EDA](../../ml/procurement_v2/notebooks/01_procurement_spend_eda.ipynb) é o repositório `dytcoke23/procurement-spend-analysis-dashboard`, commit `3799e2e921ce0d5631bd4555c40915747d543ada`, com gerador `scripts/generate_data.py` e licença MIT. Esses dados de procedência foram consultados nas evidências locais; a auditoria documental não repetiu a obtenção externa.

O gerador descrito na EDA incorpora inflação, sazonalidade, concentração de fornecedores, comportamentos distintos por unidade de negócio e compras próximas entre si. Portanto, encontrar esses padrões não constitui descoberta independente de irregularidades comerciais. Não há rótulos independentes de fraude, composição fiscal verificável ou prova de equivalência comercial com compras reais.

O CSV autorizado fica em `data/external/procurement_spend/purchase_orders.csv`, fora dos arquivos distribuídos pelo Git. A importação mantém as 16 colunas originais em `historical_line.original`. A identidade de consulta é composta pelo hash da fonte e número da linha; `po_id` isolado não identifica necessariamente uma linha. Linhas legítimas repetidas não são eliminadas por semelhança comercial.

Os registros novos da plataforma pertencem à mesma demonstração sintética, com catálogo e período controlados. **Não passam a integrar a população histórica utilizada pelo modelo.** O antigo P4 em BRL, Invoice V1 e o estudo Purchase Risk são populações e experimentos distintos.

## Preparação temporal

Fontes normativas: [features.py](../../ml/procurement_v2/features.py), [batch.py](../../ml/procurement_v2/batch.py) e [integrated.py](../../ml/procurement_v2/integrated.py).

Para uma operação com data comercial `t`, o histórico usa **[t − 90 dias, t)**. O início é inclusivo; o dia da operação e todas as datas posteriores são excluídos. A própria operação não é referência. No fluxo integrado, SQL seleciona exclusivamente linhas da fonte publicada e Python valida a janela, identidades, ordenação, quantidade e conteúdo recebido.

O preparador produz nove features e diagnósticos; a matriz do modelo seleciona exatamente cinco, na ordem abaixo. Não há imputação nem substituição de indisponibilidade por zero.

```mermaid
flowchart TD
    O[Operação e histórico da fonte publicada] --> V[Validação de identidade e janela temporal]
    V --> C{Cobertura completa e suporte suficiente?}
    C -->|Não| U[Indisponível com diagnósticos]
    C -->|Sim| F[Preparar nove features e selecionar cinco]
    F --> E{Cinco valores disponíveis e finitos?}
    E -->|Não| U
    E -->|Sim| M[Inferência no modelo congelado]
    M --> S[Score igual a menos score_samples]
    S --> R{Referência de calibração válida?}
    R -->|Sim| P[Percentil empírico midrank]
    R -->|Não| I[Score preservado e indicador indisponível]
```

Erros de contrato ou integridade interrompem o processamento; não seguem as
setas de indisponibilidade metodológica. O diagrama descreve inferência, não fit.

Sejam `p` o preço unitário atual, `q` a quantidade atual, `H_item` as linhas da janela para o mesmo material, `M_p`/`M_q` suas medianas e `Q1_p`/`Q3_p` os quartis de preço. Medianas e quartis são calculados com `numpy.quantile(..., method="linear")`.

| Ordem e feature | Cálculo canônico | Natureza e finalidade |
|---|---|---|
| 1. `price_to_item_median_90d` | `p / M_p` | Razão adimensional; posição do preço em relação ao histórico do material. |
| 2. `quantity_to_item_median_90d` | `q / M_q` | Razão adimensional; tamanho da compra em relação ao histórico do material. |
| 3. `item_price_relative_iqr_90d` | `(Q3_p − Q1_p) / M_p` | Dispersão relativa dos preços históricos; não é o desvio do preço atual. |
| 4. `supplier_item_lines_90d` | Número de linhas da janela com o mesmo fornecedor e material | Contagem de recorrência, não valor gasto nem número de fornecedores. |
| 5. `business_unit_lines_90d` | Número de linhas da janela com a mesma unidade de negócio | Contagem de atividade histórica da unidade. |

As estatísticas de um grupo exigem **ao menos 20 linhas**. O mínimo das três primeiras features refere-se ao material; não são exigidas 20 observações do par fornecedor–material para tornar as cinco features elegíveis. Contagens iguais a zero são resultados legítimos quando a cobertura está completa. Linhas não equivalem necessariamente a eventos comercialmente independentes.

Os quatro diagnósticos adicionais são `price_iqr_distance_90d`, `total_to_item_median_90d`, `price_to_supplier_item_median_90d` e `supplier_lines_90d`. Eles não entram no Isolation Forest. Um IQR zero torna indisponível a divisão do desvio pelo IQR, mas permite `item_price_relative_iqr_90d = 0` se a mediana for válida; esse diagnóstico adicional, isoladamente, não bloqueia o modelo.

Motivos como `missing_history`, `partial_window`, `insufficient_history`, `zero_denominator` e `zero_iqr` são preservados por feature. Uma cobertura parcial da janela impede o uso das features, mesmo que existam algumas linhas. Tipos inválidos, números fora da faixa e identidades conflitantes geram erro, não uma mediana aproximada. O batch mantém rastreabilidade das exclusões.

Datas de entrega, rejeição de qualidade e outros resultados posteriores não entram nas features. O conjunto sintético assume disponibilidade na data comercial, sem revisões; isso não comprova disponibilidade histórica em uma operação empresarial real. Integridade por hash e consistência matemática também não certificam procedência comercial.

## Separação temporal e população elegível

Valores registrados no arquivo local `ml/procurement_v2/artifacts/baseline_v1/metadata.json`, cujo hash foi conferido nesta revisão. Não foram recalculados a partir do CSV.

| Período | Papel | Linhas | Elegíveis | Excluídas |
|---|---|---:|---:|---:|
| Janeiro–março/2023 | Formação inicial do histórico | 3.201 | 0 | 3.201 |
| Abril/2023–dezembro/2024 | Desenvolvimento e ajuste | 24.054 | 23.671 | 383 |
| Janeiro–dezembro/2025 | Validação retrospectiva e calibração | 13.583 | 13.386 | 197 |
| Janeiro–junho/2026 | Verificação retrospectiva | 6.290 | 6.188 | 102 |

O desenvolvimento foi avaliado **in-sample**. Os períodos de 2025 e 2026 já foram explorados durante a EDA; não são testes cegos nem validações independentes inéditas. Somente as 23.671 linhas elegíveis de desenvolvimento entraram no fit.

Em Machinery, as proporções elegíveis foram 342/725 no desenvolvimento, 200/397 em 2025 e 73/175 em 2026. As respectivas exclusões por histórico insuficiente foram 383, 197 e 102. A cobertura reduzida impede generalizar os rankings à categoria inteira. Uma compra excluída não foi avaliada como pouco anômala.

## Modelo congelado

Modelo: `procurement_v2_isolation_forest_p5_9_v1`. Fontes: [baseline.py](../../ml/procurement_v2/baseline.py), [artifact.py](../../ml/procurement_v2/artifact.py) e metadados locais.

Isolation Forest foi adotado como baseline não supervisionada para explorar combinações de preço relativo, quantidade, dispersão e frequência, sem exigir rótulos de fraude inexistentes. Não é aprendizado incremental automático. A manutenção da baseline é uma decisão experimental; não comprova superioridade sobre métodos simples nem validade empresarial.

| Parâmetro | Valor |
|---|---|
| `n_estimators` | 200 |
| `random_state` | 42 |
| `contamination` | `"auto"` |
| `max_samples` | `"auto"` (256 amostras por árvore no ajuste registrado) |
| `max_features` | 1.0 |
| `bootstrap` | false |
| `n_jobs` | 1 |
| `warm_start` | false |
| `verbose` | 0 |

Não há busca de hiperparâmetros, escalonamento ou imputação nesse contrato. O score é **`-score_samples`**: valores maiores indicam maior atipicidade estatística. O offset interno do scikit-learn e `contamination="auto"` não estabelecem faixas operacionais de fraude. Não se usa `predict` para converter scores em classes comerciais.

Treinamento offline, calibração offline e inferência são processos distintos. A aplicação carrega o artefato confiável; não executa fit no cadastro, nas consultas ou nas análises. Qualquer futura substituição exige novo artefato, avaliação e aprovação próprias.

## Resultados e experimentos preservados

As estatísticas abaixo são registros da verificação P5.14 em `metadata.json`, não uma nova execução científica. Os valores estão arredondados apenas nesta tabela.

| População elegível | Score médio | Mediana | Score ≥ P95 do desenvolvimento | Score ≥ P99 do desenvolvimento |
|---|---:|---:|---:|---:|
| Desenvolvimento | 0,456251 | 0,449674 | 1.184 | 237 |
| 2025 | 0,458457 | 0,451267 | 745 | 162 |
| 2026 | 0,450945 | 0,443049 | 242 | 40 |

Referências descritivas: P95 = `0.5444202815049802`, P99 = `0.5884531694736598`. Não são thresholds operacionais. A mediana menor em 2026 não significa redução comprovada de fraude. O manifesto de persistência registra comparação das estatísticas históricas e equivalência dos scores após serialização; esta auditoria apenas consultou essa evidência.

Experimentos existentes:

- **P5.10:** auditoria qualitativa dos rankings. Rankings e diferenças de features são descritivos, não contribuições causais do modelo. A íntegra das tabelas históricas não está garantida no clone.
- **P5.11:** [comparison.py](../../ml/procurement_v2/comparison.py) implementa `B = max(abs(ln(razão_preço)), abs(ln(razão_quantidade)))`. Dobrar ou reduzir à metade tem a mesma magnitude logarítmica. O comparador não usa recorrência ou dispersão. Comparar sobreposição e composição dos rankings não demonstra qual método detecta fraude. Sem um relatório numérico preservado, não se publica aqui uma contagem de sobreposição como resultado auditado.
- **P5.12:** os dois CSVs locais em `ml/procurement_v2/results/p5_12/` preservam a amostra comercial e a chave dos métodos. São seleção exploratória e material para revisão, não parecer independente de especialistas nem amostra representativa.
- **P5.13:** [injections.py](../../ml/procurement_v2/injections.py) avalia alterações controladas: preço ×1,5; preço ×2; quantidade ×3; quantidade ×0,1 com arredondamento e mínimo 1; e preço ×1,5 com quantidade ×3. O histórico de referência permanece fixo. `manifest.json`, `summary.json` e `operation_results.csv` locais registram mudanças de scores, posições e presença nas caudas, por cenário/período/categoria. Esses resultados medem resposta às perturbações escolhidas, não acurácia, recall ou F1 de fraude. A seleção estratificada não representa a frequência real de incidentes.

Os arquivos de resultados locais não foram modificados, reconstituídos ou incorporados automaticamente ao Git. Para citar valores desses experimentos em um artigo, preservar e identificar a versão exata dos relatórios utilizados.

Como exemplo delimitado de resultado **já registrado**, o `summary.json` P5.13 contém o estrato Chemicals, período retrospectivo de 2026, cenário A (preço ×1,5), com 25 casos válidos em cada método:

| Método | Scores aumentaram | Scores iguais | Presença na cauda P95 antes → depois |
|---|---:|---:|---:|
| Isolation Forest | 25/25 | 0/25 | 0% → 24% |
| Comparador B | 18/25 | 7/25 | 0% → 0% |

Cada cauda usa a referência de desenvolvimento do próprio método. Scores brutos não compartilham escala. O exemplo demonstra respostas distintas a uma perturbação específica; não é síntese de todos os estratos, taxa de detecção de fraude ou prova de superioridade do IF. A maior presença no P95 foi observada nesse cenário artificial, sem rótulos comerciais independentes.

## Artefatos e rastreabilidade

Hashes SHA-256 dos arquivos locais foram conferidos sem desserializar o modelo:

| Objeto | Identidade SHA-256 |
|---|---|
| CSV autorizado | `fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21` |
| `baseline_v1/model.joblib` | `fa9f21654626307cf139574707fccae543d9f18ea6f6fa272b8c3053b34bc56d` |
| `baseline_v1/metadata.json` | `3a78f5014c24cbb3da3bf9e83955b6866b4d18d309fec50cf0efcb779f6a2ed1` |
| `calibration_v1/reference_scores.json` | `8a377c74bdcb4f99923aa3ee424fad28c6da44da8a28584036f9ec589c2d923a` |

Os três últimos caminhos são relativos a `ml/procurement_v2/artifacts/`. O hash da matriz de desenvolvimento, **registrado nos metadados, sem reconstrução nesta revisão**, é `2b7844262ba4df7c10e3455c12ea3102edddf283c1a90c0d8d2590c8d3b09183`.

O loader verifica hashes fixados no código, implementação científica, ordem das cinco features e versões: Python 3.14.3, scikit-learn 1.9.0, NumPy 2.5.2, pandas 2.3.3, SciPy 1.18.1 e joblib 1.6.0. Um sidecar fornecido junto de um joblib desconhecido não o torna confiável. A distribuição desses arquivos externos deve manter a cadeia de confiança; não contornar validações nem regenerar artefatos para resolver uma instalação incompleta.

[evidence.py](../../ml/procurement_v2/evidence.py) verifica evidências consultando o CSV fixo e recalculando features pela implementação canônica. Já a análise integrada parte do snapshot SQL autorizado; não são contratos intercambiáveis. A confiança no banco, no importador e no runtime faz parte da fronteira de segurança.

A calibração usa 13.386 scores elegíveis de 2025. O tamanho do vetor local foi conferido, sem recalculá-lo. Fórmula, interpretação, hashes e indisponibilidade estão no [documento específico do indicador](../procurement-risk-indicator.md).

## Limitações para apresentação acadêmica

Não há evidência de detecção de fraude real, calibração probabilística, equivalência com compras P4 em BRL ou generalização para outro mercado. A frequência pode dominar parte dos rankings; material e fornecedor nominalmente iguais não garantem equivalência técnica, fiscal ou contratual em dados reais. A exclusão de Machinery introduz viés de cobertura. A exploração prévia de 2025/2026 restringe as conclusões de validação.

A bibliografia formal sobre Isolation Forest, avaliação sem rótulos e desenho de experimentos sintéticos deve ser conferida na etapa acadêmica posterior. Este guia descreve a implementação e suas evidências; não inventa referências bibliográficas nem substitui validação comercial independente.
