// DEPLOY_SCENES（build_deploy.mjs 設定，逗號分隔）限定要打包的場景；未設定時（dev、一般 build）全部包含
const deployScenes = process.env.DEPLOY_SCENES?.split(',');
const has = (id) => JSON.stringify(!deployScenes || deployScenes.includes(id));

export default {
  base: './',
  publicDir: process.env.DEPLOY_NO_PUBLIC === '1' ? false : 'public',
  define: {
    __WITH_CHAOTIC_ERA__: has('chaotic_era'),
    __WITH_HUMAN_COMPUTER__: has('human_computer'),
  },
  build: {
    target: 'esnext',
    outDir: process.env.DEPLOY_OUT_DIR || 'dist',
  },
  server: { port: 5173, strictPort: true },
};
