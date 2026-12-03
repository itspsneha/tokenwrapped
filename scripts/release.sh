#!/bin/sh
# Release: stamp version + date, pack the CLI, publish the skill, deploy the site. Run from the repo root.
set -e
VERSION=$(node -p "require('./package.json').version")
DATE=$(date +%F)
printf '{ "version": "%s", "date": "%s" }\n' "$VERSION" "$DATE" > server/build-info.json
sed -i.bak -E "s#tokenwrapped.com/cli/[0-9]+\.[0-9]+\.[0-9]+#tokenwrapped.com/cli/$VERSION#g" skill/SKILL.md && rm skill/SKILL.md.bak
npm test
npm pack --pack-destination server/public >/dev/null
cp skill/SKILL.md server/public/_skill.md
(cd server && npx --no-install wrangler deploy)
echo "released $VERSION ($DATE)"
