#!/bin/bash
# ai_dialogue をダブルクリックで起動する（macOS。Linux では ./start.command で使える。Windows は start.bat）
#   1. uv があるか確かめる（無ければ入れ方を出して終わる）
#   2. AivisSpeech が入っていれば、裏で起動する
#   3. uv sync で依存をそろえる
#   4. サーバーを起動し、準備ができたらブラウザで http://localhost:8000 を開く
# 止めるときは、このウィンドウで Ctrl-C（または stop.command をダブルクリック）。

cd "$(dirname "$0")" || exit 1
URL="http://localhost:8000/"

# ブラウザで開くコマンド（macOS は open、Linux は xdg-open）
if [ "$(uname)" = "Darwin" ]; then OPEN=open; else OPEN=xdg-open; fi

# ダブルクリックで開くと、シェルの設定（PATH）が読まれないことがあるので、uv のよくある置き場所も足す
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

pause_and_exit() {
  echo
  read -r -p "Enterキーで閉じます" _
  exit "${1:-1}"
}

if ! command -v uv >/dev/null 2>&1; then
  echo "uv が見つかりません。次のどちらかで入れてから、もう一度ダブルクリックしてください。"
  echo
  echo "  curl -LsSf https://astral.sh/uv/install.sh | sh"
  echo "  brew install uv"
  echo
  echo "詳しくは README.md の「セットアップ」を見てください。"
  pause_and_exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "注意：ffmpeg が見つかりません。音声入力を使うには入れてください（macOS：brew install ffmpeg ／ Linux：sudo apt install ffmpeg など）。"
  echo "（文字入力だけなら、このまま使えます）"
  echo
fi

# AivisSpeech（音声合成）が入っていて、まだ動いていなければ、裏で起動しておく
# （起動に少し時間がかかっても、サーバーが10秒ごとに確かめ直すので大丈夫。無ければ macOS の say で話す）
if [ "$(uname)" = "Darwin" ] && ! curl -s -m 1 -o /dev/null http://127.0.0.1:10101/version; then
  if [ -d "/Applications/AivisSpeech.app" ] || [ -d "$HOME/Applications/AivisSpeech.app" ]; then
    echo "AivisSpeech を起動します（声の準備に少しかかります）…"
    open -g -a AivisSpeech
  fi
fi

# すでに動いていれば、ブラウザで開くだけにする
if curl -s -m 1 -o /dev/null "$URL"; then
  echo "8000番でもう動いています。ブラウザで開きます。"
  $OPEN "$URL"
  pause_and_exit 0
fi

echo "依存をそろえています（uv sync）…"
if ! uv sync; then
  echo "uv sync に失敗しました。上のメッセージを確認してください。"
  pause_and_exit 1
fi

# サーバーが応答したらブラウザを開く（裏で待つ。最大2分）
(
  for _ in $(seq 1 240); do
    if curl -s -o /dev/null "$URL"; then
      $OPEN "$URL" >/dev/null 2>&1
      exit 0
    fi
    sleep 0.5
  done
) &

echo "サーバーを起動します。止めるときは Ctrl-C。"
echo
uv run python -m app.server
pause_and_exit $?
