#!/bin/sh
# Die Integration liegt zweimal im Repo: für HACS/manuell (custom_components) und im Add-on
# (heim_todo/integration, für den Knopf "Integration installieren"). Nach Änderungen ausführen.
set -e
cd "$(dirname "$0")/.."
rm -rf heim_todo/integration/heim_todo
mkdir -p heim_todo/integration
cp -r custom_components/heim_todo heim_todo/integration/
find heim_todo/integration -name __pycache__ -prune -exec rm -rf {} +
echo "Integration synchronisiert"
