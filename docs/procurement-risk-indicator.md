# Indicador de risco estimado (0–100) — Procurement V2

## Decisão de produto

A interface apresentará **Indicador de risco estimado (0–100)**. O valor é o
percentil empírico do score -score_samples do Isolation Forest em relação a uma
população histórica de referência congelada.

O indicador não é probabilidade de fraude, taxa de erro, aprovação, reprovação
ou veredito. Um valor de 90 significa que o score observado está aproximadamente
no percentil 90 da distribuição de referência.

## População de referência

- Fonte: procurement-spend, SHA-256
  fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21.
- Origem: sintética; unidade monetária não identificada.
- Modelo: procurement_v2_isolation_forest_p5_9_v1, sem retreinamento.
- Treinamento do modelo: período development, encerrado em 2025-01-01.
- Calibração: operações elegíveis de validation_2025,
  intervalo [2025-01-01, 2026-01-01).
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
- Não há fit, partial_fit, retreinamento ou escrita no PostgreSQL.
- O arquivo é criado em caminho fixo, sem sobrescrita.
- O runtime só deve carregar o arquivo depois de o SHA-256 produzido localmente
  ser revisado e fixado em TRUSTED_REFERENCE_SHA256.
- Sidecar SHA-256 não é uma âncora de confiança.
- A análise deve retornar o score bruto, mas marcar o indicador como
  indisponível, sem inventar um percentual, até a referência estar configurada
  e validada.

## Construção local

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
