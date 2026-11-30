import hashlib
import hmac
import json
import os
import random
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, request, send_file

from inteligente import chat_ao_vivo, escolher_momentos, legendas_json3

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 8192
base = Path(tempfile.mkdtemp(prefix='monetizeja-'))
executor = ThreadPoolExecutor(max_workers=1)
# Limits of the free worker. Long originals are cut with stream copy, so duration costs download time, not CPU.
MAX_ORIGINAL = int(os.environ.get('MAX_ORIGINAL_SEGUNDOS', '1200'))
MAX_CLIPES = 60
PARALELOS = max(1, min(4, int(os.environ.get('DOWNLOADS_PARALELOS', '2'))))
# Smart cuts only download the chosen moments, so lives can be much longer than plain cuts.
MAX_LIVE = int(os.environ.get('MAX_LIVE_SEGUNDOS', str(6 * 3600)))
MAX_MOMENTOS = 10
FORMATO = ('b[vcodec^=avc][acodec^=mp4a][height<=1280][protocol=https]/b[height<=1280][protocol=https]/'
           'bv[height<=1280][protocol=https]+ba[protocol=https]/b[protocol=https]')


class Recusa(Exception):
    """A request the worker can explain to the user, such as a live that hasn't ended."""
lock = threading.Lock()
jobs = {}
hosts = {'www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be', 'www.tiktok.com', 'tiktok.com',
         'vm.tiktok.com', 'vt.tiktok.com', 'www.instagram.com', 'instagram.com', 'www.facebook.com',
         'facebook.com', 'm.facebook.com', 'fb.watch'}
profiles = re.compile(r'^/(?:@[\w.-]+(?:/(?:videos|shorts))?|(?:channel|c|user)/[\w.-]+(?:/(?:videos|shorts))?)/?$')
uuid = re.compile(r'^[a-f0-9-]{36}$')


def link_publico(url, perfil=False):
    if not isinstance(url, str) or len(url) > 1200 or re.search(r'[\x00-\x20\\]', url):
        return False
    try:
        u = urlsplit(url)
        if u.scheme != 'https' or u.hostname not in hosts or u.username or u.password or u.port:
            return False
    except ValueError:
        return False
    if perfil:
        return u.hostname in {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'tiktok.com', 'www.tiktok.com'} and bool(profiles.fullmatch(u.path))
    if u.hostname == 'youtu.be':
        return bool(re.fullmatch(r'/[\w-]{11}/?', u.path))
    if u.hostname.endswith('youtube.com'):
        return u.path == '/watch' or bool(re.fullmatch(r'/(?:shorts|live)/[\w-]{11}/?', u.path))
    if u.hostname.endswith('instagram.com'):
        return bool(re.match(r'^/(?:reel|p|tv)/[\w-]+', u.path))
    if u.hostname.endswith('tiktok.com'):
        return '/video/' in u.path or u.hostname in {'vm.tiktok.com', 'vt.tiktok.com'}
    return u.hostname == 'fb.watch' or bool(re.search(r'/(?:watch|share|reel|videos|video\.php)(?:/|$)', u.path))


