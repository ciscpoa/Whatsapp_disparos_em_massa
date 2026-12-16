# CISC–POA | Envio de Avisos — versão 0.7.0

Esta versão mantém a sincronização com o Google Drive e toda a base da 0.6.0, acrescentando **variáveis automáticas de data, variáveis personalizadas e uma nova legenda de calor com vigência automática**.

## Instalação ou atualização

### Primeira instalação

1. Extraia o ZIP em uma pasta permanente do computador.
2. Abra `chrome://extensions`.
3. Ative **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação** e selecione a pasta `cisc-aviso-whatsapp`.
5. Abra o WhatsApp Web, conecte a conta do CISC e depois abra a extensão.

### Atualizar uma versão anterior sem perder os dados locais

1. Exporte primeiro qualquer campanha importante que ainda não esteja no histórico.
2. Substitua os arquivos da pasta já utilizada pela extensão pelos arquivos deste pacote, mantendo a pasta no mesmo local.
3. Abra `chrome://extensions` e clique no botão de recarregar da extensão.
4. Autorize as novas permissões de acesso ao Apps Script, se o Chrome solicitá-las.
5. Recarregue o WhatsApp Web.

**Importante:** carregar a extensão de uma pasta diferente pode criar outra identidade no Chrome e não recuperar os dados locais da instalação anterior.

## Configuração da sincronização — uma vez por computador

1. Abra **Sincronização com Google Drive**, logo abaixo do status do WhatsApp.
2. A URL do endpoint já está preenchida.
3. Cole a chave de escrita fornecida internamente pela equipe CISC.
4. Clique em **Salvar configuração** e depois em **Testar conexão**.
5. O resultado esperado é **Conexão testada com sucesso**.

A chave fica somente no armazenamento local daquele perfil do Chrome. Ela não está incorporada ao código deste pacote, não aparece nos relatórios e não deve ser publicada no GitHub ou compartilhada fora da equipe autorizada.

## Como o histórico compartilhado funciona

- Ao concluir ou parar uma campanha, ela é arquivada localmente e a sincronização começa automaticamente.
- Campanhas antigas concluídas, mas ainda não arquivadas, são incluídas ao abrir a nova versão.
- O Apps Script grava um JSON compacto por campanha e atualiza a planilha compartilhada com as abas **Campanhas**, **Envios** e **Logs**.
- O JSON contém metadados, contatos, mensagens renderizadas e logs. **A imagem e o PDF não são incorporados ao arquivo enviado ao Drive.**
- Cada reenvio utiliza o mesmo `campaign.id`, permitindo que o Apps Script atualize o registro existente em vez de criar outra campanha.

### Se houver falha

A campanha local permanece intacta. Abra **Campanha → Campanhas anteriores** e clique em **Sincronizar** na campanha com erro. Também é possível abrir **Detalhes** e usar **Sincronizar com o Drive**.

Uma sincronização interrompida pelo fechamento do painel volta como erro recuperável, não fica travada em “Sincronizando”.

### Estados apresentados

- **Não configurada:** falta informar ou salvar a chave;
- **Pronta para sincronizar:** a configuração está completa;
- **Sincronizando:** há uma solicitação em andamento;
- **Sincronizada:** o endpoint confirmou a gravação;
- **Erro na sincronização:** tente novamente pelo histórico.

## Histórico local

Na etapa **Campanha**, abra **Campanhas anteriores** e clique em **Detalhes**.

Cada campanha apresenta nome, data, lista, status, template, anexo, início, conclusão, intervalo, versão do script, destinatários, resultados, mensagens renderizadas e logs. Continuam disponíveis:

- relatório CSV;
- logs JSON;
- JSON completo da campanha.

Não há mais corte automático em 100 campanhas. O histórico local é limitado apenas pelo armazenamento disponível no navegador. O histórico compartilhado no Drive não depende desse armazenamento local.

**Limpar todos os dados locais** apaga contatos, anexos, histórico e configuração somente daquele navegador. Os dados já gravados no Drive não são apagados.

## Modelos e variáveis

O modelo **Aviso de calor — PDF CISC** já vem selecionado para novas instalações e para usuários que utilizavam um modelo interno na versão anterior. Modelos personalizados são preservados. A legenda agora contém `_Vigência: {{vigencia}}_`; o contato do modelo anterior foi mantido e pode ser alterado ao salvar uma cópia personalizada.

