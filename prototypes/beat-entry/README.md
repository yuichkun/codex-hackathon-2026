# ビート打ち込みの試作

ドラムマシン式の8レーンに、8分・16分・32分音符で打ち込み、3つのドラムパターンを聴き比べてタイムラインに配置する。1小節は4/4、タイムラインは8小節、テンポは120 BPM。

## ローカルで起動する

Macのデモ版はNode.js 22.12以上で動く。取得済みの `CPA_BBL_80_Notorious_Kit.zip` を「ダウンロード」に置き、デモフォルダの `Start Beat Entry.command` を開く。ブラウザが起動してキットを自動で読み込む。ターミナルからは同じフォルダで `node stage.mjs` を実行できる。通常はポート3000を使い、使用中なら空きポートで開く。

開発時はリポジトリからViteを起動する。

```sh
git clone --branch prototype/beat-entry https://github.com/yuichkun/codex-hackathon-2026.git
cd codex-hackathon-2026
npm --prefix prototypes/beat-entry ci
npm --prefix prototypes/beat-entry run dev -- --open
```

Vite+を使う場合はリポジトリ直下で依存関係をインストールし、`vp run dev` で起動する。

起動した端末のブラウザで [タイムライン](http://127.0.0.1:3000/) を開く。ポート3000が使用中なら起動時にエラーが出る。すでにこのブランチのViteを起動している場合は、同じcloneの別ターミナルで `git pull --ff-only` を実行すると更新が反映される。ページを再読み込みするとタイムラインは初期状態に戻り、同じオリジンで保存したキットは復元される。

## お手本と手描きを記録する

試作のURLの末尾に `?calibration=1` を付けると計測画面が開く。ローカルでは [キャリブレーション](http://127.0.0.1:3000/?calibration=1) を開く。

1. お手本の打点を見ながら再生ボタンで聴き、自分ならどう描くかを色の丸で入力する。右のパッドで密度とテンションを指定する。
2. **Confirm**を押すと、そのお手本と入力、設定、生成した3候補を1試行として端末に保存する。各候補を聴き比べ、**Next reference**で繰り返す。
3. **Export JSON**で、このブラウザに保存した試行をまとめて取り出す。丸は入力した順に、左上を原点とする描画面内の相対座標で記録される。お手本・候補のMIDIノートにはタイミングとベロシティが入る。

お手本はこの試作用に作った1小節のMIDI。計測ログは同じブラウザ・同じサイトで再度開いても残る。サイトデータを消す前や別の端末に移るときは、先にJSONを書き出して保管する。推定の調整に使う試行と、調整後の聴き比べに取っておくお手本は、お手本IDで区別できる。

## 打ち込む、聴く、配置する

1. 空の小節をクリックしてリージョンを作り、そのリージョンをもう一度クリックして生成画面を開く。
2. **1/8**、**1/16**、**1/32** で入力グリッドの細かさを選ぶ。初期表示は1小節16ステップ。下から Kick、Clap、Percussion、808、Synth、Closed Hat、Shaker、Ride の順に並ぶ。楽器の行で鳴らしたいマスを押す。もう一度押すと消える。最初の1音から上に3候補が並び、入力を変えるとすぐに更新される。候補の再生ボタンでループを聴き比べられる。
3. パッドの中心では、中央の候補で入力したリズムをそのまま聴ける。左の **Chill** では打点を間引き、右の **Jazz** ではスウィングとキック・クラップの掛け合いを加える。下の **Acoustic** は柔らかな音と抑えた強弱、上の **Metal** は強いアタックとキックの連打を使う。試聴しながらパッドを動かして比較できる。
4. 候補のチェックを押すと、その1小節がリージョンに入る。タイムライン上のリージョン内の再生ボタンでその区間を、タイムラインの再生ボタンで配置全体を聴ける。
5. リージョンの右端を横へドラッグし、離すと小節単位で長さが変わる。伸ばした区間は、それまでのノートの小節内の位置と前後関係から続きを生成する。短くすると末尾の区間が切り取られる。長さの上限は次のリージョンかタイムラインの末尾。

適用後のリージョンを開き直し、**Edit**でノートを編集する。範囲選択ツールでグリッドをドラッグし、循環矢印を押すと、選択した時間・楽器の範囲だけを再生成する。鉛筆ツールではセルを押してノートを追加・削除できる。再生ボタンで編集結果を試聴し、× または Esc でタイムラインに戻る。

キーボードでは Tab で操作部を選ぶ。入力グリッドでは矢印でマスを移動し、Enter またはスペースで音を追加・削除できる。リージョン右端では左右矢印で長さを変更できる。Editのグリッドでは Shift＋矢印で選択範囲を広げられる。

`Ctrl+Z`（Macでは `⌘Z` も可）で、直前の編集を順に取り消せる。打ち込んだ音は1回の操作ごとに戻る。

## Decisions APIで候補の演奏方針を選ぶ

環境変数または試作フォルダの `.env.local` にサーバー専用の `OPENAI_API_KEY` を設定すると、入力が落ち着いたところで、1小節の楽器と打点、パッドの位置を同じオリジンの `POST /api/groove-decision` に送る。サーバーがOpenAI Decisions APIにリズムと奏法の2つを尋ね、応答を左右の候補に反映する。パッドの中心で中央の候補を再生すると元の入力を確認できる。録音・読み込んだMIDIファイル・計測ログは送信しない。応答待ちやオフラインでも端末内で候補を試聴できる。[OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions)

本人限定のホスト版では、サイトのサーバー側シークレットに同名のキーを設定してデプロイする。

## 実演MIDIで試す

生成画面で雲のダウンロードアイコンを押すと、ブラウザがGoogleの公式MIDIアーカイブ（約3.3 MB）を取得する。読み込みが終わるとボタンに下線が付き、ビート12小節とフィル8小節を使える。すでに表示中の候補も更新される。自分の演奏を使う場合は、生成画面のフォルダからビートの `.mid` を、Editの同じフォルダからフィルの `.mid` を読み込む。ローカルファイルは端末内で解析する。対応形式は4/4・PPQのStandard MIDI File形式0と1。

検索では演奏の打点を16分音符単位で照合する。再生では採用した打点の元のベロシティと拍に対する時間のずれを保持し、同じマスに入る連打も個別に鳴らす。全体のテンポはタイムラインの120 BPMに合わせる。8つのキット音色に対応し、近いGM音色や電子ドラムの奏法は対応する楽器にまとめる。実演を読み込んでいないときも打ち込み、生成、編集を使える。

実演例の出典はGoogle LLCの **Groove MIDI Dataset v1.0.0**。演奏から選んだ小節を抽出し、打楽器を試作のキットに割り当てている。試作に含めるのは取得位置と小節番号で、MIDI本体は公式配布元から読み込む。出典論文はJon Gillickほか（2019）“Learning to Groove with Inverse Sequence Transformations”。[データセットと引用情報](https://magenta.withgoogle.com/datasets/groove) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## サンプルとMIDI入力

全再生経路で **Capsun ProAudioのNotorious Kit** を使う。プリセットの各WAV、トリム、音量を使い、弱打は同じ音源をベロシティで鳴らす。

ローカルでは取得済みのZIPをマシンの `~/Downloads` から読み込む。別の場所にある場合は `BEAT_ENTRY_KIT_PATH` にZIPの絶対パスを指定できる。本人限定のホスト版では、初回にZIPを選び、その端末のブラウザに保存する。音源が見つからないときはキット選択が表示され、キットが読み込まれるまで再生は無音になる。

| MIDIノート | Notorious Kitの音色 |
| --- | --- |
| 36 | Kick |
| 38 | Clap |
| 39 | Percussion |
| 42 | Closed Hat |
| 45 | 808 |
| 46 | Shaker |
| 50 | Synth |
| 51 | Ride |

アプリから直接鳴らす場合は、ボタン操作などのユーザージェスチャーで `await window.beatDrums.enableAudio()` を呼び、その後 `window.beatDrums.send([0x99, 36, 100])` などのMIDIメッセージを渡す。全16チャンネルのNote Onを受け取り、ベロシティで音量を変えてプリセット指定の区間を鳴らす。

外部MIDI入力を使うには、Web MIDI対応ブラウザでパターンを反映したリージョンを開き、Editを選ぶ。MIDIアイコンを押し、ブラウザに確認されたらMIDIの使用を許可する。接続した機器で上表のノートを送ると同じキットが鳴る。もう一度アイコンを押すと切断する。ページを再読み込みした後は、MIDIアイコンから再接続する。

コードから接続する場合は、ボタン操作などをきっかけに `await window.beatMidiInput.connect()` を呼ぶ。`window.beatMidiInput.disconnect()` で切断できる。

## JUCE版を起動する

JUCEの `WebBrowserComponent` に、ブラウザ版と同じHTML・スクリプト・スタイルを埋め込む。CMake 3.22以上とC++17コンパイラを使用する。LinuxではGUI関連の開発パッケージとWebKitGTKを用意する。初回の構成時にJUCEのソースを取得する。[JUCEのLinux依存パッケージ](https://github.com/juce-framework/JUCE/blob/e548e97a54a083acbfc330d584419fd074409045/docs/Linux%20Dependencies.md)

リポジトリのルートからビルドして起動する（Linux）。

```sh
cmake -S prototypes/beat-entry/native -B /tmp/beat-entry-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/beat-entry-build --config Release --target BeatEntry
/tmp/beat-entry-build/BeatEntry_artefacts/Release/BeatEntry
```

ブラウザと同じDecisions APIをJUCE版で利用するには、同じコンピューターでViteを起動し、実行ファイルに `--local-server` を付けて起動する。通常起動では内蔵の画面から端末のNotorious Kitを読み込む。

## 演奏済みMIDIの検索実験

このブランチでは、手元の「beat」MIDIから1小節の演奏を検索する。キック・バックビートなどの音色と、32分音符単位に丸めた打点で近さを測る。再生には元のMIDIのタイミングとベロシティを使う。ユーザーが入力したアクセントや細かい連打は保持し、近い演奏の打点を二重に鳴らさない。4拍中3拍に入力がある場合は空いている拍を休符として扱う。小節全体に1〜2打しかない場合、その空白だけで休符を確定することはできない。

`beatSequence.shortlist(events, pad, plan)` は近い演奏を最大3件、端末内だけで使うIDとスコアで返す。`beatSequence.audition(events, pad, plan, id)` で各候補を比較できる。`generate(...)[1]` は入力そのもの。十分に近い演奏が見つからない場合の外側候補には従来の生成器を使う。

以下をこのディレクトリで実行すると、同じ入力と16通りのスタイル指定について、実験前の `8a6c014` と比較できる。既定の比較にはスクリプト内で作る16本の合成MIDIを使う。外部APIやダウンロードは不要。

```sh
node tools/compare-performed-retrieval.cjs
node tools/compare-performed-retrieval.cjs --audition-dir /tmp/beat-comparison
```

試聴先には作業ツリー外の未作成ディレクトリを指定する。`original.mid` がユーザー入力、`baseline-left.mid` が以前の左候補、`rank-1.mid` から `rank-3.mid` が検索結果。書き出し条件は120 BPM、9600 PPQ、中央のXYと swing/brush。対象とする手元のライセンス済みMIDIファイルをコマンド末尾に指定することもできる。比較表示ではファイル名を匿名化する。
