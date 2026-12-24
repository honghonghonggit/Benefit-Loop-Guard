import { defineConfig } from 'vite';

// 상대 경로로 만들어 어느 폴더에 올려도(GitHub Pages 포함) 열리게 한다.
export default defineConfig({ base: './', server: { fs: { allow: ['..'] } }, worker: { format: 'es' } });
