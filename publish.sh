#!/bin/bash
# Nasadí složku web/ na GitHub Pages (větev gh-pages). Spuštění: ./publish.sh
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
# doména = adresa z web/config.js (PUBLIC_BASE_URL), aby QR kódy a GitHub Pages vždy seděly
DOMAIN=$(sed -nE "s#.*PUBLIC_BASE_URL: *'https?://([^/']+).*#\1#p" web/config.js)
[ -n "$DOMAIN" ] || { echo "V web/config.js chybí PUBLIC_BASE_URL"; exit 1; }
REMOTE=$(git remote get-url origin)
NAME=$(git config user.name); EMAIL=$(git config user.email)
SRC=$(git rev-parse --short HEAD 2>/dev/null || echo local)

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cp -R web/. "$TMP/"
cp web/index.html "$TMP/404.html"   # GitHub Pages neumí přesměrování → adresy /v/<díl> obslouží kopie aplikace
touch "$TMP/.nojekyll"              # bez zpracování Jekyllem
echo "$DOMAIN" > "$TMP/CNAME"       # vlastní doména

cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="$NAME" -c user.email="$EMAIL" commit -q -m "Nasazení webu (z $SRC)"
git push -q -f "$REMOTE" gh-pages
echo "Hotovo: web nasazen do větve gh-pages → https://$DOMAIN (do minuty)"
