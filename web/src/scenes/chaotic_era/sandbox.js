// 推演沙盒：使用者輸入三顆太陽與三體星的初始條件，在瀏覽器即時積分（nbody.js）並畫在太空視角。
// 用自己的一組天體、軌跡與標籤，透過 space.setSource 換掉畫面來源；資料播放的物件與時間軸不被改動，離開後原樣接續。
// 地面視角讀同一份推演（live.js）；推演時鐘以地面為準：天空轉得最快的東西每 1/30 秒約 2.6°，巨日掠過時自動放慢。
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { NBody, STEP, DEFAULTS, NAMES, TEMPS, figure8, randomBound, parseInput, sunRadius, luminosity, blackbody } from './nbody.js';
import { LiveSky, TAU, RATE, filmReference } from './live.js';
import { era as eraGround } from './timeline.js';
import { SUN_SCALE, TRAIL, PLANET_COLOR, eraSpace, fillTrail } from './space_data.js';
import { makeSunGPU as makeSun, makePlanetGPU as makePlanet, makeLabelGPU as makeLabel, makeTrailGPU as makeTrail } from './space_gpu.js';

const SAMPLE = 20;            // 每 20 個基準步長（0.002）取一個軌跡點；質量大時步長等分成 sim.sub 份，取點間隔不變
const MAX_STEPS = 5000;       // 每幀最多推演的步數（約 2 ms）；超過就放慢推演，不累積到下一幀
const N = Math.ceil(TRAIL / (SAMPLE * STEP)) + 2;
const T_NORMAL = 288;         // 照度等於原資料恆紀元平均時的地表溫度（K，假設同地球）；T ∝ 照度^(1/4)
const HABITABLE = [253, 333]; // 恆紀元的溫度範圍（K，-20 到 60 °C）
const HOLD = 1;               // 主導的太陽易手後，要再穩定這麼久才算回到恆紀元
const ARROW = 0.25;           // 速度箭頭：每單位速度的長度

// 模擬座標（z 向上）↔ 畫面座標（Y 向上），同 sim/orbits.py 的 to3
const toView = (a, i, out) => out.set(a[i], a[i + 2], -a[i + 1]);
const toSim = (v) => [v.x, -v.z, v.y];
const text = (x) => String(+x.toFixed(6));

// 原資料在模擬時間 t 的狀態；速度取 orbits.bin 前後各一個取樣的差分。t 夾在資料範圍內，否則差分兩端會落在同一點、速度變成 0
export function stateAt(orbits, t) {
  const { meta } = orbits, { t0, dt, samples } = meta, t1 = t0 + (samples - 1) * dt;
  t = THREE.MathUtils.clamp(t, t0, t1);
  const a = Math.max(t - dt, t0), b = Math.min(t + dt, t1), at = (s, i) => orbits.at(s, i, new THREE.Vector3());
  return { mass: meta.mass, temp: TEMPS, pos: [0, 1, 2, 3].map((i) => toSim(at(t, i))), vel: [0, 1, 2, 3].map((i) => toSim(at(b, i).sub(at(a, i)).divideScalar(b - a))) };
}

