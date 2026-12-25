import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const TEXT = /\.(?:js|css|svg|json|webmanifest|txt|xml)$/;
/** As for answers compressed on the fly (apps/api, @fastify/compress): below this it is not worth it. */
const MIN_BYTES = 1024;
/** Files at a time. zlib works on Node's four pool threads anyway. */
const WORKERS = 4;

const brotli = promisify(brotliCompress);
const zip = promisify(gzip);

/**
 * Writes `.br` and `.gz` beside the text files of dist/assets at the best quality, once, in place of a quick
 * compression on every request. Only hashed files: HTML is rewritten by the server for each visitor.
 * The native packages take dist as it is and must not carry the copies (Android also refuses `x.js` next to
 * `x.js.gz`), so their builds set SO_NATIVE_BUILD=1.
 */
export function precompress(): Plugin {
  return {
    name: 'precompress',
    apply: 'build',
    async writeBundle({ dir }) {
      if (process.env.SO_NATIVE_BUILD === '1' || !dir) return;
      const assets = join(dir, 'assets');
      const queue = (await readdir(assets)).filter((name) => TEXT.test(name));
      const work = async () => {
        for (let name = queue.pop(); name; name = queue.pop()) {
          const file = join(assets, name);
          const source = await readFile(file);
          if (source.length < MIN_BYTES) continue;
          const [br, gz] = await Promise.all([
            brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: source.length } }),
            zip(source, { level: 9 }),
          ]);
          await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
        }
      };
      await Promise.all(Array.from({ length: WORKERS }, work));
    },
  };
}
