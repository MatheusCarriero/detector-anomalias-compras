# Roadmap de implementação

## Estado vigente — Procurement V2 concluída em 02/12/2026

A versão definitiva é a **Procurement V2**, consolidada na `main` pelo [PR #20](https://github.com/MatheusCarriero/detector-anomalias-compras/pull/20), commit `68ebce18636a5be5796f782a9a1d0406f9d930b0`. O desenvolvimento funcional foi concluído; a etapa atual é consolidação documental, sem novos modelos ou alterações de produto.

Estão implementados Dashboard com contagens do PostgreSQL, cadastro sintético, histórico unificado com filtros/paginação, análise explícita de operações elegíveis, persistência imutável de resultados e recuperação da última análise sem executar novamente o modelo. A demonstração dos sete casos V2 permanece separada das execuções persistidas. O schema `procurement` possui quatro tabelas; há oito migrations versionadas no repositório.

O Isolation Forest utiliza cinco features temporais e o artefato congelado `procurement_v2_isolation_forest_p5_9_v1`. Novos cadastros não entram na população histórica do modelo. O indicador de 0 a 100 é um percentil de scores, não probabilidade de fraude. Dados sintéticos e moeda não identificada limitam a extrapolação comercial.

Invoice V1, Supplier Risk, Purchase Risk histórico e compras P4 em BRL estão preservados como evolução histórica, fora da interface principal. O antigo bloqueio metodológico do estudo Purchase Risk não descreve o estado da Procurement V2, nem sua conclusão autoriza misturar os domínios.

Fontes atuais: [README](../README.md), [backend](../backend/README.md), [banco](../prisma/README.md), [metodologia V2](procurement-v2/methodology.md), [indicador](procurement-risk-indicator.md) e [evidências de qualidade](procurement-v2/quality-assurance.md). Testes conectados e validações locais relatados no fechamento não atestam automaticamente qualquer novo ambiente.

O arquivo histórico vinculado ao final reúne os registros das etapas anteriores. Menções a pendências, ausência de frontend/endpoints ou número anterior de tabelas pertencem à época de cada incremento; não são tarefas atuais nem autorização para repetir avaliação científica. Permanecem futuras a validação comercial independente, outros datasets e qualquer mudança de modelo, todas fora do escopo da entrega consolidada.

## Histórico preservado

Os contratos, decisões e procedimentos das etapas anteriores estão no [arquivo histórico](archive/implementation-history.md). Consulte esse material somente no contexto da etapa registrada; as instruções vigentes estão acima.
