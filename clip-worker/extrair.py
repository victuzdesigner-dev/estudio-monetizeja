import ipaddress
import socket

import yt_dlp

# Keep extractor redirects and media DNS resolution off the worker's private network.
resolve = socket.getaddrinfo


def public_address(*args, **kwargs):
    addresses = resolve(*args, **kwargs)
    if not addresses or any(not ipaddress.ip_address(addr[4][0].split('%')[0]).is_global for addr in addresses):
        raise socket.gaierror('Destination outside the public network')
    return addresses


socket.getaddrinfo = public_address
yt_dlp.main()
