# ビート打ち込みの試作

## ブラウザで開発する

`prototype/beat-entry` ブランチのリポジトリルートから以下を実行する。Node.js 22.12 以上の LTS 版を推奨する。

```sh
cd prototypes/beat-entry
npm ci
npm run dev
```

起動した端末のブラウザで [タイムライン](http://127.0.0.1:3000/) を開く。`index.html` を保存すると Vite がページを自動で読み直す。画面・スタイル・操作はこのファイルにまとまっており、再読み込みするとタイムラインは空に戻る。ポート 3000 が使用中の場合は起動時にエラーを表示する。

タイムラインの空いている小節をクリックすると、1小節の空のリージョンができる。そのリージョンをもう一度クリックすると、リズムのイメージ用の左側と方向性用の右側を 2:1 に分けた生成画面が開く。右上の × または Esc でタイムラインに戻る。

上の丸で色を選ぶ。同じ色の丸をひとつのパートとして扱い、入力中は色と座標を記録する。左側をクリックすると丸が1個置かれ、ドラッグすると軌跡に沿って並ぶ。右のパッドは上ほどテンションが高く、右ほどノートが密になる。丸の配置とパッドの位置はリージョンごとに保持し、同じリージョンを開くと入力を再開できる。

キーボードでは Tab で小節を選び、Enter またはスペースで作成・表示できる。

## JUCE アプリで試す

JUCE の `WebBrowserComponent` に同じ HTML を埋め込む。CMake 3.22 以上と C++17 コンパイラが必要。Linux では [JUCE の Linux 依存パッケージ](https://github.com/juce-framework/JUCE/blob/e548e97a54a083acbfc330d584419fd074409045/docs/Linux%20Dependencies.md) の GUI 関連と WebKitGTK を用意する。初回の構成時に JUCE のソースを取得する。

リポジトリのルートからビルドして起動する（Linux）。

```sh
cmake -S prototypes/beat-entry/native -B /tmp/beat-entry-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/beat-entry-build --config Release --target BeatEntry
/tmp/beat-entry-build/BeatEntry_artefacts/Release/BeatEntry
```
