# Indicador de risco estimado (0–100) — Procurement V2

## Decisão de produto

A interface apresenta **Indicador de risco estimado (0–100)**. O valor é o
percentil empírico do score -score_samples do Isolation Forest em relação a uma
população histórica de referência congelada.

O indicador não é probabilidade de fraude, taxa de erro, aprovação, reprovação
ou veredito. Um valor de 90 significa que o score observado está aproximadamente
no percentil 90 da distribuição de referência.

Estado consolidado em 02/12/2026, commit
`68ebce18636a5be5796f782a9a1d0406f9d930b0`. O indicador está integrado às
análises elegíveis de operações cadastradas e de registros importados autorizados.
Respostas integradas válidas são persistidas; a demonstração de casos fixos
permanece separada. Consulte [arquitetura e fluxos](../backend/README.md).

## População de referência

- Fonte: procurement-spend, SHA-256
  fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21.
- Origem: sintética; unidade monetária não identificada.
- Modelo: procurement_v2_isolation_forest_p5_9_v1, sem retreinamento.
- Treinamento do modelo: development, intervalo [2023-04-01, 2025-01-01).
- Calibração: operações elegíveis de validation_2025,
  intervalo [2025-01-01, 2026-01-01).
- Referência: **13.386 scores elegíveis**, quantidade confirmada no vetor e nos
  metadados locais de `ml/procurement_v2/artifacts/calibration_v1/reference_scores.json`.
  O arquivo foi inspecionado e seu hash conferido; os scores não foram recalculados.
- A população de referência é fora do período de ajuste do modelo, mas **não é
  um holdout cego**: os períodos posteriores já foram explorados na EDA. A
  distribuição é utilizada para normalizar/rankear scores, não para afirmar
  desempenho preditivo ou acurácia.

A construção usa o mesmo contrato temporal de cinco features, a mesma versão
da fonte e o mesmo artefato congelado. Somente operações elegíveis entram na
distribuição. Nenhum identificador de compra ou dado cadastral é incluído no
arquivo de referência; ele contém apenas scores e metadados de proveniência.

## Fórmula

Para score alvo s, com N scores de referência ordenados:

percentil = 100 × (L + E/2) / N

- L: quantidade de scores de referência estritamente menores que s.
- E: quantidade de scores de referência iguais a s.
- Empates usam midrank.
- Scores acima de toda a referência resultam em 100; abaixo de toda a
  referência resultam em 0.
- O cálculo usa precisão integral dos scores; arredondamento é somente de
  apresentação na interface.

O indicador é uma posição relativa dentro da distribuição de scores. Não deve
ser rotulado como probabilidade de fraude ou chance de irregularidade.

## Segurança e integridade

- A referência é construída somente por comando local explícito.
- O construtor lê o CSV fixo, verifica seu hash e usa o modelo carregado pelo
  loader com hashes de modelo e metadados previamente fixados.
- A construção e o carregamento da referência não realizam fit, partial_fit,
  retreinamento ou escrita no PostgreSQL. A API integrada persiste os resultados
  de análise em um fluxo separado, descrito no [guia do backend](../backend/README.md).
- O arquivo é criado em caminho fixo, sem sobrescrita.
- O runtime carrega somente a referência cujo SHA-256 está fixado em
  `TRUSTED_REFERENCE_SHA256`, em [calibration.py](../ml/procurement_v2/calibration.py).
- Sidecar SHA-256 não é uma âncora de confiança.
- Se a análise estiver disponível, mas a referência faltar ou for incompatível,
  o score bruto é preservado e o indicador fica indisponível
  (`reference_unavailable`). Se a preparação não for elegível, score e indicador
  ficam indisponíveis (`analysis_unavailable`), sem imputação ou inferência.

Identidades locais confirmadas nesta revisão:

| Objeto | Valor |
|---|---|
| Calibração | `procurement_v2_if_validation_2025_percentile_v1` |
| SHA-256 da referência | `8a377c74bdcb4f99923aa3ee424fad28c6da44da8a28584036f9ec589c2d923a` |
| SHA-256 do modelo | `fa9f21654626307cf139574707fccae543d9f18ea6f6fa272b8c3053b34bc56d` |
| SHA-256 dos metadados do modelo | `3a78f5014c24cbb3da3bf9e83955b6866b4d18d309fec50cf0efcb779f6a2ed1` |

A verificação inclui contrato, período, procedência, quantidade, ordenação,
finitude dos scores e compatibilidade do modelo. `blind_holdout=false` e
`previously_explored=true` preservam a interpretação retrospectiva. Novos
cadastros e novas análises não atualizam essa distribuição.

## Construção local histórica — não é etapa de instalação

A referência definitiva já existe e deve ser distribuída como artefato confiável
com o modelo. O comando abaixo documenta o mecanismo explícito de construção
anterior, em [calibration_builder.py](../ml/procurement_v2/calibration_builder.py)
e [calibration_runner.py](../ml/procurement_v2/calibration_runner.py).
Ele executa inferências sobre a população de referência; **não deve ser usado
para obter números ausentes, validar documentação ou corrigir uma instalação**.
Uma nova construção requer decisão e autorização específicas.

Com a .venv-procurement ativada, na raiz do repositório:

    .\.venv-procurement\Scripts\python.exe -I -B -X utf8 .\ml\procurement_v2\calibration_runner.py

O comando imprime JSON com quantidade de scores, período, proveniência e
SHA-256 do arquivo criado. Não execute novamente se o diretório
ml/procurement_v2/artifacts/calibration_v1 já existir. Preserve o arquivo e
inspecione-o; não apague nem sobrescreva para repetir a geração.

## Limitações conhecidas

- Dataset sintético, sem rótulos certificados de fraude.
- Unidade monetária não identificada.
- A referência 2025 foi explorada anteriormente na EDA; não é avaliação cega.
- Mudanças no modelo, source hash, contratos de features ou dependências exigem
  uma nova referência, revisão e nova âncora de confiança.
- Percentil não mede precisão, recall, taxa de falsos positivos nem probabilidade.
- Não é percentual de certeza, classificação supervisionada ou medida direta
  de risco financeiro. Não há faixas baixo/médio/alto cientificamente validadas.
- Um percentil extremo expressa posição relativa na referência sintética,
  não comprovação de irregularidade nem explicação causal das features.

Resultados experimentais e limites de cobertura estão na
[metodologia Procurement V2](procurement-v2/methodology.md); qualidade de software
e evidência de CI estão em [qualidade](procurement-v2/quality-assurance.md).
