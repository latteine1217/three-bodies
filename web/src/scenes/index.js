// 場景清單：id 對應 src/scenes/<id>/index.js 與 public/scenes/<id>/（素材）。新增場景時在此登記。
// __WITH_*__ 由 vite.config.js 在編譯期換成 true／false：部署版不含的場景連同 import() 一起移除，不會產生 chunk。
export const SCENES = [
  { id: 'simulator', backend: 'webgpu', title: '三體模擬器', desc: '即時三體軌道推演：自由調整三顆太陽與行星、即時觀測恆／亂紀元儀表板，一鍵切換太空與三體星地表。',
    load: () => import('./simulator/index.js') },
  ...(__WITH_CHAOTIC_ERA__ ? [{ id: 'chaotic_era', backend: 'webgpu', title: '三體遊戲・亂紀元', desc: '站在三體星地表，看三顆太陽不規則升落、巨日灼燒、飛星冰封（電影分鏡版）。',
    load: () => import('./chaotic_era/index.js') }] : []),
  ...(__WITH_HUMAN_COMPUTER__ ? [{ id: 'human_computer', backend: 'webgpu', title: '三體遊戲・人列計算機', desc: '秦始皇的三千萬大軍以黑白旗組成計算機：站上觀陣台、走進方陣，親手對加法器下令。',
    load: () => import('./human_computer/index.js') }] : []),
];
