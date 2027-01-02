# Política de privacidade do Ruru Chess

Esta é uma tradução para o português do Brasil. Em caso de divergência, vale o texto em inglês.

Versão 5.0.0 · 31 de dezembro de 2026

## Quem é o responsável

Evangelos Polymeras, Grécia. Contato e denúncias: ruruchessofficial@gmail.com

## Em resumo

- Uma conta só se você quiser usar Amigos (um apelido, sem e-mail nem senha). Sem anúncios, sem estatísticas de uso, sem cookies nas nossas páginas. A página de um link guarda seu nome, idioma, chave da sala e escolhas de exibição naquele navegador.
- Seus bancos de dados, livros, torneios privados e turmas, configurações e progresso nos treinos ficam no seu computador.
- O Assistente de IA e a conexão para outros programas de IA ficam desligados até você ativá-los. A partir daí, partes das suas partidas e livros podem ir para o serviço de IA que você escolheu.
- A internet é usada apenas pelas funções online listadas abaixo. Algumas vêm ativadas por padrão e podem ser desativadas em Configurações.

## Uma partida, análise compartilhada ou corrida de tática por link

Se você cria ou abre um link desses, nosso servidor (Cloudflare Workers) recebe:

- o nome que você digita (pode ser um apelido),
- os lances e o relógio da partida, a partida compartilhada com suas variantes, comentários, setas, linhas do motor e perguntas/respostas de quiz (com os lances que estavam no seu tabuleiro quando você respondeu e o que você escreveu sobre a pergunta), ou os exercícios, respostas, lances e tempos de uma corrida de tática,
- as mensagens de chat de uma partida ou análise compartilhada, com o nome e o horário de cada uma,
- seu endereço IP e dados do navegador, que a Cloudflare trata para entregar e proteger a conexão.

Em um quiz ou em uma corrida de tática, o anfitrião vê o que cada jogador respondeu e, no quiz, o que o jogador escreveu sobre a pergunta. O aplicativo dele guarda os nomes, as respostas e esses textos no computador dele até que ele os exclua. Para alunos, basta o primeiro nome ou um apelido.

Qualquer pessoa que tenha o link pode abri-lo, então compartilhe-o apenas com as pessoas que você deseja. Uma sala é excluída cerca de um dia após sua última atividade, quando não houver mais ninguém conectado. Cópias podem permanecer nos backups automáticos de recuperação da Cloudflare por até 30 dias. Não vendemos esses dados nem os usamos para nenhuma outra finalidade, e só examinamos o conteúdo em caso de denúncia, obrigação legal ou problema de segurança.

Base legal: fornecimento da função que você solicitou (artigo 6(1)(b) do RGPD (GDPR)) e manutenção da segurança do serviço (artigo 6(1)(f)). A Cloudflare atua como nossa operadora (processor) e pode tratar dados fora da UE, com as salvaguardas do seu contrato de tratamento de dados.

## Chat em uma partida

Somente os dois jogadores podem ler o chat de uma partida. Espectadores que abrem o link não o recebem. Ele não tem criptografia de ponta a ponta. A sala guarda as 80 mensagens mais recentes e as exclui junto com a sala, cerca de 24 horas após o último lance ou mensagem, quando não houver mais ninguém conectado. Para denunciar uma mensagem, escreva para o endereço acima com o link, o texto e o horário, antes que a sala seja excluída.

## Chat em uma análise compartilhada

Todos que têm o link podem ler o chat, inclusive quem entrar depois. Ele não tem criptografia de ponta a ponta. Ele é excluído junto com a sala. O anfitrião pode remover um participante, o que também bloqueia a sala para novos convidados. Se o anfitrião a desbloquear, qualquer pessoa com o link poderá entrar de novo. Para denunciar uma mensagem, escreva para o endereço acima com o link, o texto e o horário, antes que a sala seja excluída.

## Voz e câmera

Nada se conecta até você clicar em “Entrar na voz”. O microfone e a câmera ficam desligados até você ligá-los.

