// 場景清單：id 對應 src/scenes/<id>/index.js 與 public/scenes/<id>/（素材）。新增場景時在此登記。
export const SCENES = [
  { id: 'chaotic_era', title: '三體遊戲・亂紀元', desc: '站在三體星地表，看三顆太陽不規則升落、巨日灼燒、飛星冰封。',
    load: () => import('./chaotic_era/index.js') },
  { id: 'human_computer', title: '三體遊戲・人列計算機', desc: '秦始皇的三千萬大軍以黑白旗組成計算機：站上觀陣台、走進方陣，親手對加法器下令。',
    load: () => import('./human_computer/index.js') },
];
