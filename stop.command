#!/bin/bash
# ai_dialogue のサーバーを止める（macOS はダブルクリック、Linux は ./stop.command。Windows は stop.bat）
# 8000番で動いている「python -m app.server」だけを止める。AivisSpeech などほかのアプリは止めない。

if command -v lsof >/dev/null 2>&1; then
  PIDS=$(lsof -nP -iTCP:8000 -sTCP:LISTEN -t 2>/dev/null)
else
  PIDS=$(pgrep -f "python.* -m app.server" 2>/dev/null)  # lsof が無い Linux など
fi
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
    curl -s -m 1 -o /dev/null http://127.0.0.1:8000/ || break
  done
  if curl -s -m 1 -o /dev/null http://127.0.0.1:8000/; then
    echo "まだ止まらないので、強制的に止めます。"
    kill $TARGET 2>/dev/null
    sleep 2
    kill -9 $TARGET 2>/dev/null  # それでも残っていれば、確実に止める
  fi
  echo "止めました。"
fi

# AI対話を停止.app から呼ばれたとき（STOP_NO_PAUSE=1）は、待たずに終わる（最後の行が通知に出る）
if [ -z "$STOP_NO_PAUSE" ]; then
  echo
  read -r -t 5 -p "このウィンドウは5秒で閉じられます（Enterキーですぐ閉じる）" _
  echo
fi
