#!/bin/bash
# macOS double-click / terminal wrapper for the universal installer.
cd "$(dirname "$0")" || exit 1
exec ./install.sh "$@"
