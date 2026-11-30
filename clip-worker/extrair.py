import ipaddress
import socket
import sys
from urllib.parse import urlsplit

import yt_dlp

# Keep extractor redirects and media DNS resolution off the worker's private network.
resolve = socket.getaddrinfo


def proxy_local():
    """The only private host allowed: the local WARP proxy given to yt-dlp with --proxy."""
    argumentos = sys.argv[1:]
    for indice, valor in enumerate(argumentos[:-1]):
        if valor == '--proxy':
            host = urlsplit(argumentos[indice + 1]).hostname
            return host if host in {'127.0.0.1', 'localhost'} else None
    return None


LIBERADO = proxy_local()


def public_address(host, *args, **kwargs):
    addresses = resolve(host, *args, **kwargs)
    if LIBERADO and host == LIBERADO:
        return addresses
    if not addresses or any(not ipaddress.ip_address(addr[4][0].split('%')[0]).is_global for addr in addresses):
        raise socket.gaierror('Destination outside the public network')
    return addresses


socket.getaddrinfo = public_address
yt_dlp.main()
