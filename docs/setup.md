# 自分のMacの準備

状態: 途中。構成（[architecture.md](architecture.md)）が合意されたら、起動の手順を足す。

## 音を鳴らす部分（エンジン）

エンジンはVSTを読み込むので、Macで動く。動くバイナリをrepoに置く（[architecture.md](architecture.md) の「エンジンのバイナリ」）ので、ふだんはビルドしない。

エンジンを自分でビルドする人だけ、次が要る。

```bash
xcode-select -p && cmake --version && ninja --version
```

3つとも表示されればよい。足りないものを入れる。

Xcodeのコマンドラインツール:

```bash
xcode-select --install
```

CMake と Ninja（Homebrew）:

```bash
brew install cmake ninja
```

## Node

構成の案ではNodeを使う。必要な版は、構成が決まったら書く。

```bash
node -v
```

## VST

入っているVST3の一覧を見る。

```bash
ls /Library/Audio/Plug-Ins/VST3
```

3台に共通する音源と、デモで使う音源は未決（[open-questions.md](open-questions.md)）。
