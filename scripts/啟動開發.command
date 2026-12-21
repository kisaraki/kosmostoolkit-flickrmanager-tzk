#!/bin/zsh
set -eu
cd "${0:A:h:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
source scripts/dev-env.zsh
exec node scripts/dev-mac.mjs
