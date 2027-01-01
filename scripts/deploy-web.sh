#!/bin/sh
# Publishes app/dist to Vercel. Usage: scripts/deploy-web.sh <scope> <project>
set -eu
cd "$(dirname "$0")/../app"
npm run build
cd dist
vercel link --yes --scope "$1" --project "$2"
# Linking can connect the GitHub repository, whose own builds would replace this one.
vercel git disconnect --yes --scope "$1" || true
vercel deploy --prod --yes --scope "$1"
