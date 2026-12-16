# CISC–POA | Envio de Avisos — versão 0.8.1

Esta versão mantém todos os recursos da 0.8.0 e corrige a confirmação de mensagens de texto enviadas sem anexo.

## Correção da confirmação de envio

Em algumas versões do WhatsApp Web, uma mensagem de texto era enviada corretamente, mas a extensão não identificava sua presença na conversa e encerrava a tentativa por tempo esgotado. A confirmação agora reconhece:

- aumento de mensagens de saída detectadas pelos seletores anteriores;
- indicadores de envio do WhatsApp, como confirmações e ícones de status;
- a presença do conteúdo da mensagem enviada na conversa, inclusive com formatação convertida pelo WhatsApp.

O resultado continua indicando o comportamento observado na interface, sem comprovar entrega ou leitura pelo destinatário.

## Instalação ou atualização

### Primeira instalação

1. Extraia o ZIP em uma pasta permanente do computador.
2. Abra `chrome://extensions`.
3. Ative **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação** e selecione a pasta `cisc-aviso-whatsapp`.
5. Abra o WhatsApp Web, conecte a conta desejada e depois abra a extensão.

### Atualizar sem perder os dados locais

1. Exporte primeiro qualquer campanha importante que ainda não esteja no histórico.
2. Substitua os arquivos da pasta já utilizada pela extensão pelos arquivos deste pacote, mantendo a pasta no mesmo local.
3. Abra `chrome://extensions` e clique no botão de recarregar da extensão.
4. Recarregue o WhatsApp Web.

**Importante:** carregar a extensão de uma pasta diferente pode criar outra identidade no Chrome e não recuperar os dados locais da instalação anterior.

## Enviar com ou sem anexo

Na etapa **Aviso**, você pode:

- enviar somente a mensagem de texto, sem selecionar arquivo;
- incluir uma imagem PNG ou JPG;
- incluir um PDF.

Quando não houver anexo, a legenda é obrigatória. Quando houver anexo, a legenda pode ficar vazia. A revisão informa **Nenhum — somente texto** quando nenhum arquivo estiver selecionado.

## Contatos em CSV ou XLSX

Na etapa **Campanha**, selecione um arquivo `.csv` ou `.xlsx`.

- A primeira linha deve conter os cabeçalhos **Nome** e **Telefone**.
- As colunas podem aparecer como `Nome | Telefone` ou `Telefone | Nome`.
- A extensão identifica cada coluna pelo cabeçalho.
- A validação, a deduplicação e o limite de 100 contatos por campanha foram mantidos.
- No XLSX, a primeira aba da planilha é utilizada.

O leitor de XLSX está incluído no pacote e funciona sem internet.

## Pausas entre mensagens e por lote

Na etapa **Aviso**, configure:

- **Pausa entre destinatários:** padrão de 10 segundos;
- **Tamanho do lote:** padrão de 40 mensagens;
- **Pausa após cada lote:** padrão de 120 segundos, ou 2 minutos.

A pausa do lote acontece depois de cada 40 tentativas processadas e não ocorre após o último contato. Os valores podem ser alterados antes de cada campanha. O lote e suas pausas são registrados no histórico.

## Sincronização com CISC ou CIEVS

Abra **Sincronização com Google Drive** e selecione a equipe:

- **CISC — histórico do CISC**;
- **CIEVS — histórico do CIEVS**.

Cada perfil possui sua própria chave, salva somente no armazenamento local daquele navegador. A pasta de destino é determinada pela configuração do Apps Script. Cada campanha guarda sua equipe de origem para evitar que uma mudança posterior de perfil altere o destino de uma campanha antiga.

### Configuração necessária do Apps Script

Para usar os dois perfis, atualize o Apps Script existente com o arquivo `integracao/Atualizacao_Apps_Script_CISC_CIEVS.gs`. O passo a passo está em `integracao/LEIA-ME-CIEVS.md`.

O endereço atual pode ser mantido. Solicitações antigas, sem perfil informado, continuam sendo tratadas como CISC.

### Funcionamento do histórico

- Ao concluir ou parar uma campanha, a sincronização começa automaticamente.
- O Apps Script grava um JSON por campanha e atualiza a planilha da equipe com as abas **Campanhas**, **Envios** e **Logs**.
- O JSON contém metadados, contatos, mensagens renderizadas e logs. Imagem e PDF não são incorporados.
- O reenvio usa o mesmo `campaign.id`, evitando duplicidades.
- Se houver falha, a campanha local permanece intacta e pode ser sincronizada novamente em **Campanhas anteriores**.

As chaves não estão incorporadas ao código deste pacote e não devem ser publicadas no GitHub.

## Modelos e variáveis

Os recursos anteriores foram mantidos:

- modelos internos e personalizados, com criação, edição e exclusão;
- `{{nome}}`, `{{primeiro_nome}}` e `{{saudacao}}`;
- `{{data_de_hoje}}` no formato DD/MM/AAAA;
- `{{vigencia}}` com a data atual até dois dias depois;
- variáveis fixas personalizadas, com validação de nomes e aviso de variáveis desconhecidas.

## Envio pelo WhatsApp Web

Foram preservados:

- validação e deduplicação de contatos;
- anexos PNG, JPG e PDF;
- personalização por destinatário;
- pausa, retomada e revisão de resultados incertos;
- proteção contra duplicidades;
- reconexão após recarregar o WhatsApp Web;
- histórico local sem corte fixo e histórico compartilhado no Drive.

A confirmação `outgoing_increase` ou `preview_closed` indica o comportamento observado na interface. **Não comprova entrega ou leitura pelo destinatário.**

## Teste recomendado antes do uso operacional

1. Faça um envio somente com texto para dois contatos autorizados.
2. Faça outro envio com imagem e um terceiro com PDF.
3. Teste um CSV e um XLSX com as colunas em ordens diferentes.
4. Use um lote pequeno, como duas mensagens e pausa de 90 segundos, para conferir a pausa do lote.
5. Configure e teste o CISC e o CIEVS separadamente.
6. Envie uma campanha de teste para cada equipe e confira se cada histórico chegou à pasta correta.
7. Clique em **Sincronizar novamente** e confirme que não foram criadas campanhas duplicadas.

## Validação desta versão

Foram verificados:

- sintaxe da extensão e do novo Apps Script;
- carregamento real da extensão no Chromium, sem erros de console ou recursos ausentes;
- CSV com as duas ordens de colunas;
- XLSX com telefone antes do nome;
- revisão sem anexo;
- envio somente com texto em WhatsApp simulado, sem acionar o fluxo de imagem;
- pausas nos limites de 40, 80 e 120 mensagens;
- alteração e persistência do intervalo, tamanho do lote e pausa do lote;
- sincronização simulada de campanhas CISC e CIEVS usando suas respectivas chaves e perfis;
- inicialização limpa do pacote.

O envio real pelo WhatsApp Web e a gravação real no CIEVS ainda precisam ser homologados pela equipe depois da atualização do Apps Script.
