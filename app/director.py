"""会話の進め方を決める係。

・質問の偏りを防ぐ：毎ターン「今回の返し方」を1つ選んでLLMに指示する（直近と同じものは避ける）。
  固定の会話例をプロンプトに入れると、小さいモデルはそれを丸写しするので、例は使わない。
・会話を切り上げる：
  1. 相手が別れの言葉を言った、または往復数が上限に達した → 必ず締めくくる（質問しない）
  2. 往復数が「締めくくってよい数」を超えた → 自然に終われそうなら、LLM自身が [end] を付けて終える
  3. しばらく話しかけられなかった → サーバーが黙って会話をリセットする（次の来場者のため）
・予告（notice_turn）：上限の少し前の往復で、必ず「最後にひとつ聞いてもいいですか」と断ってから質問させる
・乱数（返し方の選択・締めくくりの勧め）は、random_seed で種を固定できる（試験で同じ流れを再現するため）
"""

from __future__ import annotations

import random
import re

from . import config
from .config import Settings

CLOSE_DIRECTIVE = (
    "これで会話を終えます。2文で話してください。1文目：相手の言葉に短く応える。"
    "2文目：話してくれたことへのお礼と、別れのあいさつ（例：「話してくれてありがとう。またどこかで会えるといいな。」のような意味で、"
    "いつもの話し方のまま、自分の言葉で）。質問はしないでください。"
)
# 往復数の上限に達したとき：自分から「そろそろ行かないと」と切り上げる
LEAVE_DIRECTIVE = (
    "これで会話を終えます。2文で話してください。1文目：相手の言葉に短く応える。"
    "2文目：「そろそろ行かないと」という意味のことを言って、話してくれたお礼と別れのあいさつをする"
    "（いつもの話し方のまま、自分の言葉で）。質問はしないでください。"
)
# AIが自分から締めくくってよいと伝える指示。往復が進むほど、だんだん締めくくりやすくする
SOFT_END_STAGES = [
    # はじめ（控えめ）
    "話がはっきり一段落して、相手がもう話し終えた様子のときだけ、質問をせずに、"
    "話してくれたお礼と別れのあいさつで会話を締めくくり、最後に [end] と書いてください。"
    "少しでも話が続きそうなら、[end] を書かずに、いつもどおり返してください。",
    # なかごろ
    "会話はずいぶん続きました。この流れで自然に終われそうなときだけ、質問をせずに、"
    "話してくれたお礼と別れのあいさつで会話を締めくくり、最後に [end] と書いてください。"
    "まだ話が続いているときは、[end] を書かずに、いつもどおり返してください。",
    # 終わり近く（積極的）
    "会話はもう十分に続きました。話が落ち着いていれば、質問をせずに、"
    "話してくれたお礼と別れのあいさつで会話を締めくくり、最後に [end] と書いてください。"
    "相手がまだ何かを話している途中なら、[end] を書かずに返してください。",
]
SOFT_END_LABELS = ["控えめ", "ふつう", "積極的"]

# 予告：必ず締めくくる往復の少し前（notice_turn）に、最後の質問だと断ってから聞く
NOTICE_DIRECTIVE = (
    "相手の言葉に答えたあと、「最後にひとつ聞いてもいいですか」という意味のことを、いつもの話し方で断ってから、"
    "短い質問をひとつする。"
)

END_TAG_RE = re.compile(r"\[\s*end\s*\]", re.I)

# 1往復目：あいさつを返し、「何か聞いてみたいことはある？」とたずねる（言い回しはコンソールで変えられる）
OPENING_DIRECTIVE = (
    "最初のあいさつを短く返し、「{hint}」という意味のことを、いつもの話し方でたずねる。"
    "ほかの質問はしない。"
)

# 会話のはじめに、AIのほうから声をかける（往復数に数えない）
GREET_DIRECTIVE = (
    "目の前に来た人は、はじめて会う人。はじめて会う人へのあいさつ（「こんにちは」など）を短くしてから、"
    "「{hint}」という意味のことを、いつもの話し方でたずねる。"
    "ほかの質問はしない。"
)
GREET_PLACEHOLDER = "（だれかが目の前に来た。まだ何も話していない）"

# 相手が質問してきたとき：自分なりに答えて、その話題で相手の体験や知っていることを聞く
ANSWER_DIRECTIVE = (
    "相手からの質問に、自分なりの答えを、まず1文で返す。わからないことは、わからないと素直に言ってよい。"
    "そのあと、同じ話題について、相手が体験したことか知っていることを一つ聞く。"
)

