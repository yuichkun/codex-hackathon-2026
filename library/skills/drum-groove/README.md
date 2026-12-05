# Drum groove

ドラムの入力を素材に、先頭1小節を疎／密のジャズ、疎／密のメタルへ変える。中央は元の打点・強弱・演奏タイミングを返す。2小節目以降の素材も保持する。生成と試聴にネットワークは不要。

## 本番Macで試す

1. 曲のドラムトラックを選ぶ。見本曲にはドラムトラックがないので、見本から試す場合はタイムラインの **+ Track** で専用トラックを作り、ループを1小節にする。
2. 添付キットを鳴らす場合は下記の手順でローカル設定を読み込む。
3. 入力を使う場合はそのトラックのノートリージョンを選び、左の **Skills → Drum groove → Use selected phrase**。元の範囲にスキルを置き、素材はミュートして残す。素材のMIDI CCも有効範囲内で1回だけ再生する。空のトラックでは **Place in loop** でループの位置に作る。入力が空なら **Original** も無音。
4. ループに対象の1小節を含めて **Play**。スキルの **Controls** 内で **Sparse jazz / Dense jazz / Original / Sparse metal / Dense metal** を押すと、伴奏を鳴らしながら比較できる。**Cancel** で試聴前に戻る。**Apply** で採用し、**⌘Z** 1回で直前の値と打点が戻る。XYパッドを直接動かした場合は通常のスキル編集として記録される。
5. 打点を直接編集したい場合はスキルの **Detach** を使う。元の素材に戻りたいときは配置操作をUndoする。通常のループ、ピアノロール、範囲内のノート編集は既存の本番機能を使う。

## 元のキットを手元だけで鳴らす

Mac上でチェックアウトのルートから以下を実行する。引数には本人が取得済みのBeatmakerプリセットZIPを指定する。ターミナルへファイルをドラッグしてパスを入力できる。

```sh
python3 tools/local-drum-kit/install.py "/absolute/path/to/your-kit.zip"
```

標準出力に `manifest.json` の絶対パスが表示される。既定の出力先は `~/Library/Application Support/CodexDAW/local-drum-kit`。すでに導入済みなら既存のマニフェストを使う。別に導入するときは `--destination` で新しい絶対パスを指定する。

タイムラインでドラムの**トラック名をダブルクリック**してトラックの詳細を開き、**Local drum kit → Kit manifest (.json)** でそのファイルを選ぶ。macOSのファイル選択では **⇧⌘G** に絶対パスを入力できる。ネイティブエンジンが既存のMIDIの再生位置と強弱で8つのワンショットを鳴らす。設定は選んだトラックの現セッションだけに効く。再起動後は同じファイルを選び直す。**Clear kit** で解除する。

| MIDI | 36 | 38 | 42 | 46 | 39 | 50 | 51 | 45 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| パッド | Kick | Clap | Closed hat | Shaker | Percussion | Synth | Ride | 808 |

個々のキーを弾く試奏と外部MIDIキーボードの低遅延モニターはトラック楽器を通る。そこでも同じ音を使う場合は、導入済みのSFZ対応AU/VST3をそのトラックに挿し、**Open** で同じフォルダの `kit.sfz` を読み込む。SFZ経由だけで鳴らすこともできる。キット、生成した設定、音源を埋め込む可能性のあるプラグイン状態は本人のMacに置く。

## 既存の個人ライブラリでスキルを使う

新規ライブラリにはアプリの初回起動時にこのスキルが入る。すでにあるライブラリには、チェックアウトのルートから以下でこのスキルだけを追加できる。同名のスキルがあれば既存フォルダを保持する。

```sh
skill_parent="${LIBRARY_DIR:-$HOME/codex-hackathon-2026-library}/skills"
if [ -d "$skill_parent" ] && mkdir "$skill_parent/drum-groove"; then
  cp library/skills/drum-groove/skill.ts library/skills/drum-groove/README.md "$skill_parent/drum-groove/"
fi
```
