// 画面内のイベントバス。背景のアバター（static/avatar/avatar.js）はここを購読して動く。
//
// イベント一覧:
//   listening        { on: boolean }       マイク録音中か
//   transcribing     {}                    文字起こし中
//   thinking         {}                    返答待ち（「考え込む」演出用）
//   user-text        { text }              文字起こし／入力された文
//   speaking-start   {}                    AIが話し始めた
//   sentence         { text, duration }    1文の再生開始
//   speaking-end     {}                    AIが話し終えた
//   idle             {}                    1往復の処理が終わった／聞き取れなかった／エラー（待機に戻る）
//   level            { rms, source }       毎フレームの音量（0〜1）。source = "ai" | "mic" | "idle"
//   gesture          { name }              [gesture:名前] タグ（再生順に合わせて発火）
//   reset            {}                    会話履歴がリセットされた
//   farewell         {}                    会話の締めくくりを話し終えた（おじぎなどの身振り用）
//   session-end      {}                    会話が締めくくられ、表示が奥へ消えた（次の人を待つ状態）

const target = new EventTarget();

export const bus = {
  on(type, fn) {
    const h = (e) => fn(e.detail);
    target.addEventListener(type, h);
    return () => target.removeEventListener(type, h);
  },
  emit(type, detail = {}) {
    target.dispatchEvent(new CustomEvent(type, { detail }));
  },
};

window.aiBus = bus; // デバッグ用（開発者ツールから aiBus.on("gesture", console.log) など）
