#!/bin/zsh
set -eu
cd -- "${0:A:h}"
exec '/Applications/Schach/Ruru Chess.app/Contents/Resources/app/node/bin/node' terminal.mjs "$@"

