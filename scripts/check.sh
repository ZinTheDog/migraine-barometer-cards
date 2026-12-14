#!/bin/sh
# Syntax-check every card file, then run the unit tests.
# Needs only Node (Debian's nodejs package); no npm packages.
set -e
cd "$(dirname "$0")/.."
for file in dist/*.js; do
  node --check "$file"
done
node --test