def executar(args, prazo):
    env = {k: v for k, v in os.environ.items() if k in {'PATH', 'HOME', 'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'LANG', 'APPDATA'}}
    return subprocess.run(args, check=True, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=prazo, env=env)


# Cookies of a throwaway YouTube account, stored as a Render secret file. YouTube asks the
# WARP addresses to sign in, and these cookies answer that check. Never a personal account.
def achar_cookies():
    """The cookie secret file: the configured name, or any cookie file Render mounted."""
    preferido = Path(os.environ.get('YOUTUBE_COOKIES', '/etc/secrets/youtube-cookies.txt'))
    if preferido.is_file():
        return preferido
    pastas = [preferido.parent, Path('/etc/secrets'), Path(__file__).parent]
    for pasta in dict.fromkeys(pastas):
        try:
            candidatos = sorted(p for p in pasta.iterdir() if p.is_file() and 'cookie' in p.name.lower())
        except OSError:
            continue
        if candidatos:
            return candidatos[0]
    return preferido


def arquivos_secretos():
    try:
        return ', '.join(sorted(repr(p.name) for p in Path('/etc/secrets').iterdir())) or 'pasta vazia'
    except OSError as falha:
        return f'sem acesso ({type(falha).__name__})'


COOKIES_YOUTUBE = achar_cookies()
print(f'Arquivos secretos: {arquivos_secretos()} | cookies em {COOKIES_YOUTUBE}', flush=True)


def situacao_cookies():
    """Describe the cookie file for the startup log: presence, access and counts, never values."""
    if not COOKIES_YOUTUBE.exists():
        return 'ausente'
    try:
        linhas = COOKIES_YOUTUBE.read_text(encoding='utf-8', errors='replace').splitlines()
    except OSError as falha:
        return f'sem leitura ({type(falha).__name__})'
    cookies = [l.split('\t') for l in linhas if l and (not l.startswith('#') or l.startswith('#HttpOnly_'))]
    validos = [c for c in cookies if len(c) >= 7]
    nomes = {c[5] for c in validos if 'youtube.com' in c[0]}
    login = sorted(n for n in ('SID', '__Secure-3PSID', 'SAPISID', 'LOGIN_INFO') if n in nomes)
    cabecalho = bool(linhas) and 'Netscape' in linhas[0]
    return (f'{len(validos)} cookies, {len(nomes)} nomes do youtube.com, cabeçalho Netscape={cabecalho}, '
            f'login={",".join(login) or "nenhum"}, linhas fora do formato={len(cookies) - len(validos)}')


print(f'Cookies do YouTube: {situacao_cookies()}', flush=True)


def ytdlp(opcoes, url, segundos):
    # YouTube blocks datacenter IPs, so its requests (ffmpeg section downloads included) go
    # through the local WARP proxy started by iniciar.sh. Other sites connect directly.
    proxy = os.environ.get('YOUTUBE_PROXY', '')
    youtube = (urlsplit(url).hostname or '').endswith(('youtube.com', 'youtu.be'))
    via = ['--proxy', proxy] if proxy and youtube else []
    copia = None
    if youtube and COOKIES_YOUTUBE.is_file():
        # yt-dlp writes cookies back when it finishes; the secret file is read-only, so each
        # call works on its own copy.
        descritor, nome = tempfile.mkstemp(prefix='cookies-', suffix='.txt', dir=base)
        os.close(descritor)
        copia = Path(nome)
        shutil.copyfile(COOKIES_YOUTUBE, copia)
        via += ['--cookies', str(copia)]
    try:
        return executar([sys.executable, str(Path(__file__).with_name('extrair.py')), '--ignore-config', '--no-plugin-dirs',
                         '--use-extractors', 'youtube.*,tiktok.*,instagram.*,facebook.*', '--js-runtimes', 'node',
                         '--no-remote-components', '--socket-timeout', '12', '--retries', '1', '--no-warnings',
                         *via, *opcoes, '--', url], segundos).stdout
    finally:
        if copia:
            copia.unlink(missing_ok=True)


def listar(url, quantidade, maximo):
    meta = json.loads(ytdlp(['--flat-playlist', '--playlist-end', '36', '--skip-download', '-J'], url, 75))
    selecionaveis = []
    vistos = set()
    for item in meta.get('entries') or []:
        if not item:
            continue
        link = item.get('webpage_url') or item.get('url') or ''
        if re.fullmatch(r'[\w-]{11}', link) and 'youtube' in (meta.get('extractor') or '').lower():
            link = f'https://www.youtube.com/watch?v={link}'
        if link_publico(link) and link not in vistos and (item.get('duration') or 0) <= maximo:
            selecionaveis.append(link)
            vistos.add(link)
    # Sample additional candidates so one unavailable video doesn't stop a profile batch.
    return random.sample(selecionaveis, min(len(selecionaveis), quantidade + 3))


def duracao(arquivo):
    return float(executar(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file,pipe',
                           '-show_entries', 'format=duration', '-of', 'csv=p=0', str(arquivo)], 15).stdout)


def compativel_mp4(origem):
    info = executar(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries',
                     'stream=codec_type,codec_name', '-of', 'json', str(origem)], 15)
    streams = json.loads(info.stdout)['streams']
    videos = [s for s in streams if s.get('codec_type') == 'video']
    return bool(videos and videos[0].get('codec_name') == 'h264' and
                all(s.get('codec_name') == 'aac' for s in streams if s.get('codec_type') == 'audio'))


