#!/bin/zsh
set -eu
cd -- "${0:A:h}"
if [[ "${1:-}" == '--pruefen' ]]; then
  exec '/Applications/Schach/Ruru Chess.app/Contents/Resources/app/node/bin/node' pruefen.mjs
fi
exec '/Applications/Schach/Ruru Chess.app/Contents/Resources/app/node/bin/node' terminal.mjs "$@"

