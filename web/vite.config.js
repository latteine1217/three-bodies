export default {
  base: './',
  publicDir: process.env.DEPLOY_NO_PUBLIC === '1' ? false : 'public',
  define: {
    __DEPLOY_SCENES__: process.env.DEPLOY_SCENES ? JSON.stringify(process.env.DEPLOY_SCENES.split(',')) : 'null',
  },
  build: {
    target: 'esnext',
    outDir: process.env.DEPLOY_OUT_DIR || 'dist',
  },
  server: { port: 5173, strictPort: true },
};
