#!/bin/bash
# Nasazení webu: sestaví web/ do složky docs/ ve větvi main a nahraje ji na GitHub.
# GitHub Pages zveřejňuje složku docs/ z větve main (jediná větev v repozitáři).
#
#   ./publish.sh                      sestavit + commit + push
#   ./publish.sh --out /tmp/nahled    jen sestavit náhled jinam (nic se nenahraje)
#
# Proti „míchání verzí“ v mezipaměti prohlížeče: skripty se při každém nasazení uloží do nové
# složky js-<verze>/ a index.html odkazuje právě na ni. Dvě předchozí verze zůstávají
# (pro stránky otevřené ze staré mezipaměti).
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
OUT=""
[ "${1:-}" = "--out" ] && OUT="${2:?zadejte složku}"

# doména = adresa z web/config.js (PUBLIC_BASE_URL), aby QR kódy a GitHub Pages vždy seděly
DOMAIN=$(sed -nE "s#.*PUBLIC_BASE_URL: *'https?://([^/']+).*#\1#p" web/config.js)
[ -n "$DOMAIN" ] || { echo "V web/config.js chybí PUBLIC_BASE_URL"; exit 1; }
SRC=$(git rev-parse --short HEAD 2>/dev/null || echo local)
VERSION="$(date +%Y%m%d%H%M%S)-$SRC"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# předchozí verze skriptů (nejvýš 2) z dosavadního docs/
PREV=""
if [ -f docs/versions.txt ]; then
  PREV=$(tail -n 2 docs/versions.txt)
  for v in $PREV; do [ -d "docs/js-$v" ] && cp -R "docs/js-$v" "$TMP/"; done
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
  mkdir -p "$OUT" && cp -R "$TMP/." "$OUT/"
  echo "Náhled sestaven do $OUT (verze $VERSION) – nic se nenahrálo."
  exit 0
fi

rm -rf docs
mkdir docs
cp -R "$TMP/." docs/
git add -A docs
if git diff --cached --quiet -- docs; then echo "Beze změn."; exit 0; fi
git commit -q -m "Nasazení webu $VERSION" -- docs
git push -q origin main
echo "Hotovo: web nasazen (verze $VERSION) → https://$DOMAIN (do minuty)"