export function createSandbox({ space, tl }) {
  const root = document.querySelector('#sandbox'), { meta, orbits } = space;
  let mode = 'off';           // off → edit（輸入）→ run ⇄ pause；重置回 edit
  let sim = null, cur = null, view = null, acc = 0, clock = 0, heat = 1, host = -1, held = 0, flux = [0, 0, 0], broken = false;
  // 地面天象。t0：推演時間 0 對應的絕對時間，自轉相位接續資料播放的目前時刻；seed：「目前時刻」未改動時接續影片的地表溫度與曝光
  const ref = filmReference(orbits, tl), { fluxUnit } = ref, live = new LiveSky(ref);
  let t0 = 0, seed = null, stars = null;

  // === 面板 ===
  const cells = (f, i) => [0, 1, 2].map((k) => `<input inputmode="decimal" data-key="${f}.${i}.${k}" aria-label="${NAMES[i]} ${f === 'pos' ? '位置' : '速度'} ${'xyz'[k]}">`).join('');
  const one = (key, label) => `<span>${label}</span><input inputmode="decimal" data-key="${key}" aria-label="${label}">`;
  root.innerHTML = `
    <header><b>推演沙盒</b><button data-act="fold" aria-expanded="true">收合</button><button data-act="close">離開沙盒</button></header>
    <div class="body">
      <div class="presets"><button data-preset="now">目前時刻</button><button data-preset="figure8">8 字形解</button><button data-preset="random">隨機</button></div>
      ${NAMES.map((n, i) => `<fieldset><div class="name"><i class="dot"></i>${n}</div>
        ${i < 3 ? `<div class="row two">${one(`mass.${i}`, '質量')}${one(`temp.${i}`, '溫度 K')}</div>` : ''}
        <div class="row"><span>位置 xyz</span>${cells('pos', i)}</div><div class="row"><span>速度 xyz</span>${cells('vel', i)}</div></fieldset>`).join('')}
      <fieldset><label class="name"><input type="checkbox" data-key="contain" checked>飛太遠時減速折返</label>
        <div class="row two">${one('containR', '半徑')}${one('containK', '強度')}</div><div class="row two">${one('containDamp', '阻尼')}</div></fieldset>
      <details><summary>單位與假設</summary>重力常數 G = 1；x、y 是軌道面，z 向上。太陽半徑 ∝ 質量^0.8，光度 ∝ 半徑²×溫度⁴，溫度也決定顏色。三體星沒有質量，不影響太陽。
        「目前時刻」只有位置、速度與質量來自資料，表面溫度是假設值。</details>
    </div>
    <footer><div class="error" role="alert"></div><button class="primary" data-act="go"></button><button data-act="reset">重置</button></footer>`;
  const $ = (s) => root.querySelector(s), inputs = [...root.querySelectorAll('[data-key]')], field = Object.fromEntries(inputs.map((e) => [e.dataset.key, e]));
  const dots = [...root.querySelectorAll('.dot')], go = $('[data-act=go]'), reset = $('[data-act=reset]'), fold = $('[data-act=fold]'), speed = document.querySelector('#speed');

  const row = (f, i) => [0, 1, 2].map((k) => field[`${f}.${i}.${k}`].value);
  const read = () => parseInput({ mass: [0, 1, 2].map((i) => field[`mass.${i}`].value), temp: [0, 1, 2].map((i) => field[`temp.${i}`].value),
    pos: [0, 1, 2, 3].map((i) => row('pos', i)), vel: [0, 1, 2, 3].map((i) => row('vel', i)),
    contain: field.contain.checked, containR: field.containR.value, containK: field.containK.value, containDamp: field.containDamp.value });

  // 目前時刻取自時間軸的播放幀：space.state 要等太空視角畫過一幀才更新，剛切過來時還是舊的
  const PRESETS = { now: () => stateAt(orbits, tl.state(+document.querySelector('#time').value).t), figure8, random: randomBound };
  function preset(name) {
    const q = PRESETS[name](), s = tl.state(+document.querySelector('#time').value);
    t0 = s.t;
    seed = name === 'now' ? s : null;
    for (let i = 0; i < 4; i++) {
      if (i < 3) { field[`mass.${i}`].value = text(q.mass[i]); field[`temp.${i}`].value = text(q.temp[i]); }
      for (const f of ['pos', 'vel']) q[f][i].forEach((x, k) => { field[`${f}.${i}.${k}`].value = text(x); });
    }
    field.contain.checked = true;   // 「隨機」靠收束保證有界
    for (const k of ['containR', 'containK', 'containDamp']) field[k].value = DEFAULTS[k];
    preview();
    mark(name);
  }
  const mark = (name) => { for (const b of root.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', b.dataset.preset === name); };

  // === 畫面 ===
  function build() {
    const track = { meta: { samples: N, t0: 0, dt: SAMPLE * STEP }, data: new Float32Array(N * 12) };
    const uniforms = { uT: uniform(0), uFull: uniform(0), uStart: uniform(0), uPixel: space.trail.uPixel };
    const suns = [0, 1, 2].map(() => makeSun([1, 1, 1], meta.r_sun * SUN_SCALE)), planet = makePlanet([0, 1, 2]);
    planet.userData.obs.visible = false;   // 觀測者的地平面只在資料播放時畫；沙盒的地面天象由 live.js 計算
    const bodies = [...suns, planet], trails = bodies.map((_, i) => makeTrail(track, i, i < 3 ? [1, 1, 1] : PLANET_COLOR, uniforms));
    const arrows = bodies.map(() => new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, 0xffffff));
    // 收束半徑：面向鏡頭的細圈，也就是該球面的輪廓。WebGPU 沒有 line loop，首尾各放一點閉合
    const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...Array(129)].map((_, i) => new THREE.Vector3(Math.cos(i * Math.PI / 64), Math.sin(i * Math.PI / 64), 0))),
      new THREE.LineBasicNodeMaterial({ color: 0x5a7a90, transparent: true, opacity: 0.35, depthWrite: false }));
    const group = new THREE.Group();
    group.add(...bodies, ...trails, ...arrows, ring);
    const labels = NAMES.map((n, i) => makeLabel(n, i < 3 ? '#f3ece0' : '#a5f5dc', 14, i < 3 ? [-0.25, -0.35] : [1.35, 1.1]));
    return { track, uniforms, suns, planet, bodies, trails, arrows, ring, labels, group, center: new THREE.Vector3(), update };
  }

  // 由目前的 sim 更新天體位置、照度與顏色
  function pose() {
    const { bodies, suns, planet, center, ring } = view, { x, m } = sim;
    bodies.forEach((b, i) => toView(x, i * 3, b.position));
    toView(sim.centerOfMass(), 0, center);
    ring.position.copy(center);
    ring.quaternion.copy(space.camera.quaternion);
    ring.visible = sim.p.contain;
    ring.scale.setScalar(sim.p.containR);
    const u = planet.userData.u;
    suns.forEach((s, i) => {
      flux[i] = stars.gain[i] / sim.sunDistance(i) ** 2;
      s.userData.gain.value = THREE.MathUtils.clamp(1.25 * Math.pow(flux[i], 0.2), 0.7, 2.2);   // 與資料播放相同的亮度壓縮
      s.userData.time.value = sim.t * 6;
      u.uDir.value[i].copy(s.position).sub(planet.position).normalize();
      u.uLit.value[i].set(...s.userData.rgb).multiplyScalar(1.6 * Math.pow(Math.min(flux[i], 30), 0.6));
    });
    planet.visible = sim.crashed < 0;
  }

  // 套用輸入並顯示初始位置與速度箭頭；輸入有誤時保留上一個有效畫面
  function preview() {
    const r = read();
    for (const e of inputs) { const bad = r.errors.some((x) => x.key === e.dataset.key); e.classList.toggle('bad', bad); e.setAttribute('aria-invalid', bad); }
    $('.error').textContent = r.errors.length ? r.errors[0].msg + (r.errors.length > 1 ? `（另有 ${r.errors.length - 1} 處）` : '') : '';
    go.disabled = mode === 'edit' && r.errors.length > 0;
    for (const k of ['containR', 'containK', 'containDamp']) field[k].disabled = mode !== 'edit' || !field.contain.checked;
    if (r.errors.length) return;
    cur = r;
    sim = new NBody(r.init, r.params);
    acc = 0; clock = 0; host = -1; held = HOLD; broken = false;
    view.suns.forEach((s, i) => {
      const rgb = s.userData.rgb = blackbody(r.init.temp[i]);
      s.userData.color.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
      s.userData.setScale(sunRadius(r.init.mass[i]) / meta.r_sun);
      view.trails[i].material.uniforms.uColor.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
      dots[i].style.background = `#${s.userData.color.value.getHexString()}`;
    });
    dots[3].style.background = `#${new THREE.Color(...PLANET_COLOR).getHexString()}`;
    stars = { gain: r.init.mass.map((m, i) => luminosity(m, r.init.temp[i]) * fluxUnit), radius: r.init.mass.map(sunRadius), color: r.init.temp.map(blackbody) };
    live.reset(stars, sim.x, sim.v, t0, seed);
    pose();
    heat = flux[0] + flux[1] + flux[2];
    const d = new THREE.Vector3();
    view.arrows.forEach((a, i) => {
      const len = toView(sim.v, i * 3, d).length() * ARROW;
      a.visible = mode === 'edit' && len > 1e-6;
      a.position.copy(view.bodies[i].position);
      if (len > 1e-6) { a.setDirection(d.normalize()); a.setLength(len, Math.min(0.08, len * 0.4), Math.min(0.04, len * 0.2)); }
      a.setColor(i < 3 ? view.suns[i].userData.color.value : new THREE.Color(...PLANET_COLOR));
    });
    // 軌跡清空：全部填成起點，只畫有效的取樣
    for (let k = 0; k < N; k++) recordAt(k);
    view.count = 1;
    showTrails();
  }
  const recordAt = (k) => { for (let i = 0; i < 4; i++) view.track.data.set([sim.x[i * 3], sim.x[i * 3 + 2], -sim.x[i * 3 + 1]], (k * 4 + i) * 3); };
  function showTrails() {
    view.track.meta.t0 = (Math.floor(sim.steps / (SAMPLE * sim.sub)) - N + 1) * SAMPLE * STEP;
    view.uniforms.uT.value = sim.t;
    view.trails.forEach((m, i) => {
      m.visible = view.count > 1;   // 只有一個取樣時沒有線段可畫；WebGPU 對 0 個頂點的繪製會發警告
      fillTrail(m.geometry, view.track, i);
      m.geometry.setDrawRange((N - view.count) * 6, (view.count - 1) * 6);
    });
  }

  // 推演到「天空轉過 turn 弧度」或「經過 span 模擬單位」為止，一次一個基準步長；超出的部分記在 acc，下次扣掉
  function run(turn, span = Infinity) {
    let sampled = false, budget = span < Infinity ? Infinity : MAX_STEPS;
    acc += Math.min(turn, 1e9);
    for (let n = Math.round(span / STEP); acc > 0 && n > 0 && budget >= sim.sub; n--, budget -= sim.sub) {
      for (let k = 0; k < sim.sub; k++) sim.step();
      if (!sim.x.every(Number.isFinite)) { broken = true; setMode('pause'); return; }
      if (sim.collision) { broken = true; pose(); setMode('pause'); break; }   // 太陽相撞：天體與天空都停在這一刻，只能重置
      // 三體星墜毀後地面停在最後一刻的天象，太空視角仍以自轉的速率繼續
      acc -= sim.crashed < 0 ? live.step(sim.x, sim.v, t0 + sim.t, STEP) : ref.observer.omega * STEP;
      if (sim.steps % (SAMPLE * sim.sub)) continue;
      view.track.data.copyWithin(0, 12);
      recordAt(N - 1);
      view.count = Math.min(view.count + 1, N);
      sampled = true;
      if (sim.crashed >= 0) continue;
      // 紀元判斷用的狀態：平滑後的照度、主導的太陽（重力最大者，同 simulate.py）維持了多久
      const h = SAMPLE * STEP, d2 = [0, 1, 2].map((i) => sim.sunDistance(i) ** 2), pull = d2.map((x, i) => sim.m[i] / x), top = pull.indexOf(Math.max(...pull));
      heat += (d2.reduce((s, x, i) => s + stars.gain[i] / x, 0) - heat) * h / TAU;
      held = host < 0 || top === host ? held + h : 0;
      host = top;
    }
    acc = Math.min(acc, 0);
    if (sampled) showTrails();
    view.uniforms.uT.value = sim.t;
  }
  const advance = (span) => run(Infinity, span);   // 直接推進一段模擬時間（測試用）

  // 兩個視角共用：正在顯示的視角每幀呼叫一次，切換時推演時間自然連續
  function update(dt) {
    if (mode === 'run') {
      const wall = Math.min(dt, 0.1) * +speed.value;   // 切頁回來時不一次補算
      clock += wall;
      run(wall * RATE);
    }
    if (!broken) pose();
  }

  // 地面的即時 state；沒有推進時重複呼叫，結果不變
  function ground(out) {
    if (sim.crashed < 0 && !broken) live.settle(sim.x, sim.v, t0 + sim.t, acc);
    return live.fill(out);
  }

  // === 狀態 ===
  function setMode(next) {
    mode = next;
    const edit = mode === 'edit';
    document.body.classList.toggle('sandbox', mode !== 'off');
    for (const e of [...inputs, ...root.querySelectorAll('[data-preset]')]) e.disabled = !edit;
    go.textContent = edit ? '開始推演' : mode === 'run' ? '暫停 (P)' : '繼續 (P)';
    go.disabled = broken;
    reset.hidden = edit;
  }
  const setFold = (on) => { root.classList.toggle('collapsed', on); fold.textContent = on ? '展開' : '收合'; fold.setAttribute('aria-expanded', !on); };
  function toggleRun() {
    if (mode === 'edit') {
      if (read().errors.length) return;
      setMode('run');
      preview();
      setFold(true);
    } else if (!broken) setMode(mode === 'run' ? 'pause' : 'run');
  }
  function toEdit() { broken = false; setMode('edit'); setFold(false); preview(); }
  function open() {
    if (mode !== 'off') return;
    view ??= build();
    setMode('edit');
    setFold(false);
    preset('now');
    space.setSource(view);
  }
  function close() {
    if (mode === 'off') return;
    setMode('off');
    space.setSource(null);
  }

  // onGround：地面視角的紀元名稱另看地平線與地表冷熱（timeline.js 的 era）
  function hud(onGround = false) {
    if (mode === 'edit') return onGround ? { era: '設定初始條件', clock: '畫面為推演起點的天空' } : { era: '設定初始條件', clock: `箭頭＝速度，細圈＝收束半徑，太陽大小放大 ${SUN_SCALE} 倍` };
    const clock = `推演時間 t = ${sim.t.toFixed(2)}${mode === 'pause' ? '・已暫停' : ''}`;
    if (sim.collision) return { era: `${NAMES[sim.collision.i]} 與${NAMES[sim.collision.j]} 相撞，推演停止`, clock: `推演時間 t = ${sim.t.toFixed(2)}` };
    if (broken) return { era: '數值發散，請重置並調整輸入', clock };
    const T = T_NORMAL * Math.pow(heat, 0.25), total = flux[0] + flux[1] + flux[2], crashed = sim.crashed >= 0;
    const stable = held >= HOLD && T > HABITABLE[0] && T < HABITABLE[1];
    // 沿用太空視角的判斷；它以 1 單位距離對應的視半徑定義飛星，所以視半徑一律用質量 1 的太陽換算
    const ang = [0, 1, 2].map((i) => Math.asin(Math.min(meta.r_sun / sim.sunDistance(i), 1)));
    const era = crashed ? `三體星墜入${NAMES[sim.crashed]}` : sim.ejected() ? '三體星被甩出，飛向深空' : onGround ? eraGround({ t: stable ? -1 : 1, ang: live.ang, temp: live.temp, sunDir: live.sun.map(([, y]) => ({ y })) }, 0) : eraSpace({ t: stable ? -1 : 1, ang }, 0, meta.r_sun);
    const r = sim.radii().map((d, i) => `${'ABC'[i]} ${d.toFixed(2)}${sim.p.contain && d > sim.p.containR ? '（折返中）' : ''}`).join('　');
    const env = crashed ? '' : `行星照度 ${total.toFixed(2)}×恆紀元　地表約 ${Math.round(T - 273)} °C\n`;
    return { era, clock, readout: `${env}太陽離質心　${r}\n能量漂移 ${sim.drift().toExponential(1)}${sim.dissipated > 0 ? `　收束已消耗能量 ${sim.dissipated.toFixed(3)}` : ''}` };
  }

  return {
    get active() { return mode !== 'off'; },
    get mode() { return mode; },
    get sim() { return sim; },
    get stars() { return stars; },
    get clock() { return clock; },   // 推演中經過的秒數（含變速）
    live, ref, open, close, advance, update, ground, hud,
    bindUI() {
      const openBtn = document.querySelector('#sandbox-open');
      openBtn.onclick = () => { openBtn.blur(); open(); };
      go.onclick = toggleRun;
      reset.onclick = toEdit;
      fold.onclick = () => setFold(!root.classList.contains('collapsed'));
      $('[data-act=close]').onclick = close;
      for (const b of root.querySelectorAll('[data-preset]')) b.onclick = () => preset(b.dataset.preset);
      root.addEventListener('input', () => { seed = null; preview(); mark(null); });
      addEventListener('keydown', (e) => { if (e.code === 'KeyP' && !e.repeat && (mode === 'run' || mode === 'pause') && !e.target.matches?.('input')) toggleRun(); });
    },
  };
}
