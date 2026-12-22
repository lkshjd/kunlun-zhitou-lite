import {copyFileSync,existsSync,mkdirSync,statSync} from 'node:fs';
import {basename,join} from 'node:path';
import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

// Only the enterprise resource pane may reach the separate knowledge service.
const knowledgeProxy: Record<string, ProxyOptions> = {
  '^/enterprise-kb/(resources|add|detail|parse-original|source)$': {
    target: 'http://127.0.0.1:8766',
    changeOrigin: true,
    rewrite: path => path.replace('/enterprise-kb/', '/api/'),
    bypass(req, res) {
      if (req.method === 'POST' && req.headers['x-kunlun'] === '1' &&
          req.headers.origin === 'http://' + req.headers.host &&
          /^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '')) return;
      if (res) res.statusCode = 403;
      return false;
    },
    configure(proxy) {
      proxy.on('proxyReq', request => {
        request.setHeader('Origin', 'http://127.0.0.1:8766');
        request.removeHeader('cookie');
        request.removeHeader('authorization');
      });
    },
  },
};

export default defineConfig({
  base: './',
  plugins: [react(),{
    name:'workbench-offline-ocr',
    configResolved({root,publicDir}){
      // Copy only the two installed language models, never expose the runtime directory.
      const assets=join(publicDir,'desk-ocr');
      const sources=['node_modules/tesseract.js/dist/worker.min.js','node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
        '../runtime/resources/ocr-models/chi_sim.traineddata.gz','../runtime/resources/ocr-models/eng.traineddata.gz'];
      for(const path of sources){
        const file=join(root,path),target=join(assets,basename(file));
        if(!existsSync(file)||existsSync(target)&&statSync(target).mtimeMs>=statSync(file).mtimeMs)continue;
        mkdirSync(assets,{recursive:true});copyFileSync(file,target);
      }
    }
  }],
  // 隐藏工作窗口才会用到 pdfjs，开发服务器启动时就预先处理，
  // 否则首次用到时会重新处理依赖并刷新页面，打断正在加载的工作窗口。
  optimizeDeps: {
    include: ['pdfjs-dist/legacy/build/pdf.mjs', 'docx', 'xlsx', 'jszip', 'tesseract.js', 'pdf-lib', 'html2canvas'],
  },
  server: {
    proxy: knowledgeProxy,
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/.cache/**', '**/resources/**'] },
    fs: {
      allow: ['.'],
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.cache/**', '**/resources/**'],
    },
  },
  preview: { host: '127.0.0.1', proxy: knowledgeProxy, cors: false },
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
      },
    },
    sourcemap: false,
  },
});
