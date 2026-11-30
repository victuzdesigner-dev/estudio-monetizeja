"""Pick the best moments of a long video, usually a finished live, from free signals.

Every signal is optional: YouTube's "most replayed" heatmap, the live chat replay and the
captions. The analysis never downloads the video itself; only the chosen moments are fetched.
"""
import json
import re

# Reactions in speech or chat. Auto captions have no punctuation, so words carry the signal.
REACOES = re.compile(
    r'\b(?:k{3,}|(?:ha){2,}h?|(?:rs){2,}|caramba|caraca|meu deus|nossa senhora|socorro|n[aã]o acredito|'
    r'que isso|olha isso|absurdo|incr[ií]vel|surreal|eita|vixe|uau|wow|omg|lol|lmao|insano|brabo|gol)\b', re.I)
MARCADORES = re.compile(r'\[(?:risos|risadas|aplausos|gritos|laughter|applause|cheering)\]', re.I)
EMOJIS = re.compile('[\U0001F602\U0001F923\U0001F525\U0001F631\U0001F62E\U0001F44F\U0001F4A5\U0001F92F❤]')
PESOS = (('calor', 3.0), ('conversa', 2.0), ('reacao', 1.5), ('fala', 0.4))


def legendas_json3(texto):
    """Caption events from a YouTube json3 file as (start, end, text) in seconds."""
    eventos = []
    for evento in json.loads(texto).get('events') or []:
        frase = ' '.join(''.join(s.get('utf8', '') for s in evento.get('segs') or []).split())
        if not frase:
            continue
        inicio = evento.get('tStartMs', 0) / 1000
        eventos.append((inicio, inicio + evento.get('dDurationMs', 0) / 1000, frase))
    return eventos


def chat_ao_vivo(linhas):
    """Messages of a yt-dlp live chat replay file (one JSON object per line) as (second, text)."""
    mensagens = []
    for linha in linhas:
        try:
            replay = json.loads(linha).get('replayChatItemAction') or {}
            momento = int(replay['videoOffsetTimeMsec']) / 1000
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
        for acao in replay.get('actions') or []:
            item = ((acao.get('addChatItemAction') or {}).get('item') or {})
            mensagem = item.get('liveChatTextMessageRenderer') or item.get('liveChatPaidMessageRenderer')
            if not mensagem:
                continue
            partes = []
            for trecho in (mensagem.get('message') or {}).get('runs') or []:
                emoji = trecho.get('emoji') or {}
                partes.append(trecho.get('text') or emoji.get('emojiId') or '')
            mensagens.append((momento, ''.join(partes)))
    return mensagens


def _acumulado(valores):
    soma = [0.0]
    for valor in valores:
        soma.append(soma[-1] + valor)
    return soma


def _tempo(segundos):
    h, resto = divmod(int(segundos), 3600)
    return f'{h}:{resto // 60:02d}:{resto % 60:02d}' if h else f'{resto // 60}:{resto % 60:02d}'


def _limpar(frase):
    """Caption text without [sound] tags and the >> speaker-change marks."""
    return ' '.join(re.sub(r'\[[^\]]*\]|>>', ' ', frase).split())


def _titulo(legendas, inicio, fim):
    """Use the line said right before the first reaction (the punchline), or the opening line."""
    janela = [(a, f) for a, b, f in legendas if b > inicio and a < fim]
    reacoes = [a for a, f in janela if a >= inicio + 2 and (MARCADORES.search(f) or REACOES.search(f))]
    if reacoes:
        texto = ' '.join(_limpar(f) for a, f in janela if a < reacoes[0])
        frases = [s for s in re.split(r'(?<=[.!?])\s+', texto) if len(s.split()) >= 3]
        texto = frases[-1] if frases else texto
        palavras = texto.split()[-12:]
    else:
        palavras = ' '.join(_limpar(f) for _, f in janela).split()[:12]
    if len(palavras) < 3:
        return f'Momento em {_tempo(inicio)}'
    texto = ' '.join(palavras).rstrip(',;:')
    return texto[:1].upper() + texto[1:]


def escolher_momentos(duracao, quantidade, segundos, heatmap=(), legendas=(), chat=(), passo=5, atraso_chat=8):
    """Return up to `quantidade` non-overlapping moments as dicts with inicio, fim, nota and titulo.

    Each signal is summed over a window of the clip length, normalized by its best window and
    weighted. Chat reacts a few seconds after the moment, so it is shifted back by `atraso_chat`.
    Returns an empty list when the video carries no usable signal besides plain speech.
    """
    n = int(duracao)
    if n < segundos + 1:
        return []
    serie = {nome: [0.0] * (n + 1) for nome, _ in PESOS}
    for faixa in heatmap or ():
        for s in range(max(0, int(faixa['start_time'])), min(n, int(faixa['end_time'])) + 1):
            serie['calor'][s] = max(serie['calor'][s], float(faixa['value']))
    for inicio, fim, frase in legendas:
        for s in range(max(0, int(inicio)), min(n, int(fim)) + 1):
            serie['fala'][s] = 1.0
        pontos = len(REACOES.findall(frase)) + 2 * len(MARCADORES.findall(frase))
        if pontos and 0 <= int(inicio) <= n:
            serie['reacao'][int(inicio)] += pontos
    for momento, texto in chat:
        s = int(momento - atraso_chat)
        if 0 <= s <= n:
            serie['conversa'][s] += 1 + len(REACOES.findall(texto)) + len(EMOJIS.findall(texto))

    # Long videos usually open with waiting screens and greetings; skip the first minute.
    primeiro = 60 if n > 600 else 0
    janelas = list(range(primeiro, n - segundos + 1, passo))
    sinais = []
    for nome, peso in PESOS:
        acumulado = _acumulado(serie[nome])
        valores = [acumulado[t + segundos] - acumulado[t] for t in janelas]
        maior = max(valores, default=0)
        if maior > 0:
            sinais.append((nome, peso, [v / maior for v in valores]))
    if not any(nome != 'fala' for nome, _, _ in sinais):
        return []
    notas = [sum(peso * valores[i] for _, peso, valores in sinais) for i in range(len(janelas))]

    # Keep moments apart so neighbouring windows of the same peak don't become two clips.
    distancia = max(2 * segundos, 90)
    # Weak windows are left out: fewer real highlights beat a full list padded with filler.
    corte = 0.2 * max(notas)
    escolhidos = []
    for i in sorted(range(len(janelas)), key=lambda i: -notas[i]):
        t = janelas[i]
        if notas[i] <= corte:
            break
        if all(abs(t - outro) >= distancia for outro, _ in escolhidos):
            escolhidos.append((t, notas[i]))
            if len(escolhidos) == quantidade:
                break

    inicios = sorted(a for a, _, _ in legendas)
    finais = sorted(b for _, b, _ in legendas)
    maior_nota = max(nota for _, nota in escolhidos)
    momentos = []
    for t, nota in sorted(escolhidos):
        # Start at the beginning of a sentence and end after one, so the clip doesn't cut a word.
        perto = [a for a in inicios if t - 6 <= a <= t + 4]
        inicio = max(0.0, min(perto, key=lambda a: abs(a - t)) if perto else float(t))
        alvo = inicio + segundos
        fins = [b for b in finais if alvo - 6 <= b <= alvo + 3]
        fim = min(float(n), max(fins) if fins else alvo)
        momentos.append({'inicio': round(inicio, 2), 'fim': round(fim, 2), 'nota': round(100 * nota / maior_nota),
                         'titulo': _titulo(legendas, inicio, fim)})
    return momentos
