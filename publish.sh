#!/bin/bash
# Nasadí složku web/ na GitHub Pages (větev gh-pages). Spuštění: ./publish.sh
# Náhled bez nahrání: ./publish.sh --out /cesta/ke/slozce
#
# Proti „míchání verzí“ v mezipaměti prohlížeče: skripty se při každém nasazení uloží do nové
# složky js-<verze>/ a index.html odkazuje právě na ni. Prohlížeč tak nikdy nespojí nový soubor
# se starým. Poslední dvě předchozí verze zůstávají na serveru (pro stránky otevřené ze staré mezipaměti).
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
OUT=""
[ "${1:-}" = "--out" ] && OUT="${2:?zadejte složku}"

# doména = adresa z web/config.js (PUBLIC_BASE_URL), aby QR kódy a GitHub Pages vždy seděly
DOMAIN=$(sed -nE "s#.*PUBLIC_BASE_URL: *'https?://([^/']+).*#\1#p" web/config.js)
[ -n "$DOMAIN" ] || { echo "V web/config.js chybí PUBLIC_BASE_URL"; exit 1; }
REMOTE=$(git remote get-url origin)
NAME=$(git config user.name); EMAIL=$(git config user.email)
SRC=$(git rev-parse --short HEAD 2>/dev/null || echo local)
VERSION="$(date +%Y%m%d%H%M%S)-$SRC"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q -b gh-pages

# předchozí verze skriptů (nejvýš 2) – ať stránky ze staré mezipaměti nespadnou
PREV=""
if git fetch -q --depth=1 "$REMOTE" gh-pages 2>/dev/null; then
  PREV=$(git show FETCH_HEAD:versions.txt 2>/dev/null | tail -n 2 || true)
  for v in $PREV; do git checkout -q FETCH_HEAD -- "js-$v" 2>/dev/null || true; done
fi

cp -R "$ROOT/web/." "$TMP/"
mv "$TMP/js" "$TMP/js-$VERSION"
# index.html → skripty z verzované složky, config a styly s verzí v adrese
sed -i.bak -e "s#/js/app.js#/js-$VERSION/app.js#" \
           -e "s#/config.js\"#/config.js?v=$VERSION\"#" \
           -e "s#/styles.css\"#/styles.css?v=$VERSION\"#" "$TMP/index.html"
rm -f "$TMP/index.html.bak"
grep -q "/js-$VERSION/app.js" "$TMP/index.html" || { echo "Nepodařilo se upravit index.html"; exit 1; }

cp "$TMP/index.html" "$TMP/404.html"   # GitHub Pages neumí přesměrování → adresy /v/<díl> obslouží kopie aplikace
touch "$TMP/.nojekyll"                 # bez zpracování Jekyllem
echo "$DOMAIN" > "$TMP/CNAME"          # vlastní doména
{ for v in $PREV; do echo "$v"; done; echo "$VERSION"; } > "$TMP/versions.txt"

if [ -n "$OUT" ]; then
  mkdir -p "$OUT" && cp -R "$TMP/." "$OUT/" && rm -rf "$OUT/.git"
  echo "Náhled sestaven do $OUT (verze $VERSION) – nic se nenahrálo."
  exit 0
fi

git add -A
git -c user.name="$NAME" -c user.email="$EMAIL" commit -q -m "Nasazení webu $VERSION (z $SRC)"
git push -q -f "$REMOTE" gh-pages
echo "Hotovo: web nasazen (verze $VERSION) → https://$DOMAIN (do minuty)"
