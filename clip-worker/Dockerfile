FROM node:22-bookworm-slim AS javascript
FROM python:3.12-slim-bookworm
COPY --from=javascript /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/clipes
COPY clip-worker/ferramentas.py ./
RUN python ferramentas.py
COPY clip-worker/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY clip-worker/ .
RUN useradd --system --create-home clipes
USER clipes
CMD ["sh", "iniciar.sh"]
