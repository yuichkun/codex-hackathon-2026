# demos

ビューや部品を、アプリ全体につなぐ前に単体で触るためのページ。

- ビューのタスクが、自分の分の `demos/<名前>.html` と `demos/<名前>.ts` を作る。
- データは [src/core/fixtures.ts](../src/core/fixtures.ts) の `demoProject` を使う。
- `vp dev` を起こすと `http://127.0.0.1:5173/demos/<名前>.html` で開ける。

決まりは [AGENTS.md](../AGENTS.md) の「ビュー」。
