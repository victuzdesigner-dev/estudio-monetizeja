#!/bin/sh
# Opens Cloudflare WARP as a local HTTP proxy for YouTube requests, then starts the worker.
# Set WARP=0 to disable it. If WARP can't start, the worker runs without a proxy as before.
# A residential proxy set in YOUTUBE_PROXY (http://user:password@host:port) takes priority.
if [ -n "$YOUTUBE_PROXY" ]; then
  echo "Proxy residencial ativo para o YouTube"
elif [ "${WARP:-1}" = "1" ] && command -v wgcf >/dev/null && command -v wireproxy >/dev/null; then
  pasta="$(mktemp -d)"
  if (cd "$pasta" && wgcf register --accept-tos >/dev/null 2>&1 && wgcf generate >/dev/null 2>&1) \
     && python warp_ipv4.py "$pasta/wgcf-profile.conf"; then
    { cat "$pasta/wgcf-profile.conf"; printf '\n[http]\nBindAddress = 127.0.0.1:40001\n'; } > "$pasta/wireproxy.conf"
    wireproxy -s -c "$pasta/wireproxy.conf" &
    export YOUTUBE_PROXY="http://127.0.0.1:40001"
    echo "WARP ativo: o YouTube sai pelo proxy local"
  else
    echo "WARP indisponível: o worker segue sem proxy"
  fi
fi
exec gunicorn --workers 1 --threads 6 --bind "0.0.0.0:${PORT:-8080}" app:app