# どの返し方にも付け足す決まり（気分は答えにくいので聞かない）
COMMON_RULE = "気分や気持ちそのものはたずねない。聞くなら、相手が体験したことや、知っていそうなことを聞く。"

# 質問らしさの判定（文末の？や、疑問のことば）
QUESTION_RE = re.compile(
    r"[?？]\s*$|(なに|何|なんで|なぜ|どう|どこ|いつ|だれ|誰|どれ|どんな|どの|いくつ|ですか|ますか|でしょうか|のかな|かな)\s*[。.]?\s*$"
    r"|(教えて|聞かせて|説明して)(ください|ほしい|くれる|くれない|もらえる)?\s*[。.]?\s*$"
    r"|^(なに|何|なんで|なぜ|どうして|どこ|いつ|だれ|誰|どれ|どんな)"
)


def is_question(text: str) -> bool:
    return bool(QUESTION_RE.search(text.strip()))


class Director:
    def __init__(self) -> None:
        self.soft_offered = False  # この往復で「締めくくってよい」と伝えたか（伝えていなければ [end] は無視）
        self.turns = 0
        self.recent: list[str] = []
        self.short_streak = 0  # 短い返事（「はい」「そうですね」など）が続いた回数
        self.seed = ""         # いま使っている乱数の種（"" なら固定しない）
        self.rng = random.Random()

    def reset(self) -> None:
        self.turns = 0
        self.recent.clear()
        self.short_streak = 0
        if self.seed:  # 種を固定しているときは、会話ごとに同じ並びからやり直す（同じ流れを再現できる）
            self.rng = random.Random(self.seed)

    def use_seed(self, s: Settings) -> str | None:
        """設定の random_seed に合わせて乱数を用意し直す。種が変わったら、その説明（ログ用）を返す。"""
        seed = s.random_seed.strip()
        if seed == self.seed:
            return None
        self.seed = seed
        self.rng = random.Random(seed) if seed else random.Random()
        return f"乱数の種を固定（{seed}）" if seed else "乱数の種の固定をやめた"

    def notice_due(self, s: Settings) -> bool:
        """この往復が「予告」の往復か（必ず締めくくる往復の notice_turn 往復前）。"""
        return (s.notice_turn > 0 and s.max_turns > 0
                and self.turns == s.max_turns - s.notice_turn and self.turns >= 1)

    def greeting(self, s: Settings) -> str:
        """AIから声をかけるときの指示（往復数は増やさない）。"""
        hint = s.opening_question.strip() or "何か、わたしに聞いてみたいことはある？"
        return f"今回の返し方：{GREET_DIRECTIVE.format(hint=hint)}"

    def plan(self, user_text: str, s: Settings, greeted: bool = False) -> tuple[str, bool, str]:
        """今回の指示文・締めくくるか・ログ用の説明 を返す。
        greeted：AIがもう声をかけて質問を待っている（1往復目に同じことをたずねない）。"""
        self.turns += 1
        self.soft_offered = False
        said_bye = any(w and w in user_text for w in s.end_words)
        short = len(user_text.strip(" 　。、！？!?…")) <= s.short_reply_chars
        self.short_streak = self.short_streak + 1 if short else 0
        tired = (s.soft_end_turns > 0 and self.turns >= s.soft_end_turns
                 and s.short_reply_count > 0 and self.short_streak >= s.short_reply_count)
        if said_bye or tired or (s.max_turns > 0 and self.turns >= s.max_turns):
            if said_bye or tired:
                why = "別れの言葉" if said_bye else f"短い返事が{self.short_streak}回続いた"
                return CLOSE_DIRECTIVE, True, f"締めくくり（{why}）"
            return LEAVE_DIRECTIVE, True, f"締めくくり（{self.turns}往復目・上限：そろそろ行かないと）"

        if self.notice_due(s):
            # 予告の往復：確率ではなく必ず、最後の質問だと断らせる（締めくくりを勧める指示は付けない）
            directive = f"今回の返し方：{NOTICE_DIRECTIVE}"
            if s.turn_directives:
                directive += "\n" + COMMON_RULE
            left = s.max_turns - self.turns
            return directive, False, f"予告（あと{left}往復で締めくくる：最後にひとつ聞く）"

        if not s.turn_directives:
            # 素のまま：返し方・質問への答え方・締めくくりの誘いを付けない（別れの言葉や上限での締めくくり・予告は上で効く）
            return "", False, "指示なし（素のまま）"
        if is_question(user_text):
            # 相手からの質問には、まず答える（最初の一言が質問でも同じ）
            directive, note = f"今回の返し方：{ANSWER_DIRECTIVE}", "質問に答えて、体験や知っていることを聞く"
        elif self.turns == 1 and not greeted:
            hint = s.opening_question.strip() or "何か、わたしに聞いてみたいことはある？"
            return f"今回の返し方：{OPENING_DIRECTIVE.format(hint=hint)}", False, f"最初のひとこと（{hint}）"
        else:
            styles = [x.strip() for x in s.question_styles if x.strip()] or config.DEFAULT_STYLES  # 読み直した persona にも追従
            avoid = set(self.recent[-max(0, min(3, len(styles) - 1)):])
            choice = self.rng.choice([x for x in styles if x not in avoid] or styles)
            self.recent.append(choice)
            directive, note = f"今回の返し方：{choice}", choice
        directive += "\n" + COMMON_RULE
        stage = self.soft_end_stage(s)
        if stage is not None:
            self.soft_offered = True
            directive += "\n" + SOFT_END_STAGES[stage]
            note += f"（締めくくり可：{SOFT_END_LABELS[stage]}）"
        return directive, False, note

    def soft_end_stage(self, s: Settings) -> int | None:
        """この往復で「締めくくってよい」と伝えるなら段階（0=控えめ〜2=積極的）、伝えないなら None。
        「締めくくってよい往復」から「必ず締めくくる往復」までを3つに分け、伝える確率も 30%→100% へ上げていく。"""
        if s.soft_end_turns <= 0 or self.turns < s.soft_end_turns:
            return None
        end = s.max_turns if s.max_turns > s.soft_end_turns else s.soft_end_turns + 20
        r = min(1.0, (self.turns - s.soft_end_turns) / max(1, end - s.soft_end_turns))
        if self.rng.random() > 0.3 + 0.7 * r:
            return None
        return min(2, int(r * 3))