CODIFICAR = ['-vf', "scale='min(480,iw)':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '25',
             '-maxrate', '1600k', '-bufsize', '3200k', '-threads', '2', '-c:a', 'aac', '-b:a', '96k']


def cortar(origem, pasta, numero, segundos, total):
    """Cut the whole original in a single ffmpeg pass and return the clip file names in order."""
    copiar = compativel_mp4(origem)
    prefixo = f'video-{numero}-clipe-'
    entrada = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
               '-i', str(origem), '-map', '0:v:0', '-map', '0:a?']
    prazo = int(90 + total / 4) if copiar else int(120 + total * 3)
    if not segundos:
        destino = pasta / f'{prefixo}1.mp4'
        codecs = ['-c', 'copy'] if copiar else CODIFICAR
        executar([*entrada, *codecs, '-movflags', '+faststart', str(destino)], prazo)
        return [destino.name]
    # Stream copy splits on the nearest keyframe after each mark; re-encoding forces a keyframe on every mark.
    codecs = ['-c', 'copy'] if copiar else [*CODIFICAR, '-force_key_frames', f'expr:gte(t,n_forced*{segundos})']
    executar([*entrada, *codecs, '-f', 'segment', '-segment_time', str(segundos), '-reset_timestamps', '1',
              '-segment_start_number', '1', '-segment_format', 'mp4', '-segment_format_options', 'movflags=+faststart',
              str(pasta / f'{prefixo}%d.mp4')], prazo)
    clipes = sorted(pasta.glob(f'{prefixo}*.mp4'), key=lambda f: int(f.stem.rsplit('-', 1)[1]))
    if len(clipes) > 1 and duracao(clipes[-1]) < 2:
        clipes.pop().unlink(missing_ok=True)
    if not clipes:
        raise ValueError('Sem clipes')
    return [f.name for f in clipes]


def detalhe(falha):
    """Last yt-dlp/ffmpeg error line for the logs only, with links removed."""
    saida = str(getattr(falha, 'stderr', '') or '')
    linhas = [l for l in saida.splitlines() if 'ERROR' in l] or saida.strip().splitlines()[-1:]
    texto = re.sub(r'https?://\S+', '<url>', ' | '.join(linhas[-2:]))
    return texto[:400] or type(falha).__name__


def diagnosticar(falha, etapa):
    saida = str(getattr(falha, 'stderr', '') or '').lower()
    if 'not a bot' in saida or 'sign in' in saida or 'login required' in saida or 'requires authentication' in saida:
        return 'login', 'A plataforma exigiu login ou verificação para abrir o vídeo neste servidor.'
    if 'http error 403' in saida or 'http error 429' in saida or 'access denied' in saida:
        return 'bloqueio', 'A plataforma recusou a conexão do servidor de clipes.'
    if 'no such option' in saida or 'unrecognized arguments' in saida or 'no module named' in saida:
        return 'configuracao', 'O serviço de clipes precisa de um ajuste na configuração do importador.'
    if 'javascript runtime' in saida or 'challenge solving' in saida or 'requested format is not available' in saida:
        return 'formato', 'O importador não encontrou um formato de vídeo compatível para este link.'
    if 'unable to extract webpage video data' in saida or 'unable to extract' in saida:
        return 'extracao', 'O TikTok não entregou os dados de vídeo que o importador precisa para baixar o arquivo.'
    if 'unsupported url' in saida:
        return 'link', 'O importador não reconheceu o formato deste link.'
    if isinstance(falha, subprocess.TimeoutExpired):
        return 'tempo', 'O servidor excedeu o tempo limite ao processar o vídeo.'
    if etapa == 'recorte':
        return 'recorte', 'O vídeo chegou ao servidor, mas não pôde ser recortado.'
    if isinstance(falha, StopIteration):
        return 'sem_arquivo', 'O importador terminou o download sem gravar um arquivo de vídeo.'
    if isinstance(falha, json.JSONDecodeError):
        return 'metadados', 'O importador devolveu metadados inválidos.'
    if 'http error ' in saida and (codigo := re.search(r'http error (\d{3})', saida)):
        return 'http', f'A plataforma recusou a leitura do vídeo (HTTP {codigo[1]}).'
    if 'webpage' in saida or 'download' in saida:
        return 'midia', f'O importador falhou na etapa de {etapa} do vídeo.'
    classe = type(falha).__name__
    return 'indisponivel', f'O importador falhou em {etapa} ({classe}).'


