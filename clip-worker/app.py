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
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, request, send_file

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 8192
base = Path(tempfile.mkdtemp(prefix='monetizeja-'))
executor = ThreadPoolExecutor(max_workers=1)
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
    env = {k: v for k, v in os.environ.items() if k in {'PATH', 'HOME', 'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'LANG'}}
    return subprocess.run(args, check=True, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=prazo, env=env)


def ytdlp(opcoes, url, segundos):
    return executar([sys.executable, str(Path(__file__).with_name('extrair.py')), '--ignore-config', '--no-plugin-dirs',
                     '--use-extractors', 'youtube.*,tiktok.*,instagram.*,facebook.*', '--js-runtimes', 'node',
                     '--no-remote-components', '--socket-timeout', '12', '--retries', '1', '--no-warnings',
                     *opcoes, '--', url], segundos).stdout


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


def renderizar(origem, destino, inicio, fim, copiar):
    codecs = ['-c', 'copy', '-avoid_negative_ts', 'make_zero'] if copiar else [
        '-vf', "scale='min(480,iw)':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '25',
        '-maxrate', '1600k', '-bufsize', '3200k', '-threads', '2', '-c:a', 'aac', '-b:a', '96k']
    executar(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
              '-ss', str(inicio), '-i', str(origem), '-t', str(fim - inicio), '-map', '0:v:0', '-map', '0:a?',
              *codecs, '-movflags', '+faststart', str(destino)], 100)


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


def processar(job, url, perfil, quantidade, segundos, maximo):
    pasta = base / job['id']
    job['estado'] = 'processando'
    erros = []
    try:
        pasta.mkdir()
        links = listar(url, quantidade, maximo) if perfil else [url]
        aceitos = 0
        for indice, link in enumerate(links):
            if aceitos >= quantidade or len(job['arquivos']) >= 18:
                break
            prefixo = pasta / f'fonte-{indice}'
            etapa = 'leitura'
            try:
                meta = json.loads(ytdlp(['--no-playlist', '--skip-download', '-J'], link, 40))
                informada = meta.get('duration')
                if meta.get('is_live') or (isinstance(informada, (int, float)) and informada > maximo):
                    erros.append(('duracao', f'Use um vídeo gravado de até {maximo} segundos.'))
                    continue
                etapa = 'download'
                ytdlp(['--no-playlist', '--no-part', '--max-filesize', '100M', '--downloader', 'native',
                       '-f', 'b[vcodec^=avc][acodec^=mp4a][height<=1280][protocol=https]/b[height<=1280][protocol=https]/bv[height<=1280][protocol=https]+ba[protocol=https]/b[protocol=https]',
                       '--merge-output-format', 'mp4', '-o', f'{prefixo}.%(ext)s'], link, 90)
                origem = next(f for f in pasta.glob(f'{prefixo.name}.*') if f.is_file())
                total = duracao(origem)
                if not 0 < total <= maximo + 1:
                    erros.append(('duracao', f'Use um vídeo gravado de até {maximo} segundos.'))
                    continue
                etapa = 'recorte'
                copiar = compativel_mp4(origem)
                intervalos = [(0, total)] if not segundos else [(i, min(i+segundos,total)) for i in range(0, int(total+0.999), segundos)]
                for parte, (inicio, fim) in enumerate(intervalos, 1):
                    if fim <= inicio or len(job['arquivos']) >= 18:
                        break
                    nome = f'video-{indice+1}-clipe-{parte}.mp4'
                    destino = pasta / nome
                    renderizar(origem, destino, inicio, fim, copiar)
                    job['arquivos'].append({'nome': nome, 'titulo': str(meta.get('title') or 'Vídeo')[:150], 'origem': link})
                aceitos += 1
            except (OSError, ValueError, StopIteration, subprocess.SubprocessError) as falha:
                codigo, mensagem = diagnosticar(falha, etapa)
                erros.append((codigo, mensagem))
                app.logger.warning('Lote %s: etapa=%s motivo=%s', job['id'], etapa, codigo)
                continue
            finally:
                for entrada in pasta.glob(f'{prefixo.name}.*'):
                    entrada.unlink(missing_ok=True)
        if not job['arquivos']:
            raise ValueError('Sem clipes')
        job['estado'] = 'pronto'
    except (ValueError, OSError, subprocess.SubprocessError) as falha:
        job['estado'] = 'erro'
        if erros:
            job['erro'] = next((msg for codigo, msg in erros if codigo != 'duracao'), erros[0][1])
        elif isinstance(falha, subprocess.SubprocessError):
            codigo, job['erro'] = diagnosticar(falha, 'perfil')
            app.logger.warning('Lote %s: etapa=perfil motivo=%s', job['id'], codigo)
        else:
            job['erro'] = 'Nenhum vídeo público disponível dentro do limite de duração. Confira o perfil e o limite escolhido.'
    finally:
        job['finalizado'] = time.time()


@app.before_request
def autorizar():
    if request.path == '/health':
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
    if (dados.get('tipo') not in {'perfil', 'video'} or not link_publico(url, perfil) or type(quantidade) is not int
            or not 1 <= quantidade <= 5 or type(segundos) is not int or segundos != 0 and not 10 <= segundos <= 60
            or type(maximo) is not int or not 10 <= maximo <= 180):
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
    return jsonify(estado=job['estado'], arquivos=job['arquivos'] if job['estado'] == 'pronto' else [], erro=job.get('erro'))


@app.get('/jobs/<id_job>/<nome>')
def baixar(id_job, nome):
    job = consultar(id_job)
    if job['estado'] != 'pronto' or not any(a['nome'] == nome for a in job['arquivos']):
        abort(404)
    return send_file(base / id_job / nome, mimetype='video/mp4', max_age=0)