- O som e o vídeo trafegam com criptografia de ponta a ponta (DTLS-SRTP) entre os participantes. Nós não os recebemos, gravamos nem armazenamos.
- Os outros participantes da voz podem ver seu endereço IP, que revela sua região aproximada e seu provedor de internet.
- Para estabelecer a conexão, seu navegador contata os servidores STUN/TURN da Cloudflare (quando uma conexão direta é bloqueada pela sua rede, o áudio/vídeo criptografado é retransmitido pelo Cloudflare TURN), e nosso servidor repassa os dados da conexão sem armazená-los.

## Amigos, equipes, mensagens e arquivos

Somente se você criar uma conta. Você precisa ter pelo menos 16 anos e aceitar os termos de uso. Nosso servidor armazena:

- seu nome com o respectivo número, um ID de usuário aleatório, um hash da sua chave secreta, a data de criação da conta e quais termos você aceitou e quando, com a sua confirmação de idade,
- seus amigos, solicitações, usuários bloqueados, equipes, funções e convites,
- seus nomes de usuário no Lichess e no Chess.com, se você os adicionar. Seus amigos os veem, e os aplicativos deles podem consultar suas partidas públicas nesses sites,
- se você está online, ausente, em uma partida ou em uma análise compartilhada. Seus amigos e os membros das suas equipes veem essa informação, exceto as pessoas que você bloqueou, e os amigos podem entrar nessa sala ou assistir a ela,
- mensagens e convites. Eles não têm criptografia de ponta a ponta, então tecnicamente podemos acessá-los. Não os monitoramos e só os examinamos em caso de denúncia, obrigação legal ou problema de segurança. Um convite aberto de partida enviado a uma equipe chega a todos os membros. O primeiro membro a aceitar joga, e outros membros que o abrirem assistem aos lances, mas não ao chat,
- os arquivos que você envia (apenas partidas, em PGN de texto simples de até 1 MB; nosso servidor verifica o formato automaticamente antes de armazená-los), que podem ser lidos pelas pessoas daquela conversa,
- suas denúncias: motivo, seu texto e uma cópia da mensagem denunciada.

Por quanto tempo os dados são mantidos:

- conta, amigos e equipes: até você excluí-los,
- mensagens: até que elas ou a conversa sejam excluídas. Só são mantidas as cerca de 5000 mais recentes de cada conversa,
- arquivos: excluídos automaticamente após 7 dias, ou antes, se você excluir a mensagem (a mensagem com o nome do arquivo segue a regra das mensagens),
- denúncias: até serem tratadas e por no máximo 180 dias,
- o endereço IP de um novo cadastro, usado contra cadastros em massa: uma hora,
- contagens de solicitações por endereço IP, usadas contra o abuso das salas e de Amigos: cerca de um minuto,
- e-mails que você nos envia: pelo tempo necessário para tratá-los e por no máximo 12 meses, a menos que a lei exija um prazo maior.

Base legal: fornecimento da conta e das funções que você solicitou (artigo 6(1)(b)), prevenção de abusos e confirmação de idade (artigo 6(1)(f)) e tratamento de notificações de conteúdo ilegal (artigo 6(1)(c)). Um nome é obrigatório para ter uma conta. Todo o resto é opcional. Não há decisões automatizadas sobre você.

Destinatários: as pessoas com quem você se comunica, a Cloudflare como provedora de hospedagem, o Google para os e-mails enviados ao nosso endereço do Gmail, nos termos do próprio Google, e as autoridades quando a lei exigir. A Cloudflare e o Google podem tratar dados fora da UE.

## Exclusão da sua conta

Amigos → ⋮ → Excluir conta. A conta é encerrada na hora e, em poucos minutos, o servidor exclui seu nome e sua chave, as amizades e os bloqueios dos dois lados, todas as suas conversas privadas (para as duas pessoas), suas mensagens e participações em equipes, seus arquivos e as denúncias feitas por você ou sobre você. Se você for dono de uma equipe, outro membro passa a ser o dono. Se você for o último membro, ela é excluída.

O que não podemos recolher: cópias que outras pessoas já baixaram ou salvaram. Os backups automáticos de recuperação da Cloudflare expiram em até 30 dias e não são usados para restaurar contas excluídas. As salas por link são independentes da conta e expiram sozinhas.

Se você não tiver acesso ao aplicativo, escreva para o endereço acima informando seu Nome#TAG. Podemos pedir algo que mostre que a conta é sua. Nunca nos envie seu código de recuperação.

