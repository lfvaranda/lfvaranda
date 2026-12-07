# Estúdio Palito

Do roteiro ao vídeo de bonequinho palito, tudo no navegador. Você escreve (ou pede ao Claude) o roteiro, gera as imagens e a narração onde preferir, e o estúdio monta o vídeo: divide o texto em cenas, sincroniza cada imagem com a fala, aplica movimento de câmera e exporta um MP4 pronto para o YouTube.

Inspirado no fluxo de vídeos "E se…?" com bonequinho palito (tema → roteiro → voz → prompts de imagem → montagem), mas sem depender de OCR, de programas instalados nem de enviar arquivos para servidores.

## O que ele faz

- **Roteiro**: com Claude (quando a página está aberta no Claude) sugere temas e escreve a narração em português do Brasil; sem Claude, copia pedidos prontos para colar no ChatGPT, Gemini ou Claude.
- **Cenas**: divide o roteiro em cenas de 1,5 a 5 segundos, sempre cortando no fim de frases, vírgulas ou conjunções. Uma linha em branco ou o caractere `|` forçam um corte.
- **Prompts de imagem**: um prompt em inglês por cena, no estilo escolhido (palito clássico, explainer colorido, lousa ou o seu), copiáveis em conjuntos de 24.
- **Imagens**: arraste todas de uma vez. A ordem vem do número no nome do arquivo (`cena-01.png`, `scene 7.jpg`…) ou, se não houver números, da ordem de download. Dá para trocar a imagem de qualquer cena e passá-la para a cena vizinha. Cenas sem imagem usam um rascunho desenhado na hora.
- **Narração**: envie o áudio (MP3, WAV, M4A, OGG; pode ser em partes). O estúdio encontra as pausas da fala e encaixa cada corte de cena na pausa certa.
- **Prévia e linha do tempo**: reprodução com o áudio, tira de filme com a forma de onda, zoom e ajuste dos cortes arrastando com o mouse.
- **Vídeo**: MP4 (H.264) em 1080p ou 720p, 30 quadros por segundo, com efeito Ken Burns (aproximar, afastar, panorâmicas) sem repetir o mesmo movimento em seguida. Também copia as legendas em SRT.

## Como usar

1. **Roteiro**: escolha um tema e escreva ou gere o texto. Ele precisa ser exatamente o que será narrado.
2. **Cenas e imagens**: crie os prompts, gere as imagens no Google Flow, Gemini, ChatGPT ou outro gerador, na ordem das cenas, e envie os arquivos.
3. **Narração**: copie as instruções de voz e o texto, gere o áudio (por exemplo no Google AI Studio, na geração de fala) ou grave a sua voz, e envie o arquivo.
4. **Vídeo**: confira a prévia, escolha a resolução e gere. Mantenha a aba aberta até terminar.

O roteiro, os prompts e as configurações ficam salvos no aparelho. Imagens, áudio e vídeo ficam só na memória da página: ao recarregar, envie de novo.

## Como a sincronização funciona

1. Mede a energia do áudio a cada 10 ms e acha os trechos de silêncio com um limiar que se adapta ao volume da gravação.
2. Estima quanto tempo cada cena leva pelo número de sílabas e pela pontuação.
3. Escolhe, com programação dinâmica, qual pausa corresponde a cada corte: o corte vai para a pausa mais próxima do esperado, com preferência por pausas longas onde o texto tem ponto final.
4. Cortes sem pausa clara são distribuídos pelo tempo de fala, proporcional às sílabas.
5. A imagem nova entra pouco antes da próxima frase começar.

Em testes com narração sintética (espeak-ng, velocidades variadas), 96% a 100% dos cortes ficaram a até 0,3 s do início real da frase. Se precisar, o controle "Trocar as imagens" adianta ou atrasa todos os cortes, e cada divisa pode ser arrastada na linha do tempo.

## Sem Claude

A pasta [`prompts/`](prompts/) tem os mesmos pedidos que a página usa, para colar em qualquer IA:

- [`1-temas.md`](prompts/1-temas.md): 12 ideias de temas.
- [`2-roteiro.md`](prompts/2-roteiro.md): a narração completa.
- [`3-prompts-de-imagem.md`](prompts/3-prompts-de-imagem.md): um prompt por cena, em conjuntos de 24.
- [`4-voz.md`](prompts/4-voz.md): instruções para o gerador de voz.

## Onde funciona

A exportação usa WebCodecs, que funciona melhor no Chrome ou no Edge, no computador. Em outros navegadores a prévia funciona, mas a geração do vídeo pode não estar disponível.

Para usar fora do Claude, sirva esta pasta e abra no navegador:

```sh
cd estudio-palito
python3 -m http.server 8000   # depois abra http://localhost:8000
```

Fora do Claude, os botões de escrever com IA dão lugar aos pedidos para copiar.

## Sobre monetização

Desde julho de 2025, o YouTube trata conteúdo produzido em massa e repetitivo como "conteúdo inautêntico", que não é monetizado. O estúdio acelera a parte mecânica; o que faz o canal crescer continua sendo seu: temas bem escolhidos, roteiro revisado com fatos conferidos, sua voz ou uma direção de voz cuidadosa, e variedade entre os vídeos.

## Arquivos

| Arquivo | O que é |
| --- | --- |
| `index.html` | a página (estilos e estrutura) |
| `app.js` | interface, prévia, linha do tempo, Claude e exportação |
| `motor.js` | divisão em cenas, detecção de pausas, sincronização e câmera (sem dependências; roda também no Node) |
| `desenhos.js` | rascunhos de bonequinho palito para cenas sem imagem |
| `prompts/` | pedidos prontos para outras IAs |
| `testes/` | testes do motor, da sincronia e de ponta a ponta |

## Testes

```sh
node --test testes/*.test.mjs        # motor: cenas, sincronia, câmera, SRT
node testes/sincronia-espeak.mjs     # sincronia com narração gerada pelo espeak-ng
node testes/ponta-a-ponta.cjs        # navegador: imagens, narração, vídeo e ffprobe
```

O teste de ponta a ponta precisa do Playwright com Chromium, do espeak-ng e do ffmpeg. Ele abre a página, envia 20 imagens e uma narração, confere a sincronia, gera o vídeo, verifica o arquivo com o ffprobe e repete o fluxo com um Claude simulado. Sem acesso ao jsDelivr, aponte `MEDIABUNNY` para uma cópia local de `mediabunny.min.mjs`.

## Bibliotecas

O MP4 é gravado com o [Mediabunny](https://mediabunny.dev/) 1.66.2 (licença [MPL-2.0](https://mozilla.org/MPL/2.0/)), carregado do jsDelivr só na hora de gerar o vídeo. As fontes Gochi Hand e Figtree vêm do Google Fonts. Fora isso, não há dependências.
