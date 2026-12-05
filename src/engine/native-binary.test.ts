// The native engine is committed as a binary (engine/dist/), because only a Mac can build it.
// This fails when its source changed without the binary being rebuilt: run engine/build.sh on a
// Mac and commit engine/dist/ with the change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';

const read = (path: string) => readFileSync(new URL(`../../engine/${path}`, import.meta.url));

describe('the committed engine binary', () => {
  it('was built from the engine source as it is now', () => {
    const source = createHash('sha256')
      .update(Buffer.concat([read('Main.cpp'), read('CMakeLists.txt')]))
      .digest('hex');
    expect(read('dist/source.sha256').toString('utf8').trim()).toBe(source);
  });
});