def limite_texto(maximo):
    return f'{maximo // 60} minutos' if maximo % 60 == 0 and maximo >= 120 else f'{maximo} segundos'


def baixar_e_cortar(job, pasta, indice, link, segundos, maximo):
    """Download one original and publish its clips to the job. Returns (code, message) on failure."""
    prefixo = pasta / f'fonte-{indice}'
    etapa = 'download'
    try:
        # One yt-dlp call reads metadata, rejects lives and long videos before downloading, then downloads.
        saida = ytdlp(['--no-playlist', '--no-simulate', '-J', '--no-part', '--downloader', 'native',
                       '--match-filters', f'!is_live & duration <=? {maximo}', '--max-filesize', '700M',
                       '-f', FORMATO, '--merge-output-format', 'mp4', '-o', f'{prefixo}.%(ext)s'], link, 120 + maximo // 2)
        meta = json.loads(saida.strip().splitlines()[-1])
        arquivos = [f for f in pasta.glob(f'{prefixo.name}.*') if f.is_file()]
        if not arquivos:
            # A rejected filter still prints the metadata, just without downloading the file.
            informada = meta.get('duration')
            if meta.get('is_live') or (isinstance(informada, (int, float)) and informada > maximo):
                return 'duracao', f'Use um vídeo gravado de até {limite_texto(maximo)}.'
            raise StopIteration
        origem = arquivos[0]
        total = duracao(origem)
        if not 0 < total <= maximo + 1:
            return 'duracao', f'Use um vídeo gravado de até {limite_texto(maximo)}.'
        etapa = 'recorte'
        nomes = cortar(origem, pasta, indice + 1, segundos, total)
        titulo = str(meta.get('title') or 'Vídeo')[:150]
        with lock:
            for nome in nomes:
                if len(job['arquivos']) >= MAX_CLIPES:
                    (pasta / nome).unlink(missing_ok=True)
                    continue
                job['arquivos'].append({'nome': nome, 'titulo': titulo, 'origem': link})
        return None
    except (OSError, ValueError, StopIteration, subprocess.SubprocessError) as falha:
        codigo, mensagem = diagnosticar(falha, etapa)
        app.logger.warning('Lote %s: etapa=%s motivo=%s detalhe=%s', job['id'], etapa, codigo, detalhe(falha))
        return codigo, mensagem
    finally:
        for entrada in pasta.glob(f'{prefixo.name}.*'):
            entrada.unlink(missing_ok=True)


def ler_sinais(meta, url, pasta):
    """Download captions and the chat replay (when the video has them) and parse them."""
    automaticas = meta.get('automatic_captions') or {}
    manuais = meta.get('subtitles') or {}
    idioma = next((k for k in automaticas if k.endswith('-orig')), None) or next(
        (k for k in ('pt-BR', 'pt', 'en') if k in manuais or k in automaticas), None)
    idiomas = [i for i in (idioma, 'live_chat' if 'live_chat' in manuais else None) if i]
    if idiomas:
        try:
            ytdlp(['--no-playlist', '--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', ','.join(idiomas),
                   '--sub-format', 'json3/best', '--load-info-json', str(pasta / 'info.json'), '-o', str(pasta / 'sinais.%(ext)s')],
                  url, 240)
        except subprocess.SubprocessError as falha:
            # A slow chat replay shouldn't sink the batch: whatever was saved is still used.
            app.logger.warning('Sinais incompletos: %s', detalhe(falha))
    legendas = []
    for arquivo in pasta.glob('sinais.*.json3'):
        legendas = legendas_json3(arquivo.read_text(encoding='utf-8', errors='replace'))
        break
    chat = []
    for arquivo in pasta.glob('sinais.live_chat.json'):
        with arquivo.open(encoding='utf-8', errors='replace') as linhas:
            chat = chat_ao_vivo(linhas)
    return legendas, chat


def processar_inteligente(job, url, quantidade, segundos):
    pasta = base / job['id']
    job['estado'] = 'processando'
    job['etapa'] = 'Lendo os dados da live…'
    job['passo'] = 1
    etapa = 'leitura'
    try:
        pasta.mkdir()
        saida = ytdlp(['--no-playlist', '--skip-download', '-J'], url, 60)
        (pasta / 'info.json').write_text(saida, encoding='utf-8')
        meta = json.loads(saida)
        if meta.get('is_live') or meta.get('live_status') in {'is_live', 'is_upcoming', 'post_live'}:
            raise Recusa('A live ainda não terminou de ser processada pela plataforma. Use o link quando a gravação estiver disponível.')
        total = meta.get('duration') or 0
        if not 0 < total <= MAX_LIVE:
            raise Recusa(f'Use uma live ou vídeo gravado de até {MAX_LIVE // 3600} horas.')
        job['duracao'] = total
        job['etapa'] = 'Lendo legendas, chat e trechos mais repetidos…'
        job['passo'] = 2
        legendas, chat = ler_sinais(meta, url, pasta)
        job['etapa'] = 'Escolhendo os melhores momentos…'
        job['passo'] = 3
        momentos = escolher_momentos(total, quantidade, segundos, meta.get('heatmap') or (), legendas, chat)
        if not momentos:
            raise Recusa('Este vídeo não tem legendas, chat nem dados de "mais repetidos" para o corte inteligente. Use Cortar por duração.')
        etapa = 'download'
        job['passo'] = 4
        for numero, momento in enumerate(momentos, 1):
            job['etapa'] = f'Baixando o momento {numero} de {len(momentos)}…'
            prefixo = pasta / f'trecho-{numero}'
            try:
                ytdlp(['--no-playlist', '--no-part', '--load-info-json', str(pasta / 'info.json'),
                       '--download-sections', f"*{momento['inicio']}-{momento['fim']}", '-f', FORMATO,
                       '--merge-output-format', 'mp4', '-o', f'{prefixo}.%(ext)s'], url, 150)
                origem = next(f for f in pasta.glob(f'{prefixo.name}.*') if f.is_file())
                nome = f'video-1-clipe-{numero}.mp4'
                executar(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
                          '-i', str(origem), '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart',
                          str(pasta / nome)], 60)
                with lock:
                    job['arquivos'].append({'nome': nome, 'origem': url, 'nota': momento['nota'], 'inicio': momento['inicio'],
                                            'titulo': f"{momento['titulo']} ({momento_texto(momento['inicio'])})"[:150]})
            except (OSError, StopIteration, subprocess.SubprocessError) as falha:
                codigo, _ = diagnosticar(falha, etapa)
                app.logger.warning('Lote %s: momento=%s motivo=%s detalhe=%s', job['id'], numero, codigo, detalhe(falha))
            finally:
                for entrada in pasta.glob(f'{prefixo.name}.*'):
                    entrada.unlink(missing_ok=True)
        if not job['arquivos']:
            raise Recusa('Não consegui baixar os momentos escolhidos. Tente novamente em alguns minutos.')
        job['estado'] = 'pronto'
    except Recusa as recusa:
        job['estado'] = 'erro'
        job['erro'] = str(recusa)
    except (ValueError, OSError, subprocess.SubprocessError) as falha:
        codigo, job['erro'] = diagnosticar(falha, etapa)
        job['estado'] = 'erro'
        app.logger.warning('Lote %s: inteligente etapa=%s motivo=%s detalhe=%s', job['id'], etapa, codigo, detalhe(falha))
    finally:
        job.pop('etapa', None)
        job.pop('passo', None)
        job['finalizado'] = time.time()


