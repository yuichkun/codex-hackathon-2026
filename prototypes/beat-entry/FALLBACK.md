`prototype/beat-midi-fallback` のリポジトリ直下で次を実行し、Chrome で `http://127.0.0.1:5261/fallback.html` を開く。Python 3 の標準機能だけで起動できる。

```sh
python3 -m http.server 5261 --bind 127.0.0.1 --directory prototypes/beat-entry
```

1. **Open kit ZIP** で手元の `CPA_BBL_80_Notorious_Kit.zip` を選ぶ。**Notorious Kit ready** と表示される。
2. **Load Google MIDI** で [Groove MIDI Dataset](https://magenta.withgoogle.com/datasets/groove) の実演を読む。ダウンロード済みなら **Open MIDI ZIP** で公式の `groove-v1.0.0-midionly.zip` を選ぶ。
3. **Kick** の 1・9、**Snare** の 5・13 など、打ちたい位置を押す。近い順に最大3件並ぶ。各行の **Play** で元の小節を1回試聴できる。別の行に切り替えるか、**Stop** で途中停止できる。

元の20ファイルから1小節ずつを検索対象にしている。曲名・ドラマー・小節は各行に表示する。元MIDIのテンポ、打点のずれ、ベロシティを保持する。キックはキットの Kick、スネアは Clap、ハットは Closed Hat、ライドは Ride で鳴らす。対応するサンプルがないタムやクラッシュは省く。キットのZIPは選んだブラウザ内で読み込む。

MIDI の出典は Google LLC の Groove MIDI Dataset v1.0.0（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。Gillick ほか（2019）[Learning to Groove with Inverse Sequence Transformations](https://proceedings.mlr.press/v97/gillick19a.html)。
