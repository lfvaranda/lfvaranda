# 3. Prompts de imagem

O jeito mais fácil é usar o botão **Copiar pedido de prompts** na aba **Cenas e imagens**: ele já monta este pedido com o seu roteiro, o estilo escolhido e as cenas numeradas exatamente como o estúdio dividiu.

Para montar à mão, troque `[ESTILO]`, `[ROTEIRO]` e `[CENAS]` (uma cena por linha, numeradas: `1. E se, de repente,` …).

```text
Você escreve prompts para um gerador de imagens. O vídeo é narrado em português e ilustrado com bonequinhos palito.
Estilo de todas as imagens (comece cada prompt com este texto, igual): [ESTILO]
Roteiro completo, para manter a história e os personagens consistentes:
"""
[ROTEIRO]
"""
Para cada cena numerada abaixo, escreva um prompt em inglês, com até 40 palavras, descrevendo uma única ilustração horizontal que mostre exatamente o que a narração diz naquele momento: personagens, ação, expressão, objetos e cenário. O personagem principal é sempre o mesmo bonequinho. Nunca peça texto, letras ou números escritos na imagem.
Cenas:
[CENAS]
Responda com os prompts numerados, um por linha, agrupados em conjuntos de 24 (Conjunto A: 1–24, Conjunto B: 25–48…), sem comentários. Se não couber tudo numa resposta, pare no fim de um conjunto; eu peço para continuar.
```

## Estilos

**Clássico: preto no branco**

```text
Simple hand-drawn stick figure illustration, thick black marker lines on a clean white background, round heads with simple expressive faces, a few flat color accents, generous empty space, 16:9 composition, no text, no letters.
```

**Explainer colorido**

```text
Clean 2D stick figure explainer illustration, bold black outlines, flat pastel colors, simple background props, friendly expressive faces, YouTube explainer style, 16:9 composition, no text, no letters.
```

**Lousa com giz**

```text
Chalk drawing of stick figures on a dark green chalkboard, white and pastel chalk lines with light texture, simple props, 16:9 composition, no text, no letters.
```

## Gerando e enviando as imagens

- Gere na ordem das cenas, em formato horizontal (16:9).
- Se puder renomear, use `cena-01.png`, `cena-02.png`… O estúdio ordena pelo número no nome. Sem números, ele usa a ordem de download.
- Não precisa escrever "SET A | SCENE 001" na imagem: o estúdio não depende de texto dentro da imagem, e texto gerado por IA costuma sair torto.
- Envie todas de uma vez na aba **Cenas e imagens**. Para corrigir uma cena, clique na miniatura dela ou use ↑ e ↓ para trocar com a vizinha.
