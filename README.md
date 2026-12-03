# ai_dialogue — ローカルAIとの音声対話（試作）

話しかける（またはキーボードで打つ）と、AIが文字と声で返します。黒い画面に明朝体の文字と、半透明の音声波形が出ます。

*Inspired by null²* ― 大阪・関西万博（2025）のシグネチャーパビリオン「null²」に着想を得て作った、個人の試作です。null² の公式のプロジェクトではなく、関係者による制作でもありません。null² の映像・音声・ロゴなどの素材は使っていません。

```
マイク ─▶ kotoba-whisper ─▶ Qwen3（推論オフ） ─▶ 文ごとに音声合成 ─▶ ブラウザ（文字・波形・再生）
キーボード ───────────────┘                    （AivisSpeech／macOS say）
```

## セットアップ

### 必要なもの

| もの | 入れ方 | 備考 |
|---|---|---|
| パソコン | Apple Silicon の Mac（おすすめ・動作確認済み）／ NVIDIA の GPU がある Windows・Linux | 下の「Mac以外で動かす」も参照。メモリは16GB以上を推奨 |
| uv | Mac・Linux：`curl -LsSf https://astral.sh/uv/install.sh \| sh`（Mac は `brew install uv` も可）／ Windows：`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 \| iex"` | Python 3.12 と依存は uv が用意する |
| ffmpeg | Mac：`brew install ffmpeg` ／ Windows：`winget install Gyan.FFmpeg` ／ Linux：`sudo apt install ffmpeg` など | 録音した声の変換に使う |
| AivisSpeech Engine | [AivisSpeech](https://aivis-project.com/) を入れて起動しておく | 任意。無ければ OS の音声で話す（Mac：`say`、Windows：標準の音声、Linux：`espeak-ng`） |

### 手順

1. 依存を入れる
   ```bash
   cd ai_dialogue
   uv sync
   ```
2. 起動する（`start.command` をダブルクリックしても同じ。下を参照）
   ```bash
   uv run python -m app.server
   ```
3. ブラウザで開く
   - 対話画面：http://localhost:8000/
   - コンソール：http://localhost:8000/console （対話画面で `Ctrl+.` か `` ` `` でも開く）
   - アバター用コンソール：http://localhost:8000/avatar-console （対話画面で `Ctrl+,` でも開く）
4. クラウドのLLM（Gemini・OpenAI互換・他のサーバーのOllama）を使うときは、コンソールの「外部API」でAPIキーとURLを入れて「保存して接続テスト」を押す。キーは `secrets.json` に保存され、Gitには入りません。

### かんたんに起動・停止する

| 操作 | 使うもの |
|---|---|
| 起動 | `AI対話を起動.app` か `start.command` をダブルクリック |
| 停止 | `stop.command` をダブルクリック（または、起動したターミナルで Ctrl-C） |

- 起動すると、次の順に進みます：uv があるか確かめる（無ければ入れ方を出して終わる）→ AivisSpeech が入っていれば裏で起動 → `uv sync` → サーバー起動 → ブラウザで http://localhost:8000 を開く。すでに動いていれば、ブラウザで開くだけです。
- `AI対話を起動.app` は Dock にドラッグしておくと、クリック1回で起動できます（ai_dialogue のフォルダの中に置いたまま使う）。
- 初めて開くとき、macOS の確認が出ることがあります。「開く」を選んでください（「開発元を確認できない」と出たら、右クリック →「開く」）。
- `stop.command` は、8000番で動いているこのサーバーだけを止めます。AivisSpeech は止めません。

### 人格の設定（persona.json）

コードの既定値は、どんな人格にも使える中立のものです。作品ごとの人格（システムプロンプト・返し方・返事がないときの言葉・つながらないときの言葉）は、`persona.json` に書きます。このファイルは Git に入りません。

1. `persona.example.json` をコピーして `persona.json` を作る
2. 中身を書き換えて、サーバーを起動し直す

コンソールで「設定を反映」した値（`config.json`）は、`persona.json` よりさらに優先されます。

### 初回のダウンロード

モデルは、初めて使うときに Hugging Face から自動でダウンロードされます（`~/.cache/huggingface/` に保存。2回目からは不要）。

| モデル | 大きさ（目安） |
|---|---|
| 音声認識 kotoba-whisper-v2.0（既定） | 約1.5GB |
| LLM Qwen3-0.6B | 約1.5GB |
| LLM Qwen3-4B-Instruct-2507 | 約8GB |
| 音声認識 Whisper large-v3-turbo（多言語、選んだときだけ） | 約1.6GB |

LLMは、コンソールで選んだモデルだけがダウンロードされます（クラウドのLLMならダウンロードなし）。読み込みが終わるまでは文字入力だけ使えます。起動時に Hugging Face へつながらなければ、自動でオフライン（ダウンロード済みのモデルだけ）で動きます。

### BGM

BGMの曲はリポジトリに含めていません。`bgm/` フォルダ（無ければ起動時に作られます）に自分で置くか、コンソールの「BGM」→「曲を追加」から入れてください。

### Dockerを使わない理由

MacのDockerの中からは Apple Silicon の GPU（MPS）を使えず、音声認識やLLMがCPUだけで動いて遅くなるため、uv でMacの上に直接環境を作ります。

### Mac以外で動かす（Windows / Linux）

音声認識とローカルのLLMは、使えるGPUを自動で選びます：**NVIDIA の GPU（CUDA）→ Apple Silicon（MPS・Metal）→ CPU**（`app/device.py`）。環境変数 `AI_DIALOGUE_DEVICE=cuda` / `mps` / `cpu` で固定もできます。

| 環境 | 動き | 起動・停止 |
|---|---|---|
| Apple Silicon の Mac | GPU（MPS）。動作確認済み | `AI対話を起動.app` か `start.command` ／ `stop.command` |
| Windows + NVIDIA の GPU | GPU（CUDA）。`uv sync` で CUDA 版の PyTorch（cu132）が入る | `start.bat` ／ `stop.bat`（ダブルクリック） |
| Linux + NVIDIA の GPU | GPU（CUDA）。PyPI の PyTorch が CUDA 版 | `./start.command` ／ `./stop.command` |
| GPU のないパソコン | CPU。動くが遅い（短い発言の文字起こしに数秒）。クラウドのLLM・音声認識を使うと軽くなる | 上と同じ |
| Intel の Mac | 使えない（新しい PyTorch が Intel の Mac 向けに配布されていないため） | — |

- NVIDIA の GPU を使うには、新しめのドライバー（CUDA 13.2 に対応するもの）が必要です。
- 声：AivisSpeech は Windows 版もあります。無いときは OS の音声で話します。Linux は `espeak-ng` を入れておいてください（日本語の発音は簡素です）。
- 画面（文字のシェーダー・点のアバター）は、WebGL2 が使えるブラウザなら、どのパソコンでも動きます。
- Windows・Linux での動作は、まだ実機で確かめていません。うまく動かないときは、Issue で教えてください。

## 安全のための注意

- サーバーは、このMacの中（`127.0.0.1`）からの接続だけを受け付けます。コンソールにはパスワードが無いので、`--host 0.0.0.0` などで**LANやインターネットに公開しないでください**。公開すると、同じネットワークの人が設定を変えたり、保存したAPIキーで外部APIを使ったり、ファイルを追加したりできます。
- APIキーは `secrets.json`（Gitに入らない）に保存されます。キーやトークンを、コードや README に直接書かないでください。
- 実在の人を撮影したアバター（`.gvrm`・`.ply` など）は、`.gitignore` で除外しています。

## 操作（対話画面）

| 操作 | 動き |
|---|---|
| 入力欄に打って Enter／↑ | 送信 |
| マイクボタン長押し | 押している間だけ録音し、離すと送信（マイクは録音中だけ使う） |
| スペースキー長押し（入力欄の外） | 押している間だけ録音し、離すと送信 |
| Esc | AIの発話を止める |
| `Ctrl+.` または `` ` `` | コンソールを開く |
| `Ctrl+,` | アバター用コンソールを開く |

最初に一度画面をクリックするかキーを押してください（ブラウザの仕様で、操作するまで音が出せません）。

## コンソールでできること

- LLMの切り替え（ローカル：Qwen3-0.6B／1.7B／4B-Instruct-2507、Gemini）
- システムプロンプト、温度・top_p・top_k、最大トークン数、覚える往復数、推論の分の余裕・推論の強さの変更
- 音声合成エンジン・話者・話速の変更
- 会話履歴のリセット、発話の停止、コンソールから話しかける
- ログ（文字起こし、LLMの生出力、各段の時間。推論型のモデルでは推論の始まりと本文の始まりを分けて出す）とメモリ使用量

変更は `config.json` に保存され、次回起動時も使われます。

## 音声合成

1. **AivisSpeech**（おすすめ）：https://aivis-project.com/ からアプリを入れて起動しておくと、自動でそちらを使います（`127.0.0.1:10101`）。Style-Bert-VITS2系なので、本番で予定している声のモデルにも差し替えやすいです。
2. **macOS say**：AivisSpeechが起動していなければ自動でこちら（Kyoko）。何も入れなくても鳴ります。

## LLMの切り替え

コンソールの「モデル」で、実行中に切り替えられます。起動時に指定することもできます。

```bash
uv run python -m app.server --llm local:Qwen/Qwen3-1.7B
```

| 指定 | 中身 |
|---|---|
| `local:<HFのモデルID>` | このMacでtransformersを使って動かす（例：Qwen/Qwen3-4B-Instruct-2507） |
| `gemini:<モデル名>` | Gemini API |
| `openai:<モデル名>` | OpenAI互換API（OpenAI、LM Studio、vLLM、Ollamaの `/v1` など） |
| `ollama:<モデル名>` | Ollama独自API（他のサーバーのOllamaも可。`think:false` で推論オフ） |

### 外部APIをつなぐ（コンソールの「外部API」）

1. キーとURLを入れて「保存して接続テスト」を押す
2. 成功すると、使えるモデルが「モデル」に並ぶので、選んで「設定を反映」

- キーは `secrets.json`（自分だけ読める権限、gitに入らない）に保存します。画面には末尾4文字だけ出ます。`.env` の `GEMINI_API_KEY` / `OPENAI_API_KEY` / `OLLAMA_API_KEY` も使えます（`secrets.json` が優先）。
- 他のサーバーのOllama（例：研究室のGPUサーバー）は、このMacから届くURL（VPN越し、SSHトンネル `ssh -L 11434:localhost:11434 …` の先など）を「ベースURL」に入れます。
- 外部APIを使うと、会話の内容がその接続先に送られます。

### 推論型のモデル（thinking）を使うとき

推論を切れないモデル（例：llama.cpp の `llama-server` で動かす thinking 型）を、OpenAI互換APIやOllamaでつなぐときの扱いです。

- 考えた分も出力の上限から引かれるので、上限が返事の分しかないと、考えるだけで使い切って返事が空になります。OpenAI互換・Ollama には「最大トークン」に「推論の分の余裕」（`reasoning_margin_tokens`、既定 1024）を足した数を上限として送ります。返事の長さは、これまでどおりプロンプトで決めます。
- 「推論の強さ（OpenAI互換）」（`reasoning_effort`）で low / medium / high を送れます。空なら送りません（受け付けないサーバーもあるため）。
- 推論（`reasoning_content` など）は読み上げません。ログには「推論の始まり」と「本文の始まり」の時間、推論の文字数（APIが教えてくれればトークン数）を分けて残します。
- `llama-server` は、推論を本文と分けて返す設定で動かしてください（`--reasoning-format none` にしない）。推論が本文の中に `<think>…</think>` で書かれる場合も読み上げませんが、開始の `<think>` なしで推論が始まる形式は見分けられません。

## 画面を複数開いたとき

声を鳴らすのは、最後に話しかけた（入力した）画面だけです。ほかの画面は、音を出さずに文字と波形だけ同じように動きます（プロジェクター用の2枚目などに使えます）。同じページを2つ開いても反響しません。

## 文字のシェーダー（static/textfx.js）

文字は WebGL2 のフラグメントシェーダーで描いています。
- 流れるノイズで常にゆっくり揺れ、AIの声が大きいほど強く揺れる
- 出たての文字は液体の塊から形が固まり、消える文字は溶けて上へ流れる
- 行が変わると、文字が新しい位置まで滑って移動する

過去の発話は画面の奥へ遠ざかります。いまの発話が手前に白くはっきり出て、ひとつ前（人間の入力）はその奥に小さく・少しボケて、さらに前（前の返答）はもっと奥に、もっと小さく・強くボケて薄く見えます。過去の発話は、そのあともゆっくり奥へ流れ、やがて霧の中に消えます。奥行きの強さ・霧・ボケ・消失点の高さなどは、`textfx.js` の先頭の `DEPTH` で調整します。

文字は出た瞬間だけヌルヌルして、すぐに止まります（声の波形とは連動しません）。揺れの強さはコンソールの「文字のヌルヌル度」（0〜4）で、出たての文字が固まるまでの速さは「出たての文字が落ち着くまで」（既定220 ms、小さいほど急）で、その場で変えられます。WebGL2が使えない環境では、効果なしの普通の文字になります。開発者ツールで `aiText.addSentence("テスト。", 2)` と打つと、表示だけ試せます。

## 会話の流れ（app/director.py）

- **質問のレパートリー**：毎ターン、コンソールの「返し方」の一覧から1つを選び（直近3つは避ける）、相手の発言のすぐ後ろに「この返事の指示」として付けてLLMに渡します。理由・記憶・感覚・もしも・二択・哲学的な問い・あえて質問しない、など。会話例をプロンプトに入れると小さいモデルが丸写しするので、例は使いません。履歴には指示を付けない元の発言だけを残します。
- **締めくくり**：
  - 別れの言葉（「じゃあね」「さようなら」など）を言われたら、感謝と別れのあいさつで終える
  - 「締めくくってよい往復」（既定5）を過ぎて、短い返事（既定6文字以下）が2回続いたら終える。AIが自分で `[end]` を付けて終えることもある
  - 「必ず締めくくる往復」（既定9）で必ず終える
  - 90秒話しかけられなければ、黙ってリセット
- 終わると、余韻のあと表示が奥へ消え、会話履歴も消えて、次の人を待つ状態に戻ります。数字と一覧はすべてコンソールの「会話の流れ」で変えられます。

## AIらしさについて

返答の言い回しは後処理で直していません（取り除くのは `<think>`、身振りタグ、Markdown記号、絵文字だけ）。崩れ具合は、コンソールの温度とシステムプロンプトで調整します。

## 音声認識とマイク（コンソールの「音声認識とマイク」）

- **マイクの使い方**
  - 押している間だけ聞く（既定）：スペースキーかマイクボタンを押している間だけ録音し、離すと送る。マイクは録音中だけ使う。
  - 常に聞く：マイクを開いたままにして、話し終えた（少し黙った）ところで送り、AIが返事をする（`static/vad.js`）。周りの音（BGMなど）の大きさを追いかけ、それより大きい音を話し声とみなす。AIが話している間は聞かない（「割り込み」をオンにすると、話しかけてAIを止められる）。マイクボタンで、聞くのを止める／再開する。鳴らす担当の画面だけが聞く。コンソールに、いまのマイクの音の大きさと、話し声とみなす大きさが出るので、それを見ながら調整する。
- **音声認識のエンジン**（`app/asr.py`。「種類:モデル」で指定）
  - `local:kotoba-tech/kotoba-whisper-v2.0`：日本語専用・速い（既定）
  - `local:openai/whisper-large-v3-turbo`、`local:openai/whisper-small`：多言語。最初に選んだときにダウンロード
  - `gemini:…`：Gemini API（多言語。声をGoogleへ送る）
  - `openai:…`：OpenAI互換の `/audio/transcriptions`（whisper-1 など。声を送り先へ送る）
- **言語**：日本語・自動判定・英語・中国語・韓国語など。将来の多言語対応では、多言語のエンジンと組み合わせる（音声合成のAivisSpeechは日本語向けなので、別に考える）。

## 背景のBGM（static/bgm.js）

- 曲は `bgm/` に置きます（wav / mp3 / m4a / ogg / flac）。コンソールの「BGM」の「曲を追加」からも入れられます。
- コンソールでできること：再生・一時停止・前の曲・次の曲、BGMを流すかどうか、ランダム再生、音量、AIが話している間と録音中の音量（ダッキング）、曲の並べ替えと削除、曲ごとの曲名と作曲者。
- 鳴らすのは音の担当の対話画面だけです（反響を防ぐため）。最初に対話画面を一度クリックするまでは鳴りません。
- 曲が始まるたびに、右上に右揃えで、1行目に `"曲名"`（40pt）、2行目に作曲者（20pt）を出します。2秒で出て、3秒見せて、2秒で消えます。

## 背景のアバター（static/avatar/）

対話画面の背景（`#bg-layer`）に、白いガウシアンの点でできた人形がいます（試作）。動きの計算と描画は、すべてこのMacのブラウザ（three.js）で行います。

- **骨**（`skeleton.js`）：VRM の正規化された人型ボーンと同じ名前・同じ決まり（Tポーズで回転0、+Zが正面）。
- **点**（`pointbody.js`）：体の表面に約3万個の点を置き、骨に合わせてGPUで動かす。1点は中心が明るく外へ消える丸（ガウシアン）で、加算合成で重ねる。
- **動き**（`motion.js`）：ふだんの姿勢 → 状態の姿勢（聞いている・考え中・話している）→ 1回だけの身振り → 呼吸と揺れ、の順に重ねる。
- **身振り**（`gestures.js`）：ボーン名 → 回転（度）のキーフレームで書く。手を振る・おじぎ・会釈・うなずく・首をかしげる・手のひらを差し出す・両腕を開く・肩をすくめる・頭に手を当てる・あごに手・自分を指す・拍を取る（右・左）・両手を少し開く。
- **きっかけ**（`app/gestures.py`）：サーバーが会話から決まりどおりに選ぶ（声かけ→手を振る、「？」で終わる文→首をかしげる、「ありがとう」→会釈、分からない→肩をすくめる、休ませて→頭に手、締めくくり→おじぎ）。1往復につき1つまで。LLMの `[gesture:名前]` タグも効く。
- **アバター用コンソール**：プレビュー、身振りを試すボタン（対話画面にも送れる）、見た目（点の数・大きさ・濃さ・きらめき・ほつれ・位置・カメラ）、動き、きっかけごとの身振りの選択。設定は `avatar.json` に保存。
- 開発者ツールで `aiAvatar.play("wave")`、`aiAvatar.debugPose({ rightUpperArm: [0, 0, 40] })` と打つと、動きだけ試せます。

### 実際の人間のアバター（Gaussian-VRM）に置き換えるとき

- **必要なファイル**：`.gvrm`（Gaussian-VRM の実行時に読むファイル。中身は ZIP で、`model.vrm`＝骨と皮のメッシュ、`model.ply`＝ガウシアン、`data.json`＝点と骨の対応）。
- **作り方**：
  1. Scaniverse で全身を **Aポーズ** で撮影する。
  2. 「共有 → 書き出し → **PLY**」で `.ply` を書き出す（Scaniverse 独自の `.spz` ではない）。
  3. Gaussian-VRM の前処理ツール（PCのブラウザで動く。スマホは非対応）で `.ply` を読み込み、`.gvrm` にする。
- **動かし方**：Gaussian-VRM 本来のアニメーションは Mixamo の `.fbx`（FBX ASCII、Without Skin、60 fps）。この試作の身振りは、VRM と同じボーン名の回転で書いているので、`.gvrm` の中の VRM の正規化ボーンに同じデータを当てられる見込み（`.fbx` は必須ではない）。
- **差し替える場所**：`avatar.js` の `PointBody` の代わりに `.gvrm` を読み込み、`Motion` の出力（ボーン名 → 回転）を VRM の正規化ボーンへ書き込む。three.js は Gaussian-VRM のサンプルと同じ 0.170.0 を `static/vendor/` に置いてある。
- **ライセンス**：Gaussian-VRM のコードは MIT。リポジトリ内のサンプルのアバターや素材は研究用途のみなので、本番で使う前に条件を確かめる。

## ファイル

```
app/config.py    設定（config.json に保存）
app/asr.py       音声認識（kotoba-whisper ほか。ローカル・Gemini・OpenAI互換）
app/llm.py       LLM（ローカル transformers／Gemini）。Gemma 4 などはここにクラスを足す
app/textproc.py  ストリームを文と身振りタグに分ける
app/tts.py       音声合成（AivisSpeech → say）
app/director.py  返し方の選択と、会話の締めくくり
app/gestures.py  会話のきっかけから、アバターの身振りを選ぶ
app/avatar_config.py  アバターの設定（avatar.json に保存）
app/server.py    FastAPI サーバー（/ws 対話、/ws/console コンソール、/ws/avatar アバター用コンソール）
static/          対話画面とコンソール
static/avatar/   背景のアバター（骨・点・動き・身振り）
static/bgm.js    背景のBGM（再生・ダッキング・曲名の表示）
bgm/             BGMの曲（.gitignore 済み）
static/vendor/   three.js 0.170.0（オフラインでも動くよう手元に置いた。MIT）
persona.example.json  人格の設定の見本（コピーして persona.json にする。persona.json は Git に入らない）
LICENSE          このリポジトリのライセンス（MIT）
THIRD_PARTY_NOTICES.md  同梱している第三者のコードの著作権表示と許諾表示
AI対話を起動.app  Dock に置ける起動用のアプリ（start.command を開くだけ。macOS）
start.command    ダブルクリックで起動（uv sync → サーバー起動 → ブラウザで開く。macOS・Linux）
stop.command     ダブルクリックでサーバーを止める（macOS・Linux）
start.bat / stop.bat  Windows 用の起動・停止
app/device.py    使う装置（CUDA・MPS・CPU）と数値の精度を選ぶ
```

## ライセンス

**このリポジトリのコードは MIT License で公開しています**（[LICENSE](LICENSE)）。

同梱している第三者のコードは、それぞれのライセンスに従います。著作権表示と許諾表示は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。

### 同梱しているもの

| もの | 場所 | ライセンス | 守っていること |
|---|---|---|---|
| three.js 0.170.0 | `static/vendor/three.module.min.js` | MIT | ファイル先頭の著作権表示を残し、許諾表示の全文を THIRD_PARTY_NOTICES.md に載せている |
| webgl-noise（シンプレックスノイズ） | `static/textfx.js` のシェーダー | MIT | 関数の前に出典と著作権表示、全文を THIRD_PARTY_NOTICES.md に載せている |
| mulberry32（疑似乱数） | `static/avatar/pointbody.js` | パブリックドメイン | 義務はないが出典を記している |

### 同梱していないもの（使う人が各自で入れる・規約を守る）

| もの | ライセンス・規約 | 注意 |
|---|---|---|
| kotoba-whisper-v2.0（音声認識） | Apache-2.0 | 初回に Hugging Face からダウンロード |
| Whisper（openai/whisper-*、選んだときだけ） | Apache-2.0 | 同上 |
| Qwen3 などのLLM | 各モデルのライセンス | Gemma など、モデルごとに条件が違う。モデルのページを確認 |
| AivisSpeech Engine と音声モデル | エンジンは別のアプリ。音声モデルは各モデルの規約 | 公演・配信で声を使うときは、話者モデルの利用条件（クレジット表記・商用の可否など）を確かめる |
| Gaussian-VRM | コードは MIT。リポジトリ内のサンプルのアバター・素材は研究用途のみ | このリポジトリには、Gaussian-VRM のコードも素材も入っていない（背景の点の人形は独自に書いたもので、骨の名前を VRM の仕様にそろえているだけ）。将来組み込むときは、MIT の表示を THIRD_PARTY_NOTICES.md に足し、サンプル素材は使わず、自分で撮影・作成したアバターを使う |
| BGM（`bgm/`） | 曲ごと | 生成AIで作った曲は、そのサービスの利用規約（商用・公開の可否）を確かめる |
| Python の依存（FastAPI・transformers・PyTorch など） | 各パッケージのライセンス（MIT・BSD・Apache-2.0 など） | `uv sync` で入る |
| Gemini・OpenAI などのクラウドAPI | 各サービスの利用規約 | 使うと、会話の内容や声がその接続先に送られる |
