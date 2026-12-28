#!/bin/sh
# Publishes dist/. A page that is already open still asks for the files of its own version, whose names hold a hash of
# their content: those of the last seven days go along with the new ones.
set -eu
cd "$(dirname "$0")/.."
published=tmp/published
mkdir -p "$published"
find "$published" -type f -mtime +7 -delete
rm -rf tmp/release
cp -R dist tmp/release
rsync -a --ignore-existing "$published/" tmp/release/assets/
npx wrangler deploy --assets tmp/release "$@"
cp dist/assets/* "$published/"
rm -rf tmp/release
