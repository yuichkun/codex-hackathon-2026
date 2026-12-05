# 自分のMacの準備

## 要るもの

- Node 22.12 以上
- Vite+（`vp`）。入れ方は https://viteplus.dev/guide/

```bash
node -v && vp --version
```

## 動かす

依存を入れる。最初と、pullのあとに。

```bash
vp install
```

ページをブラウザで動かす（代役エンジンで鳴る）。

```bash
vp dev
```

Macアプリとして動かす。`vp dev` を起こしたまま、別の端末で。

```bash
vp run app
```

初めて起こすときは、ここでElectron本体（約100MB）を取ってくる。`vp install` だけでは入らないことがあるので、`vp run app` が毎回確かめて、無ければ入れる。

**アプリは自分のターミナルから起こす。** AIエージェントに裏で起こさせると、エンジンは動いて再生位置も進むのに、音が聴こえないことがある（音の出力先が、自分の画面のセッションにつながらない）。

**ページの開発サーバー（`vp dev`）も、自分のターミナルから起こす。** AIエージェントに裏で起こさせると、ファイルの変更を拾わないことがある。そのときは、pullしたものや直したものが画面に出ず、古い画面のまま動く（2026-12-05、14:41から15:31までこの状態だった）。

確かめる。

```bash
vp test && vp check && vp run typecheck
```

ビューを単体で触るページは `http://127.0.0.1:5173/demos/<名前>.html`（[demos/README.md](../demos/README.md)）。

## アプリの中のAI

アプリは、パスにある `codex` コマンドを起こして使う。サインインは、その人のCodexのログインをそのまま使う（していなければ `codex login`）。

- 2026-12-05に余湖のMacで、`codex` 0.144.3 と 0.174.0 で動くことを確かめた（つなぐ、モデルの一覧、道具の呼び出し、ライブラリの中へのファイルの書き込み）。
- 使えるモデルは、アカウントとCodexの版で決まる。アプリがCodexに聞いて、AIの欄の見出しの横に選択を出す。自分のCodexの設定ファイルに書いたモデルは使わない（アカウントで使えないことがある）。
- 選択に出るモデルが少ないときは、パスの `codex` が古い。0.144.3 では `GPT-5.6-Luna` だけ、0.174.0 では8つ出る（既定は `GPT-6.2-Sol`）。上げるには `vp install -g @openai/codex@latest`。上げたら、アプリを起こし直す（動いているアプリは、起こしたときのCodexを使い続ける）。

## 音を鳴らす部分（エンジン）

エンジンはVSTを読み込むので、Macで動く。動くバイナリをrepoに置く（[architecture.md](architecture.md) の「エンジンのバイナリ」）ので、ふだんはビルドしない。

鍵盤を弾いてすぐ鳴るように、エンジンは音声デバイスを128フレームで開く。開いた大きさは、アプリを起こしたターミナルに `audio device: …, 128 frames` と出る。

- 重い音源で音が途切れるときは、大きくして起こす: `ENGINE_BUFFER=256 vp run app`。
- Bluetoothのイヤホンは、それだけで0.1秒以上遅れる。弾くときは、有線のイヤホンか本体のスピーカーを使う。

エンジンを自分でビルドする人だけ、次が要る。

```bash
xcode-select -p && cmake --version && ninja --version
```

足りないものは、Xcodeのコマンドラインツール（`xcode-select --install`）と、Homebrewの `brew install cmake ninja` で入れる。

ビルドして `engine/dist/` に置く。エンジンのソースを変えたら、これを走らせて `engine/dist/` も一緒にコミットする。

```bash
engine/build.sh
```

## VST

入っているVST3の一覧を見る。

```bash
ls /Library/Audio/Plug-Ins/VST3
```

3台に共通する音源と、デモで使う音源は未決（[open-questions.md](open-questions.md)）。