### Variáveis automáticas

- `{{nome}}`: nome completo;
- `{{primeiro_nome}}`: primeiro nome;
- `{{saudacao}}`: “Bom dia”, “Boa tarde” ou “Boa noite”, conforme o horário do computador;
- `{{data_de_hoje}}`: data local do computador no formato DD/MM/AAAA;
- `{{vigencia}}`: data local atual até dois dias depois, no formato `DD/MM/AAAA até DD/MM/AAAA`.

Exemplo: em 15/12/2026, `{{data_de_hoje}}` produz `15/12/2026` e `{{vigencia}}` produz `15/12/2026 até 17/12/2026`. O cálculo considera corretamente viradas de mês e de ano.

### Criar variáveis próprias

Na etapa **Aviso**, abra **Criar e gerenciar variáveis**:

1. Informe um nome iniciado por letra, sem espaços, como `whatsapp_cisc` ou `evento_surto`.
2. Informe o texto fixo que deverá substituir a variável.
3. Clique em **Adicionar variável**.
4. No modelo, use o nome entre chaves duplas: `{{whatsapp_cisc}}`.

As variáveis personalizadas podem ser **editadas e excluídas** na lista da mesma área. Ao excluir uma variável que ainda estiver em um modelo, a extensão mostrará um aviso de variável não cadastrada. Nomes duplicados e nomes reservados às variáveis automáticas não são aceitos.

Essas variáveis ficam neste navegador, assim como os modelos personalizados. Uma cópia das variáveis utilizadas também acompanha o JSON da campanha; as mensagens de cada contato continuam registradas já renderizadas.

### Excluir modelos

Para remover um modelo criado por você, selecione-o em **Template selecionado** e clique em **Excluir personalizado**. Os modelos internos da extensão não são excluídos.

## Envio pelo WhatsApp Web

A base anterior foi mantida: CSV com validação e deduplicação, PNG/JPG/PDF, personalização por destinatário, pausa, retomada, revisão de resultados incertos, proteção contra duplicidades e reconexão após recarregar o WhatsApp Web.

A confirmação `outgoing_increase` ou `preview_closed` indica o comportamento observado na interface. **Não comprova entrega ou leitura pelo destinatário.**

## Teste recomendado antes do uso operacional

1. Configure e teste a conexão com o Drive.
2. Use dois contatos autorizados da própria equipe.
3. Faça um teste com PDF e outro com PNG/JPG.
4. Confira as mensagens personalizadas e os resultados no WhatsApp.
5. Ao terminar, confirme o estado **Sincronizada**.
6. Abra a pasta e a planilha do CISC e confira o JSON e as três abas.
7. Clique em **Sincronizar novamente** e confirme que não foram criadas linhas ou campanhas duplicadas.
8. Feche e reabra o Chrome, confirme a reconexão e teste o reenvio manual de uma campanha antiga.

## Validação desta versão

Foram verificados no Chromium:

- carregamento real da extensão e do service worker;
- ausência de erros de console e de recursos não encontrados;
- cabeçalho e logos sem rolagem horizontal;
- validação da URL e da chave;
- ping com resposta simulada;
- arquivamento automático;
- falha de sincronização seguida de reenvio manual;
- uso do mesmo `campaign.id` nas tentativas;
- histórico com 106 campanhas, sem corte;
- remoção de anexos do JSON e mascaramento de telefones nos logs;
- cálculo de hoje e vigência, inclusive virada de mês e de ano;
- criação, edição, persistência e exclusão de variáveis personalizadas;
- bloqueio de nomes duplicados ou reservados e aviso de variável desconhecida;
- criação e exclusão de modelos personalizados;
- migração da legenda interna da versão 0.6.0 sem apagar modelos personalizados.

O ambiente de desenvolvimento não conseguiu acessar a rede do Google nesta rodada. Por isso, **o ping real, a gravação no Drive e os envios reais pelo WhatsApp Web ainda precisam ser homologados no Chrome da equipe**, seguindo o roteiro acima. O endpoint havia sido validado anteriormente pela equipe.