def momento_texto(segundos):
    h, resto = divmod(int(segundos), 3600)
    return f'{h}h{resto // 60:02d}' if h else f'{resto // 60}:{resto % 60:02d}'


def processar(job, url, perfil, quantidade, segundos, maximo):
    pasta = base / job['id']
    job['estado'] = 'processando'
    erros = []
    try:
        pasta.mkdir()
        links = listar(url, quantidade, maximo) if perfil else [url]
        candidatos = iter(enumerate(links))
        aceitos = 0
        # Downloads are network-bound, so a few originals run at once; extra candidates replace failures.
        with ThreadPoolExecutor(max_workers=min(PARALELOS, quantidade)) as pool:
            ativos = {}

            def iniciar_proximo():
                if aceitos + len(ativos) >= quantidade or len(job['arquivos']) >= MAX_CLIPES:
                    return False
                proximo = next(candidatos, None)
                if proximo is None:
                    return False
                indice, link = proximo
                ativos[pool.submit(baixar_e_cortar, job, pasta, indice, link, segundos, maximo)] = indice
                return True

            while len(ativos) < min(PARALELOS, quantidade) and iniciar_proximo():
                pass
            while ativos:
                feitos, _ = wait(ativos, return_when=FIRST_COMPLETED)
                for feito in feitos:
                    ativos.pop(feito)
                    falha = feito.result()
                    if falha:
                        erros.append(falha)
                    else:
                        aceitos += 1
                while len(ativos) < min(PARALELOS, quantidade) and iniciar_proximo():
                    pass
        if not job['arquivos']:
            raise ValueError('Sem clipes')
        job['estado'] = 'pronto'
    except (ValueError, OSError, subprocess.SubprocessError) as falha:
        job['estado'] = 'erro'
        if erros:
            job['erro'] = next((msg for codigo, msg in erros if codigo != 'duracao'), erros[0][1])
        elif isinstance(falha, subprocess.SubprocessError):
            codigo, job['erro'] = diagnosticar(falha, 'perfil')
            app.logger.warning('Lote %s: etapa=perfil motivo=%s detalhe=%s', job['id'], codigo, detalhe(falha))
        else:
            job['erro'] = 'Nenhum vídeo público disponível dentro do limite de duração. Confira o perfil e o limite escolhido.'
    finally:
        job['finalizado'] = time.time()


