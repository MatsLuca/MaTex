#!/bin/bash
# Kopiert alle .md unter ~/Documents (lesend) mit relativer Struktur nach <worktree>/.korpus/.
# Originale werden nur gelesen, nie geschrieben. Ausgeschlossen: node_modules, .git, .build*, 7_AppData, .korpus.
set -euo pipefail
QUELLE="${KORPUS_QUELLE:-$HOME/Documents}"
HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ZIEL="${KORPUS_ZIEL:-$(cd "$HIER/../../.." && pwd)/.korpus}"
LISTE="$(mktemp -t korpus-liste)"
trap 'rm -f "$LISTE"' EXIT

cd "$QUELLE"
find . \( -name node_modules -o -name .git -o -name '.build*' -o -path ./7_AppData -o -name .korpus \) -prune \
  -o -type f -name '*.md' -print | sed 's|^\./||' | LC_ALL=C sort > "$LISTE"

# Alte Kopie ersetzen (nur der eigene Kopie-Ordner, nie die Quelle).
case "$ZIEL" in */.korpus) rm -rf "$ZIEL" ;; *) echo "Ziel muss auf /.korpus enden: $ZIEL" >&2; exit 1 ;; esac
mkdir -p "$ZIEL"
rsync -t --files-from="$LISTE" "$QUELLE/" "$ZIEL/"
# Liste der Dateien (relativ zu ~/Documents) mit ablegen; Unterstrich-Name, damit sie nicht selbst als .md zählt.
cp "$LISTE" "$ZIEL/_liste.txt"
echo "Korpus: $(wc -l < "$LISTE" | tr -d ' ') Dateien nach $ZIEL"
