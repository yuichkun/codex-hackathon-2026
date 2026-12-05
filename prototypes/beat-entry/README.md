# ビート打ち込みの試作

リポジトリのルートで次のコマンドを実行し、[ローカルの試作](http://127.0.0.1:3000/)を開く。

```sh
python3 -m http.server 3000 --bind 127.0.0.1 --directory prototypes/beat-entry
```

起動すると空白の画面が表示される。画面を追加するときは `index.html` の `#beat-entry` を使い、ビートの状態や操作は DOM に依存しないモジュールに置く。