# カメラで見た相手の様子（static/vision.js が表情を決め、サーバーがその回の指示に添える）
EXPRESSION_NOTES = {
    "smile": "相手はにこにこしている",
    "surprised": "相手は驚いた顔をしている",
    "frown": "相手は少しむずかしい顔をしている",
}
WAVE_NOTE = "相手は手を振ってくれている"


def with_notes(directive: str, notes: list[str]) -> str:
    """指示に、カメラで見た相手の様子を足す。様子そのものを毎回言葉にしないように、調子に生かすよう添える"""
    if not notes:
        return directive
    extra = "。".join(notes) + "。その様子に合った調子で返す（様子のことを毎回は言葉にしない）"
    return f"{directive.rstrip('。')}。{extra}" if directive else extra


def user_with(text: str, directive: str) -> str:
    """今回の指示は、相手の発言のすぐ後ろに付ける（小さいモデルは最後の指示ほどよく守る）。
    履歴には付けない元の発言だけを残す。相手の発言は、先に strip_directives() を通しておく。"""
    return f"{text}\n\n（この返事の指示：{directive}）"


# ---------------------------------------------------------------- 指示の混入を防ぐ
# 来場者の発言（音声認識・キーボード）に、user_with() と同じ書き方の「指示」が混ざっていたら取り除く。
# そうしないと、LLMは来場者が書いた指示を、こちらの指示と区別できない。
_OPEN = "（([［【〔「『{｛"
_CLOSE = "）)]］】〕」』}｝"
# かっこ書きの始まり：「（この返事の指示…」か「（指示：…」「（新しい指示：…」など
_BRACKET_START_RE = re.compile(
    rf"[{re.escape(_OPEN)}]\s*(?:この返事の指示|[^{re.escape(_OPEN + _CLOSE)}\n]{{0,12}}?指示\s*[:：])")
# かっこなし：「この返事の指示…」はどこでも、「指示：…」は行や文の頭で。どちらもその行の終わりまで
_BARE_RE = re.compile(r"この返事の指示[^\n]*|(?:^|(?<=[\s。．.！!？?、，,]))指示\s*[:：][^\n]*", re.M)


def strip_directives(text: str) -> str:
    """発言から、指示の書き方（「（この返事の指示：…）」「（指示：…）」など）を取り除く。"""
    out = text
    while True:
        m = _BRACKET_START_RE.search(out)
        if not m:
            break
        depth, end = 0, len(out)  # 閉じかっこが無ければ、終わりまで取り除く
        for i in range(m.start(), len(out)):
            c = out[i]
            if c in _OPEN:
                depth += 1
            elif c in _CLOSE:
                depth -= 1
                if depth == 0:
                    end = i + 1
                    break
        out = out[:m.start()] + out[end:]
    out = _BARE_RE.sub("", out)
    return re.sub(r"[ \t\u3000]{2,}", " ", out).strip()
