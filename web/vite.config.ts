import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { prepare } from './prepared.ts';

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

/** 솔버 꾸러미가 wasm을 스스로 한 번 더 넣는 것을 막는다. wasm은 engine.ts가 직접 넘겨준다. */
const oneWasm = (): Plugin => ({
  name: 'one-wasm',
  enforce: 'pre',
  transform(code, id) {
    if (!id.includes('highs.mjs')) return;
    // 1.16.1은 설명과 달리 wasmBinary를 받지 않고 늘 주소로 불러온다. 주소로 불러오기를 막는 곳이 있어 받은 값을 쓰게 고친다.
    const slots = [['var wasmBinary;', 'var wasmBinary=Module["wasmBinary"];'], ['function getBinarySync(file){', 'function getBinarySync(file){if(wasmBinary)return wasmBinary;']];
    for (const [from, to] of slots) {
      if (!code.includes(from)) throw new Error('highs의 코드가 바뀌어 wasm을 넘겨줄 수 없습니다. web/vite.config.ts를 확인하세요');
      code = code.replace(from, to);
    }
    return { code: code.replaceAll('new URL("highs.wasm",import.meta.url)', '"highs.wasm"').replaceAll('import.meta.url', '"https://localhost/"'), map: null };
  },
});

/** 준비된 사례의 답을 화면 코드에 끼워 넣는다. 처음 한 번 계산하는 데 수십 초 걸린다. */
let text: Promise<string> | null = null;
const answers: Plugin = {
  name: 'prepared-answers',
  resolveId: (id) => (id === 'virtual:prepared' ? '\0prepared' : null),
  load: async (id) => (id === '\0prepared' ? `export default ${JSON.stringify(await (text ??= prepare()))}` : null),
};

export default defineConfig({
  base: './',
  server: { fs: { allow: ['..'] } },
  // 파일로 연 페이지에서는 모듈 방식 작업자가 막혀서 일반 스크립트로 묶는다.
  worker: { format: 'iife', plugins: () => [oneWasm()] },
  build: { assetsInlineLimit: 10_000_000, chunkSizeWarningLimit: 10_000 },
  plugins: [answers, oneWasm(), oneFile],
});
