import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Bundle the real Worker entry points in memory, without writing generated JS or
// starting Wrangler. Callers supply only local mocks and test bindings.
export async function bundleWorker(...paths) {
    const { outputFiles } = buildSync({
        stdin: {
            contents: paths.map(p => 'export * from ' + JSON.stringify('./' + p) + ';').join('\n'),
            resolveDir: fileURLToPath(new URL('../', import.meta.url)),
        },
        platform: 'node',
        format: 'esm',
        bundle: true,
        write: false,
    });
    return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}
