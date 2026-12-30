// 產出本機桌布版 dist-wallpaper/index.html：單一檔案、JS 內嵌、不發出任何請求，可用 file:// 直接開啟（給 Plash 之類的網頁桌布 app）。
// file:// 下外部 ES module 會被 CORS 擋下，內嵌的不會。開啟即為桌布模式，仍支援 ?preset= 與 ?speed=。
// 用法：npm run build:wallpaper
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'dist-wallpaper');
Object.assign(process.env, { DEPLOY_SCENES: 'simulator', DEPLOY_NO_PUBLIC: '1' });   // 須在載入 vite.config.js 之前
const { build } = await import('vite');

const { output } = await build({ root, build: { write: false, modulePreload: false, rolldownOptions: { output: { codeSplitting: false } } } });
const page = output.find((f) => f.fileName === 'index.html'), js = output.filter((f) => f.type === 'chunk');
if (!page || js.length !== 1 || output.length !== 2) throw new Error(`應只有一個 JS 與 index.html，實際為：${output.map((f) => f.fileName).join('、')}`);
if (js[0].code.includes('__VITE_')) throw new Error('JS 內有 Vite 未替換的佔位符');

let html = page.source;
const swap = (re, to) => {
  if (!re.test(html)) throw new Error(`index.html 找不到 ${re}`);
  html = html.replace(re, () => to);   // 用函式：JS 內容可能含有 $&
};
swap(/<script type="module"[^>]*src=[^>]*><\/script>/, '');
swap(/<body>/, '<body class="wallpaper">');
swap(/<\/body>/, `<script type="module">${js[0].code.replace(/<\/script/gi, '<\\/script')}</script>\n</body>`);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log(`完成：${path.join(out, 'index.html')}（${(html.length / 1024).toFixed(0)} KB）`);