def assinatura(id_job, nome, conta, expira):
    chave = os.environ.get('CLIP_WORKER_TOKEN', '').encode()
    return hmac.new(chave, f'{id_job}/{nome}/{conta}/{expira}'.encode(), hashlib.sha256).hexdigest()


@app.before_request
def autorizar():
    if request.path == '/health' or request.path.startswith('/d/'):
        return
    chave = os.environ.get('CLIP_WORKER_TOKEN', '')
    recebido = request.headers.get('Authorization', '')
    if len(chave) < 32 or not secrets.compare_digest(recebido, 'Bearer ' + chave):
        abort(401)
    if not uuid.fullmatch(request.headers.get('X-Studio-Account', '')):
        abort(403)


@app.get('/health')
def health():
    return {'ok': True}


@app.post('/jobs')
def iniciar():
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict):
        return {'erro': 'Pedido inválido.'}, 400
    perfil = dados.get('tipo') == 'perfil'
    url = dados.get('url')
    quantidade = dados.get('quantidade', 3) if perfil else 1
    segundos = dados.get('segundos')
    maximo = dados.get('maximo')
    inteligente = dados.get('modo') == 'inteligente'
    momentos = dados.get('momentos')
    if inteligente and (dados.get('tipo') != 'video' or not link_publico(url) or type(momentos) is not int
                        or not 1 <= momentos <= MAX_MOMENTOS or type(segundos) is not int or not 10 <= segundos <= 90):
        return {'erro': 'O corte inteligente aceita o link de um vídeo ou live gravada, de 1 a 10 momentos de 10 a 90 segundos.'}, 400
    if not inteligente and (dados.get('tipo') not in {'perfil', 'video'} or not link_publico(url, perfil) or type(quantidade) is not int
            or not 1 <= quantidade <= 5 or type(segundos) is not int or segundos != 0 and not 10 <= segundos <= 60
            or type(maximo) is not int or not 10 <= maximo <= MAX_ORIGINAL):
        return {'erro': 'Use um perfil público do YouTube ou TikTok, ou um link direto de vídeo compatível. Confira os limites de duração.'}, 400
    conta = request.headers['X-Studio-Account']
    with lock:
        for id_job, anterior in list(jobs.items()):
            if time.time() - anterior.get('finalizado', time.time()) > 3600:
                jobs.pop(id_job)
                shutil.rmtree(base / id_job, ignore_errors=True)
        ativos = [j for j in jobs.values() if j['estado'] in {'fila', 'processando'}]
        if any(j['conta'] == conta for j in ativos) or len(ativos) >= 6 or len(jobs) >= 12:
            return {'erro': 'A fila de clipes está ocupada. Aguarde o lote atual terminar.'}, 429
        job = {'id': secrets.token_hex(16), 'conta': conta, 'estado': 'fila', 'arquivos': []}
        jobs[job['id']] = job
        if inteligente:
            executor.submit(processar_inteligente, job, url, momentos, segundos)
        else:
            executor.submit(processar, job, url, perfil, quantidade, segundos, maximo)
    return {'id': job['id']}, 202


