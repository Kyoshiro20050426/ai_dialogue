#!/bin/bash
# ai_dialogue のサーバーを止める（macOS はダブルクリック、Linux は ./stop.command。Windows は stop.bat）
# 8000番で動いている「python -m app.server」だけを止める。AivisSpeech などほかのアプリは止めない。
# 止める処理は AI対話を停止.app の中にある（Dock から止めるアプリと同じもの）。

/bin/bash "$(dirname "$0")/AI対話を停止.app/Contents/Resources/stop_server.sh"

echo
read -r -t 5 -p "このウィンドウは5秒で閉じられます（Enterキーですぐ閉じる）" _
echo
