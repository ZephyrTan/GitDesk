#!/bin/bash
set -eu
swift scripts/icon.swift
cd src-tauri/icons
mkdir -p icon.iconset
for n in 16 32 128 256 512; do
 sips -z $n $n icon.png --out "icon.iconset/icon_${n}x${n}.png" >/dev/null
 sips -z $((2*n)) $((2*n)) icon.png --out "icon.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns icon.iconset
