# Procurement V2 — evidências de qualidade e reprodução

Auditoria documental de 02/12/2026. Base funcional: `68ebce18636a5be5796f782a9a1d0406f9d930b0`, [PR #20](https://github.com/MatheusCarriero/detector-anomalias-compras/pull/20). Não foram executados testes, build, treinamento, inferência ou acesso ao PostgreSQL durante esta consolidação documental.

## Evidências verificadas no GitHub Actions

Os logs de **push do commit de consolidação**, consultados nesta revisão, registram:

| Verificação | Resultado observado | Evidência |
|---|---|---|
| Suíte padrão backend | 2.377 testes em 63 arquivos aprovados | [Backend Quality, execução 46809328949](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46809328949) |
| E2E offline | 202 testes em 11 arquivos aprovados | Mesma execução backend |
| Preparação/client Prisma | 22 aprovados | Mesma execução backend |
| Contratos SQL estáticos | 5 aprovados | Mesma execução backend |
| Prisma validate, build e TypeScript | Etapas aprovadas | Mesma execução backend |
| Oxlint | 0 erros e 14 avisos | Mesma execução backend |
| Python | **1.549 testes aprovados**, 131 subtests aprovados; nenhuma linha de skips no resumo | [Quality, execução 46809328942](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46809328942) |
| Ruff | `All checks passed!` | Mesma execução Python |

As linhas de resumo do Python são de 02/12/2026, aproximadamente 04:24 UTC. Esses números pertencem àquela execução; não são resultados de uma nova execução local nem metas fixas para versões posteriores. Não somar suítes ou subtests como se todos fossem casos únicos e independentes.

Também foram confirmadas quatro execuções com conclusão `success` no head do PR, `e71ae6731b60106641de2a02237648e2ec8e359a`:

- Evento `pull_request`: [Backend Quality 46808815500](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46808815500) e [Quality 46808815519](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46808815519).
- Evento `push`: [Backend Quality 46808806265](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46808806265) e [Quality 46808806300](https://github.com/MatheusCarriero/detector-anomalias-compras/actions/runs/46808806300).

São duas definições de workflow acionadas por dois eventos, não quatro suítes distintas. As execuções pós-merge citadas na tabela são evidência adicional no commit final.

## Divergências e limites da evidência

O registro de conclusão fornecido pelo responsável informa **1.542 testes Python aprovados e sete ignorados localmente**. Não foi localizado um log local correspondente que permita atribuir os sete skips individualmente. A CI do commit final registra 1.549 aprovados; preservar a distinção entre ambientes, sem converter skips em passes ou substituir silenciosamente o relato local.

Há chamadas condicionais a `pytest.skip` em testes Invoice de links simbólicos, quando o Windows não permite criá-los: [adaptador](../../tests/invoice/test_invoice_data_adapter.py), [fronteira legada](../../tests/invoice/test_invoice_legacy_boundary.py) e [evidências históricas](../../tests/invoice/test_invoice_historical_evidence.py). Isso oferece uma explicação possível dependente do ambiente, **não prova a causa dos sete skips relatados**.

Os 14 avisos Oxlint observados se distribuem em:

| Quantidade | Natureza | Arquivos indicados no log |
|---:|---|---|
| 2 | Caracteres de controle em expressões regulares | `procurement-history.js`, `procurement-unified-contract.ts` |
| 5 | Spread de string distingue pontos de código de grafemas Unicode | `procurement-history.js`, `procurement-unified-contract.ts`, `procurement.repository.ts` |
| 1 | Conversão de objeto para string potencialmente genérica | `procurement.repository.ts` |
| 6 | Referências a métodos sem vínculo explícito de `this` | Testes `procurement-imported-api.spec.ts` e `procurement-unified-api.spec.ts` |

Os avisos não interromperam aquela CI. Não foram corrigidos como parte desta tarefa documental nem reclassificados como ausência de risco.

A integração PostgreSQL, os testes funcionais/visuais e a contagem local de cinco compras cadastradas foram **informados pelo responsável** e a validação conectada aparece na descrição do PR. Nenhuma conexão foi aberta nesta revisão. As oito migrations existem no repositório; isso não comprova que estejam aplicadas em qualquer instalação específica. O total local de 47.133 compras é uma fotografia de 47.128 importadas mais cinco cadastradas, não uma constante da plataforma.

## O que os testes demonstram

[Testes Python V2](../../tests/procurement_v2/) exercitam preparação temporal, matriz, contratos, carregamento controlado, calibração, evidências e runners com cenários isolados. [Testes backend](../../backend/src/procurement/) e [E2E](../../backend/test/) verificam contratos HTTP, repositórios simulados, proxy, subprocessos, estados da interface e sanitização de erros. Os testes estáticos SQL e de permissões inspecionam invariantes do código e das migrations.

Mocks não demonstram comportamento de um servidor PostgreSQL. Testes conectados de catálogo, permissões, concorrência e persistência exigem banco sintético identificado e autorização própria. Uma aprovação de software não mede eficácia de detecção de fraude, generalização do modelo ou validade comercial de uma compra.

## Comandos de reprodução offline

Os comandos abaixo são instruções, **não execuções desta auditoria**. Usar um terminal sem credenciais/configurações de banco. Instalar dependências e gerar o Prisma Client conforme os [guias de instalação](../../README.md#instalação-configuração-e-execução). Não executar os scripts `test:runtime:*` como se fossem offline.

Na raiz, para reproduzir as verificações backend da CI:

```powershell
npm.cmd test
npm.cmd run db:validate
npm.cmd --prefix backend run build
npm.cmd --prefix backend test
npm.cmd --prefix backend run test:e2e
npm.cmd --prefix backend run prisma:test
npm.cmd --prefix backend run lint -- scripts/
Push-Location backend
node node_modules/typescript/bin/tsc --project tsconfig.json --noEmit --incremental false
Pop-Location
```

Para Python, em ambiente isolado dedicado de Python 3.14.3, com `requirements-dev.txt` instalado:

```powershell
.\.venv\Scripts\python.exe -I -m pip --isolated install --only-binary=:all: -r requirements-dev.txt
.\.venv\Scripts\python.exe -I -m pip check
.\.venv\Scripts\python.exe -I -m ruff check . --no-cache
.\.venv\Scripts\python.exe -I -B -m pytest -q -p no:cacheprovider
```

A CI cria `.venv` isolada. Na aplicação, o executor integrado usa `.venv-procurement`, enquanto a demonstração fixa dos sete casos usa `.venv`. Não recriar nem alterar um ambiente preexistente sem planejamento; o bloco de testes pressupõe um ambiente dedicado à verificação, e não autoriza modificar o ambiente de uma demonstração em uso. A suíte Python completa inclui testes de experimentos legados, fixtures e execuções sintéticas; não significa executar o treinamento original da V2. Consulte as instruções locais de verificação, quando disponíveis em `.agents/skills/code-change-verification/SKILL.md` (arquivo local não distribuído pelo Git), e o [protocolo Invoice](../invoice_academic_evaluation_protocol.md) antes de qualquer verificação que possa atingir dados ou notebooks protegidos. TEST Invoice não é recurso de desenvolvimento nem requisito de instalação da V2.

## Reprodutibilidade e portabilidade

As versões utilizadas pela CI são Windows 2025, Node 24.20.0, npm 11.14.0 e Python 3.14.3. Os lockfiles e requirements fixam o restante. O loader V2 exige também as versões científicas registradas no artefato. Os manifests não demonstram que uma instalação nova já tenha sido executada em outro computador.

CSV, artefato e calibração locais tiveram seus hashes confrontados com as âncoras do código nesta auditoria; consulte [metodologia e identidades](methodology.md#artefatos-e-rastreabilidade). Não houve desserialização do joblib. Os resultados P5.12/P5.13 existem localmente, mas não estão incluídos automaticamente no clone. A distribuição confiável desses arquivos permanece uma dependência de reprodução.

A revisão documental verificou fontes, links relativos locais e estrutura textual dos cinco diagramas. Não foi localizado um renderizador Mermaid nas ferramentas e dependências consultadas; a sintaxe não foi validada por um parser nem a renderização executada. Não foram instaladas dependências. A execução completa em outro computador também permanece uma verificação distinta. Disponibilidade futura dos logs do GitHub depende da política de retenção; para a apresentação acadêmica, preservar uma cópia autorizada identificada pelo commit e execução, sem segredos.
