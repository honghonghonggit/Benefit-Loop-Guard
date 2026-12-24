import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

/** 스크립트와 스타일을 HTML 안에 넣어 파일 하나로 만든다. 서버 없이 더블클릭으로 열 수 있다. */
const oneFile: Plugin = {
  name: 'one-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const html = Object.values(bundle).find((f) => f.fileName.endsWith('.html'));
    if (!html || html.type !== 'asset') return;
    let page = String(html.source);
    for (const f of Object.values(bundle)) {
      if (f === html) continue;
      if (f.type === 'chunk' && f.isEntry) {
        page = page.replace(/<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/, '');
        // 함수로 바꿔야 코드 안의 $&가 치환 기호로 읽히지 않는다.
        page = page.replace('</body>', () => `<script type="module">${f.code.replaceAll('</script', '<\\/script')}</script>\n</body>`);
      }
      if (f.type === 'asset' && f.fileName.endsWith('.css')) page = page.replace(/<link rel="stylesheet"[^>]*href="\.\/[^"]*"[^>]*>/, () => `<style>${String(f.source)}</style>`);
      delete bundle[f.fileName];
    }
    html.source = page;
  },
};

/** 솔버 꾸러미가 wasm을 스스로 한 번 더 넣는 것을 막는다. wasm은 worker.ts가 직접 넘겨준다. */
const oneWasm = (): Plugin => ({
  name: 'one-wasm',
  enforce: 'pre',
  transform(code, id) {
    if (id.includes('highs.mjs')) return { code: code.replaceAll('new URL("highs.wasm",import.meta.url)', '"highs.wasm"').replaceAll('import.meta.url', '"https://localhost/"'), map: null };
  },
});

export default defineConfig({
  base: './',
  server: { fs: { allow: ['..'] } },
  // 파일로 연 페이지에서는 모듈 방식 작업자가 막혀서 일반 스크립트로 묶는다.
  worker: { format: 'iife', plugins: () => [oneWasm()] },
  build: { assetsInlineLimit: 10_000_000, chunkSizeWarningLimit: 10_000 },
  plugins: [oneWasm(), oneFile],
});