## Torneios privados e turmas

Torneios e turmas (listas de nomes de jogadores) ficam armazenados apenas no seu computador e não são enviados a nenhum lugar. Somente o Assistente de IA, se você o ativar, pode ver os nomes e o tamanho deles, e as partidas nos seus bancos de dados. Para alunos, escreva o primeiro nome ou um apelido. Você pode excluí-los no aplicativo quando quiser. “De uma equipe” copia para o torneio apenas os apelidos dos membros de uma equipe de Amigos. As partidas que você registra vão para um banco de dados da Biblioteca no seu computador. O banco permanece quando você exclui o torneio, e você o exclui separadamente.

## Feedback

O botão Feedback (no canto superior direito) envia sua mensagem ao nosso servidor somente quando você clica em Enviar: o tipo (problema, ideia, outro), seu texto, a versão e o idioma do aplicativo e o seu e-mail, apenas se você o escrever para que possamos responder. Guardamos a mensagem até que ela seja lida e tratada, e por no máximo 12 meses. Seu endereço IP é mantido por uma hora, apenas para impedir abusos (no máximo 5 mensagens por hora). Base legal: tratamento da mensagem que você escolheu enviar (artigo 6(1)(f)) e, se você informou um e-mail, o seu consentimento para receber uma resposta (artigo 6(1)(a)). Para que uma mensagem seja excluída antes desse prazo, escreva para o endereço acima.

## Assistente de IA

Desligado até você ativá-lo em Configurações, com a sua própria chave de um serviço de IA ou com um programa de IA no seu próprio computador (Ollama, LM Studio). Nada disso passa pelo nosso servidor. A chave fica em um arquivo no seu computador e vai somente para o serviço que você escolheu.

Com um serviço na internet (Google Gemini, OpenAI, Anthropic, OpenRouter ou um endereço que você digita), seu computador envia a ele:

- o que você escreve ou fala ao assistente, com as últimas 10 mensagens da conversa,
- a posição ou partida no tabuleiro, com seus jogadores, resultado e comentários,
- o que o assistente consulta para responder: por exemplo, partidas, nomes de jogadores e estatísticas dos seus bancos de dados, ou os nomes e o tamanho dos seus torneios e turmas,
- quando ele procura um livro: os nomes dos seus livros e de até 25 arquivos PDF ou EPUB do seu computador (da Área de Trabalho, de Downloads, de Documentos e das pastas de onde você abriu bancos de dados) cujo nome ou pasta mostra que são sobre xadrez. Os nomes dos seus outros arquivos não são enviados, nem os arquivos em si,
- se você escolher a opção de IA em um livro ou repertório: o texto, os lances e os comentários dele, e imagens dos seus diagramas.

O serviço aplica a própria política de privacidade e os termos da sua conta nele, e pode tratar os dados fora da UE. Com um programa de IA no seu próprio computador, nada sai dele. A conversa não é salva e desaparece quando você fecha a janela.

## Lances por voz e fala com o assistente

O microfone abre quando você clica no botão dele. Ele só abre junto com o tabuleiro se você ativar “Mãos livres” em Configurações.

- Os lances que você fala no tabuleiro (incluindo no Xadrez às Cegas) são entendidos no seu computador, com um modelo que é baixado uma única vez (com 1 clique pelo microfone do tabuleiro). O som não é salvo nem enviado a nenhum lugar, e a voz que diz os lances faz parte do aplicativo. O Ruru guarda no seu computador apenas oito números, um para cada letra do tabuleiro, para entender melhor a sua voz. “Esquecer minha voz” em Configurações os apaga.
- Quando você fala com o assistente, suas palavras viram texto no seu computador se você tiver instalado o Whisper em Configurações (o Whisper em Configurações é apenas para o chat com o Assistente de IA). Caso contrário, e na velocidade “0.2s” para lances instantâneos, o som vai para o serviço de fala do navegador em que o aplicativo roda (por exemplo, do Google ou da Microsoft), ou para o Gemini ou a OpenAI com a sua chave.

## Outros programas de IA

