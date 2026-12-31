#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
if ! command -v node >/dev/null; then echo "Partiamo needs Node.js 20 or newer: https://nodejs.org"; read -r -p "Press Enter to close."; exit 1; fi
PHONE=1 node server.mjs || read -r -p "Press Enter to close."
