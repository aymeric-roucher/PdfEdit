#!/bin/sh
# Publishes dist/ in two steps, because a release takes a minute or two to reach every server of Cloudflare, and a
# browser remembers for a year what it got at an address of assets/, even "not found".
# 1. The new files go along with the pages that are live (tmp/live). 2. When they answer, the new pages follow.
# The files of the last seven days (tmp/published) stay, for the pages that are already open.
set -eu
cd "$(dirname "$0")/.."
test -e tmp/live/index.html || { echo "tmp/live must hold the site as it is live now" >&2; exit 1; }
mkdir -p tmp/published
find tmp/published -type f -mtime +7 -delete

rsync -a --ignore-existing dist/ tmp/live/
npx wrangler deploy --assets tmp/live
sleep 120
(cd dist && ls assets/* engines/ocr/*) | xargs -P 12 -I{} curl -sf --retry 3 --retry-all-errors --retry-delay 5 -o /dev/null "https://everypdf.io/{}"

rm -rf tmp/release
cp -cR dist tmp/release # on a Mac this shares the blocks, and takes no space
rsync -a --ignore-existing tmp/published/ tmp/release/assets/
npx wrangler deploy --assets tmp/release
cp dist/assets/* tmp/published/
rm -rf tmp/live
mv tmp/release tmp/live
