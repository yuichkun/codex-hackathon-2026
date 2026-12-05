# ビート打ち込みの試作

色で描いたリズムから3つのドラムパターンを作り、聴き比べてタイムラインに配置する。生成と再生は端末内で行う。タイムラインは8小節、1小節は16ステップ、テンポは120 BPM。

## ローカルで起動する

Node.js 22.12以上のLTS版を使用する。初回はリポジトリをcloneし、試作フォルダのパッケージを起動する。

```sh
git clone --branch prototype/beat-entry https://github.com/yuichkun/codex-hackathon-2026.git
cd codex-hackathon-2026
npm --prefix prototypes/beat-entry ci
npm --prefix prototypes/beat-entry run dev -- --open
```

この `npm --prefix` コマンドはclone済みのリポジトリ直下からも使える。Vite+を使う場合は `cd prototypes/beat-entry`、`npm ci`、`vp run dev` の順で起動する。

起動した端末のブラウザで [タイムライン](http://127.0.0.1:3000/) を開く。ポート3000が使用中なら起動時にエラーが出る。すでにこのブランチのViteを起動している場合は、同じcloneの別ターミナルで `git pull --ff-only` を実行すると更新が反映される。ページを再読み込みすると、作成したリージョンと差し替えたサンプルはリセットされる。

## 描く、聴く、配置する

1. 空の小節をクリックしてリージョンを作り、そのリージョンをもう一度クリックして生成画面を開く。
2. 上の丸で色を選び、左側をクリックして点を置く。ドラッグすると軌跡に沿って点が並ぶ。同じ色は同じパートを表す。
3. **決定**を押すと、同じ色の丸の間隔、別の色との重なり、刻みの細かさからリズムを推定し、上に3つの候補が出る。右半分に赤を4つ等間隔に描いても、4拍の土台として解釈する。各候補の再生ボタンでループを試聴できる。右のパッドを上へ動かすとテンション、右へ動かすと密度が上がり、候補と試聴中のループに反映される。点を描き足したときは再び**決定**を押す。
4. 候補のチェックを押すと、その1小節がリージョンに入る。タイムライン上のリージョン内の再生ボタンでその区間を、タイムラインの再生ボタンで配置全体を聴ける。
5. リージョンの右端を横へドラッグし、離すと小節単位で長さが変わる。伸ばした区間は、それまでのノートの小節内の位置と前後関係から続きを生成する。短くすると末尾の区間が切り取られる。長さの上限は次のリージョンかタイムラインの末尾。

適用後のリージョンを開き直し、**Edit**でノートを編集する。範囲選択ツールでグリッドをドラッグし、循環矢印を押すと、選択した時間・楽器の範囲だけを再生成する。鉛筆ツールではセルを押してノートを追加・削除できる。再生ボタンで編集結果を試聴し、× または Esc でタイムラインに戻る。

キーボードでは Tab で操作部を選ぶ。描画面は矢印で移動し、Enter またはスペースで点を置ける。リージョン右端では左右矢印で長さを変更できる。Editのグリッドでは Shift＋矢印で選択範囲を広げられる。

`Ctrl+Z`（Macでは `⌘Z` も可）で、直前の編集を順に取り消せる。ドラッグで描いた点はひと筆単位で戻る。

## 実演MIDIで試す

生成画面で雲のダウンロードアイコンを押すと、ブラウザがGoogleの公式MIDIアーカイブ（約3.3 MB）を取得する。読み込みが終わるとボタンに下線が付き、ビート12小節とフィル8小節を使える。すでに表示中の候補も更新される。自分の演奏を使う場合は、生成画面のフォルダからビートの `.mid` を、Editの同じフォルダからフィルの `.mid` を読み込む。ローカルファイルは端末内で解析する。対応形式は4/4・PPQのStandard MIDI File形式0と1。

検索では演奏の打点を16分音符単位で照合する。再生では採用した打点の元のベロシティと拍に対する時間のずれを保持し、同じマスに入る連打も個別に鳴らす。全体のテンポはタイムラインの120 BPMに合わせる。キック・スネア系・ハット系の3音色にまとめ、必要な補助音をローカル生成器が加える。実演を読み込んでいないときも描画、生成、編集を使える。

実演例の出典はGoogle LLCの **Groove MIDI Dataset v1.0.0**。演奏から選んだ小節を抽出し、打楽器を3音色に割り当てている。試作に含めるのは取得位置と小節番号で、MIDI本体は公式配布元から読み込む。出典論文はJon Gillickほか（2019）“Learning to Groove with Inverse Sequence Transformations”。[データセットと引用情報](https://magenta.withgoogle.com/datasets/groove) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## サンプルとMIDI入力

Editの各行の左端にある楽器アイコンを押し、その音に使うオーディオファイルを選ぶ。ページを開いている間、全リージョンで同じキットを使う。標準の音を変更したい場合は、下記のWAVを差し替える。

| MIDIノート番号 | 音色 | ファイル |
| --- | --- | --- |
| 36 | キック | `audio/kick.wav` |
| 38 | スネア | `audio/snare.wav` |
| 42 | クローズドハイハット | `audio/hat.wav` |

アプリから直接鳴らす場合は、ボタン操作などのユーザージェスチャーで `await window.beatDrums.enableAudio()` を呼び、その後 `window.beatDrums.send([0x99, 36, 100])` などのMIDIメッセージを渡す。全16チャンネルのNote Onを受け取り、ベロシティで音量を変えてサンプルを最後まで鳴らす。

外部MIDI入力を使うには、Web MIDI対応ブラウザでパターンを反映したリージョンを開き、Editを選ぶ。MIDIアイコンを押し、ブラウザに確認されたらMIDIの使用を許可する。接続した機器で上表のノートを送ると同じキットが鳴る。もう一度アイコンを押すと切断する。ページを再読み込みした後は、MIDIアイコンから再接続する。

コードから接続する場合は、ボタン操作などをきっかけに `await window.beatMidiInput.connect()` を呼ぶ。`window.beatMidiInput.disconnect()` で切断できる。

## JUCE版を起動する

JUCEの `WebBrowserComponent` に、ブラウザ版と同じHTML・スクリプト・スタイル・WAVを埋め込む。CMake 3.22以上とC++17コンパイラを使用する。LinuxではGUI関連の開発パッケージとWebKitGTKを用意する。初回の構成時にJUCEのソースを取得する。[JUCEのLinux依存パッケージ](https://github.com/juce-framework/JUCE/blob/e548e97a54a083acbfc330d584419fd074409045/docs/Linux%20Dependencies.md)

リポジトリのルートからビルドして起動する（Linux）。

```sh
cmake -S prototypes/beat-entry/native -B /tmp/beat-entry-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/beat-entry-build --config Release --target BeatEntry
/tmp/beat-entry-build/BeatEntry_artefacts/Release/BeatEntry
```