Desligado até você ativar em Configurações. A partir daí, programas de IA neste computador que tenham a chave do Ruru podem ler seus bancos de dados, a posição no tabuleiro, as respostas dos seus motores e os nomes dos seus livros e de arquivos PDF ou EPUB de xadrez, como descrito em “Assistente de IA”. Um programa assim normalmente envia o que lê ao próprio serviço de IA, sob a política de privacidade desse serviço. Uma alteração ou ação no aplicativo (banco de dados novo ou renomeado, repertório salvo, abrir um livro ou iniciar uma sala/partida) só é feita depois que você clica em “Permitir” no Ruru. O Ruru aceita essas conexões somente deste computador e não nos envia nada sobre elas.

## Outros serviços que o aplicativo contata

Essas solicitações saem diretamente do seu computador. Cada serviço vê seu endereço IP e aplica a própria política de privacidade.

- Lichess, ativado por padrão: os grandes torneios em andamento são verificados enquanto a janela principal está aberta (Configurações → Assistir ao vivo), e posições com até 7 peças são consultadas em tablebases de finais (Configurações → Tablebases online).
- Lichess, quando você o usa: partidas ao vivo, o login que você mesmo inicia (o token fica armazenado apenas no seu computador), partidas dos nomes de usuário que você digita, estatísticas de aberturas para as posições de um repertório que você monta.
- Chess.com, quando você o usa: partidas públicas dos nomes de usuário que você digita.
- Lichess (consultas de jogadores da FIDE), quando você o usa: o ID FIDE que você pesquisa ao se preparar para um adversário.
- GitHub e GitHub Pages (ruruchess.github.io): a verificação de nova versão, ativada por padrão (Configurações), o download de uma nova versão, que começa sozinho a menos que você o desative em Configurações (a instalação sempre espera o seu clique), o catálogo de torneios quando você abre a aba Torneios presenciais ou uma IA procura torneios para você (atualizado no máximo a cada 6 horas) e os downloads que você pede (Stockfish, Lc0, Maia, coleções de problemas, o pacote opcional do leitor de livros escaneados, o modelo para lances por voz e o programa Whisper). O Stockfish é baixado na primeira inicialização se você o deixar selecionado no instalador. O Maia-2, com o qual os bots jogam como pessoas, já vem dentro do programa; só uma cópia iniciada a partir do código-fonte o baixa, na primeira vez que você abre os bots, a menos que você tenha desligado os downloads automáticos.
- database.lichess.org, storage.lczero.org e huggingface.co (o modelo do Whisper): downloads que você pede.
- O serviço de IA que você mesmo conecta: veja “Assistente de IA”.
- lumbrasgigabase.com, chess-results.com, calendar.fide.com e translate.google.com: abrem no seu navegador apenas quando você clica nos links deles (página do banco de dados de referência ou links de torneios presenciais).
- YouTube (Google), Twitch (Amazon) e Kick, apenas quando você usa o painel Vídeo: nada se conecta até você mesmo colar um link de vídeo, pedir um vídeo ao Assistente de IA ou, em uma análise compartilhada, clicar em “Assistir” em um vídeo compartilhado pelo anfitrião ou por um participante com permissão para editar (de novo a cada novo vídeo). Os vídeos são carregados diretamente de youtube-nocookie.com, player.twitch.tv ou player.kick.com, sob a política de privacidade de cada serviço (para o YouTube: Política de Privacidade do Google em https://policies.google.com/privacy e Termos de Serviço do YouTube em https://www.youtube.com/t/terms).

## Contas de versões de teste

Uma conta do teste de Amigos anterior à versão 3.0.0 pede que você aceite os termos e confirme sua idade antes de se conectar. Em vez disso, você pode baixá-la ou excluí-la, sem aceitar.

## Seus direitos

Você pode solicitar acesso, correção, exclusão, limitação do tratamento ou portabilidade dos seus dados, e pode se opor ao tratamento deles. Amigos → ⋮ → Baixar meus dados fornece os dados da sua conta e as mensagens que você escreveu. Para qualquer outra coisa, escreva para o endereço acima. Respondemos em até um mês. Você também pode apresentar reclamação à Autoridade Helênica de Proteção de Dados (www.dpa.gr) ou à autoridade do seu país.
