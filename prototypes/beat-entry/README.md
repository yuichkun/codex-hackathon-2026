# ビート打ち込みの試作

## ブラウザで試す

`index.html` をブラウザで開く。HTTP で試す場合は、リポジトリのルートで次のコマンドを実行し、[ローカルの試作](http://127.0.0.1:3000/)を開く。

```sh
python3 -m http.server 3000 --bind 127.0.0.1 --directory prototypes/beat-entry
```

タイムラインの空いている小節をクリックすると、1小節の空のリージョンができる。そのリージョンをもう一度クリックすると、リズムのイメージ用の左側と方向性用の右側を 2:1 に分けた生成画面が開く。右上の × または Esc でタイムラインに戻る。ページを開いている間は作ったリージョンを保持する。

キーボードでは Tab で小節を選び、Enter またはスペースで作成・表示できる。

## JUCE アプリで試す

JUCE の `WebBrowserComponent` に同じ HTML を埋め込む。CMake 3.22 以上と C++17 コンパイラが必要。Linux では [JUCE の Linux 依存パッケージ](https://github.com/juce-framework/JUCE/blob/e548e97a54a083acbfc330d584419fd074409045/docs/Linux%20Dependencies.md) の GUI 関連と WebKitGTK を用意する。初回の構成時に JUCE のソースを取得する。

リポジトリのルートからビルドして起動する（Linux）。

```sh
cmake -S prototypes/beat-entry/native -B /tmp/beat-entry-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/beat-entry-build --config Release --target BeatEntry
/tmp/beat-entry-build/BeatEntry_artefacts/Release/BeatEntry
```
