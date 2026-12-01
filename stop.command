#!/bin/bash
# ai_dialogue のサーバーを止める（macOS。ダブルクリックで使う）
# 8000番で動いている「python -m app.server」だけを止める。AivisSpeech などほかのアプリは止めない。

PIDS=$(lsof -nP -iTCP:8000 -sTCP:LISTEN -t 2>/dev/null)
TARGET=""
for p in $PIDS; do
  if ps -o command= -p "$p" | grep -q "app.server"; then
    TARGET="$TARGET $p"
  fi
done

if [ -z "$TARGET" ]; then
  echo "ai_dialogue のサーバーは動いていません。"
else
  echo "サーバーを止めます…"
  kill -INT $TARGET  # Ctrl-C と同じ止め方（後片付けをしてから終わる）
  for _ in $(seq 1 20); do
    sleep 0.5
    lsof -nP -iTCP:8000 -sTCP:LISTEN -t >/dev/null 2>&1 || break
  done
  if lsof -nP -iTCP:8000 -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "まだ止まらないので、強制的に止めます。"
    kill $TARGET
  fi
  echo "止めました。"
fi

echo
read -r -t 5 -p "このウィンドウは5秒で閉じられます（Enterキーですぐ閉じる）" _
echo
