#!/usr/bin/env bash
# Pubblica la build del front-end su https://cancello.metisnet.dev (nginx, vhost deploy/nginx/cancello.conf).
# Uso: deploy/pubblica-frontend.sh <cartella della build, es. frontend/dist>
set -euo pipefail
src=${1:?cartella della build}
[[ -f $src/index.html ]] || { echo "manca $src/index.html" >&2; exit 1; }
sudo rsync -a --delete --chmod=D755,F644 "$src"/ /var/www/cancello/
curl -fsS -o /dev/null -w 'https://cancello.metisnet.dev/ %{http_code}\n' https://cancello.metisnet.dev/
