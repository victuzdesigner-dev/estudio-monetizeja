"""Build step: install wgcf and wireproxy, pinned by version and SHA-256.

They turn Cloudflare WARP into a local HTTP proxy without root, so YouTube requests leave
through WARP instead of the hosting provider's datacenter IP, which YouTube blocks.
"""
import hashlib
import io
import tarfile
import urllib.request
from pathlib import Path

DESTINO = Path('/usr/local/bin')
FERRAMENTAS = [
    ('wgcf', 'https://github.com/ViRb3/wgcf/releases/download/v2.3.1/wgcf_2.3.1_linux_amd64',
     '4fb7a136aa470ece11d17949c7db07b040ec9c604742dc8680bcf1889f85d0c8', None),
    ('wireproxy', 'https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_amd64.tar.gz',
     'e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c', 'wireproxy'),
]

for nome, url, esperado, membro in FERRAMENTAS:
    with urllib.request.urlopen(url, timeout=60) as resposta:
        dados = resposta.read()
    obtido = hashlib.sha256(dados).hexdigest()
    if obtido != esperado:
        raise SystemExit(f'{nome}: checksum inesperado ({obtido})')
    if membro:
        with tarfile.open(fileobj=io.BytesIO(dados)) as pacote:
            dados = pacote.extractfile(membro).read()
    alvo = DESTINO / nome
    alvo.write_bytes(dados)
    alvo.chmod(0o755)
    print(f'{nome} instalado')
