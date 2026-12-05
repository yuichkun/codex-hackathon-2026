#!/bin/zsh -il
cd -- "${0:A:h}" || exit 1
exec node ./stage.mjs
