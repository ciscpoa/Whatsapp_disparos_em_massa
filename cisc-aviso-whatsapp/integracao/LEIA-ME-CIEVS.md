# Configurar o histórico do CIEVS junto ao CISC

A versão 0.8.0 permite escolher **CISC** ou **CIEVS** na área **Sincronização com Google Drive**. Cada perfil possui sua própria chave e sua própria pasta no Drive. O endereço atual do Apps Script pode ser mantido.

## 1. Atualize o Apps Script existente

1. Abra o projeto do Apps Script usado atualmente pelo CISC e faça uma cópia de segurança do código.
2. Abra o arquivo `integracao/Atualizacao_Apps_Script_CISC_CIEVS.gs` deste pacote.
3. Substitua todo o conteúdo do `Code.gs` pelo conteúdo desse arquivo.
4. Em `CISC.WRITE_KEY`, cole a chave atual do CISC no lugar de `COLE_A_CHAVE_ATUAL_DO_CISC`.
5. Em `CIEVS.WRITE_KEY`, cole a nova chave do CIEVS no lugar de `COLE_A_CHAVE_NOVA_DO_CIEVS`.
6. Em `testProfilePing`, substitua `COLE_A_URL_ATUAL_DO_APPS_SCRIPT` pela URL atual terminada em `/exec`.
7. Confira se `CIEVS.FOLDER_ID` está com a pasta do CIEVS fornecida pela equipe.

**Não publique as chaves no GitHub, na documentação pública ou no código da extensão.**

## 2. Salve e atualize a implantação

1. Salve o projeto.
2. Abra **Implantar → Gerenciar implantações**.
3. Edite a implantação existente e crie uma **nova versão**.
4. Não é necessário criar outro endereço ou alterar a URL usada na extensão.

## 3. Teste os dois perfis

No editor do Apps Script:

1. Execute `setupCisc` e depois `setupCievs`.
2. Execute `testCiscPing` e depois `testCievsPing`.
3. Confira se as respostas informam HTTP 200 e `ok: true`.

O Apps Script criará ou atualizará, em cada pasta:

- um JSON por campanha;
- uma planilha chamada **CISC — Histórico de campanhas** ou **CIEVS — Histórico de campanhas**;
- as abas **Campanhas**, **Envios** e **Logs**.

## 4. Configure a extensão em cada computador

### Para o CISC

1. Selecione **CISC — histórico do CISC**.
2. Informe a chave atual do CISC.
3. Salve e teste a conexão.

### Para o CIEVS

1. Selecione **CIEVS — histórico do CIEVS**.
2. Informe a nova chave do CIEVS.
3. Salve e teste a conexão.

As duas configurações ficam salvas no navegador. Ao trocar de equipe, a extensão recupera a chave correspondente. Cada campanha também guarda sua equipe de origem para que uma mudança posterior de perfil não altere o destino de uma campanha antiga.

## Compatibilidade

Solicitações antigas que não informam um perfil continuam sendo tratadas como **CISC**. A primeira aba da planilha passa a ser **Campanhas**, e a aba vazia padrão é removida quando estiver sem conteúdo.