def consultar(id_job):
    job = jobs.get(id_job)
    if not job or job['conta'] != request.headers['X-Studio-Account'] or time.time() - job.get('finalizado', time.time()) > 3600:
        abort(404)
    return job


@app.get('/jobs/<id_job>')
def situacao(id_job):
    job = consultar(id_job)
    # Finished clips are listed while the batch is still running, so the portal can download them right away.
    with lock:
        arquivos = list(job['arquivos']) if job['estado'] != 'erro' else []
    return jsonify(estado=job['estado'], arquivos=arquivos, erro=job.get('erro'), etapa=job.get('etapa'),
                   passo=job.get('passo'), duracao=job.get('duracao'))


@app.get('/d/<id_job>/<nome>')
def baixar_assinado(id_job, nome):
    """Direct download for the browser, authorized by a short-lived signature issued by the portal."""
    conta = request.args.get('conta', '')
    expira = request.args.get('exp', '')
    sig = request.args.get('sig', '')
    if (not os.environ.get('CLIP_WORKER_TOKEN') or not uuid.fullmatch(conta) or not expira.isdigit()
            or int(expira) < time.time() or not re.fullmatch(r'[a-f0-9]{64}', sig)
            or not secrets.compare_digest(sig, assinatura(id_job, nome, conta, expira))):
        abort(403)
    job = jobs.get(id_job)
    if not job or job['conta'] != conta or not any(a['nome'] == nome for a in job['arquivos']):
        abort(404)
    resposta = send_file(base / id_job / nome, mimetype='video/mp4', max_age=0, conditional=True)
    resposta.headers['Access-Control-Allow-Origin'] = os.environ.get('PORTAL_ORIGIN', '*')
    resposta.headers['Access-Control-Expose-Headers'] = 'Content-Length, Content-Range'
    return resposta


@app.get('/jobs/<id_job>/<nome>')
def baixar(id_job, nome):
    job = consultar(id_job)
    if job['estado'] != 'pronto' or not any(a['nome'] == nome for a in job['arquivos']):
        abort(404)
    return send_file(base / id_job / nome, mimetype='video/mp4', max_age=0)
