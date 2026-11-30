"""Keep the WARP tunnel IPv4-only: YouTube is harsher with the WARP IPv6 range.

Rewrites a wgcf profile in place, dropping IPv6 values from Address, AllowedIPs and DNS.
"""
import sys
from pathlib import Path

arquivo = Path(sys.argv[1])
saida = []
for linha in arquivo.read_text(encoding='utf-8').splitlines():
    chave, igual, valor = linha.partition('=')
    if igual and chave.strip() in {'Address', 'AllowedIPs', 'DNS'}:
        valores = [v.strip() for v in valor.split(',') if v.strip() and ':' not in v]
        if not valores:
            continue
        linha = f'{chave.strip()} = {", ".join(valores)}'
    saida.append(linha)
arquivo.write_text('\n'.join(saida) + '\n', encoding='utf-8')
