// 獨立三體模擬器場景（原生 WebGPU）：啟動即進即時推演（零 84 MB 預載），太空與三體星寫實地表無縫切換，搭配經典預設庫與紀元儀表板。
import * as THREE from 'three/webgpu';
import { NBody, STEP, R_SUN, NAMES, sunRadius, luminosity, blackbody } from '../chaotic_era/nbody.js';
import { dropFailedTextures } from '../../engine/shaderlib.js';
import { LiveSky, aimSun, RATE } from '../chaotic_era/live.js';
import { newState } from '../chaotic_era/timeline.js';
import { SUN_SCALE, TRAIL, PLANET_COLOR, surfaceGain } from '../chaotic_era/space_data.js';
import {
  makeSunGPU as makeSun, makePlanetGPU as makePlanet,
  makeLabelGPU as makeLabel, makeTrailGPU as makeTrail, makeTrailSourceGPU as makeTrailSource, createSpaceStageGPU as createSpaceStage,
} from '../chaotic_era/space_gpu.js';
import { createGroundWorldGPU as createGroundWorld, loadGroundMetaGPU as loadGroundMeta } from '../chaotic_era/ground_gpu.js';
import {
  CANONICAL_REF, DEFAULT_OBSERVER, PRESETS, buildPreset, parseSimInput, makeObserver, decodeConfigHash, serializeConfig,
} from './presets.js';
import { Telemetry, ERA_META, sunFlux, groundEra, groundTempC, collisionStatus, IMPRECISE_STATUS } from './telemetry.js';
import { createSimulatorUI } from './dashboard.js';

const GROUND_DIR = 'scenes/chaotic_era/';
const SAMPLE = 20;
const MAX_STEPS = 5000;
const N = Math.ceil(TRAIL / (SAMPLE * STEP)) + 2;
const toView = (a, i, out) => out.set(a[i], a[i + 2], -a[i + 1]);

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say, backendInfo, gpuSync }) {
  document.body.classList.add('simulator');
  say('初始化三體模擬器…');

  const stage = createSpaceStage({ renderer, canvas, W, H, fps: 30 });
  const trail = makeTrailSource(N, SAMPLE * STEP), { ring: samples } = trail;
  const suns = [0, 1, 2].map(() => makeSun([1, 1, 1], R_SUN * SUN_SCALE));
  const planet = makePlanet([0, 1, 2]);
  const bodies = [...suns, planet];
  const trails = bodies.map((_, i) => makeTrail(trail, i, i < 3 ? [1, 1, 1] : PLANET_COLOR, stage.uPixel));
  const ring = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([...Array(129)].map((_, i) => new THREE.Vector3(Math.cos(i * Math.PI / 64), Math.sin(i * Math.PI / 64), 0))),
    new THREE.LineBasicNodeMaterial({ color: 0x5a7a90, transparent: true, opacity: 0.35, depthWrite: false, fog: false }),
  );
  const group = new THREE.Group();
  group.add(...bodies, ...trails, ring);
  const labels = NAMES.map((n, i) => makeLabel(n, i < 3 ? '#f3ece0' : '#a5f5dc', 14, i < 3 ? [1, 1] : [-1, -1]));
  const center = new THREE.Vector3();

  // 核心推演狀態
  const telemetry = new Telemetry();
  const groundState = newState();
  const speedSel = document.querySelector('#speed');
  // 地表 CSM 陰影按需更新快取（僅互動模式逐燈設 autoUpdate，不配置暫存物件、不動全域 shadowMap）
  const shadowCamWorld = new THREE.Matrix4();
  const shadowCamProj = new THREE.Matrix4();
  const shadowLightDir = new THREE.Vector3();
  const matSame = (a, b) => {
    const ae = a.elements, be = b.elements;
    for (let i = 0; i < 16; i++) if (Math.abs(ae[i] - be[i]) > 1e-10) return false;
    return true;
  };
  let shadowInited = false;
  let shadowLit = false;
  let shadowSunPrev = -1;
  let shadowFrame = NaN;

  let curCfg = null;
  let sim = null;
  let posed = null;      // 畫面上天體的狀態：通常就是 sim；數值發散後改為最新的取樣
  let sampledAt = 0;     // 最新取樣是在第幾步（sim.steps）寫進環的
  let stars = null;
  let live = null;
  let ref = null;
  let acc = 0;
  let clock = 0;
  let running = true;
  let broken = false;
  let count = 1;
  let view = 'space';
  let stale = true;
  let ground = null;
  let groundPromise = null;
  let spawned = false;
  let shellApi = null;
  let ui = null;

  // broken：推演不能再繼續。原因是太陽相撞、點質量模式數值失效（兩者有各自的說明），或出現非有限值（數值發散）
  const halted = () => (sim.collision ? { eraKind: 'collision', eraLabel: collisionStatus(sim.collision) }
    : broken && sim.imprecise() ? { eraKind: 'imprecise', eraLabel: IMPRECISE_STATUS } : null);
  const refreshDash = () => ui.updateDashboard(telemetry.summary(), running, broken, halted()?.eraLabel, sim.crashed >= 0 ? telemetry.latest.eraLabel : '');

  function showTrails() {
    trail.uOldest.value = samples.oldest;
    trail.uT0.value = (sampledAt / (SAMPLE * sim.sub) - N + 1) * SAMPLE * STEP;   // 不能由 sim.steps 推算：停在取樣步時，那一步沒有寫進環
    trail.uT.value = sim.t;
    const drawCount = Math.max(count - 1, 0) * 6;
    trails.forEach((m) => {
      m.visible = drawCount > 0;
      m.geometry.setDrawRange((N - count) * 6, drawCount);
    });
  }

  function pose() {
    const { x } = posed;
    bodies.forEach((b, i) => toView(x, i * 3, b.position));
    toView(posed.centerOfMass(), 0, center);
    ring.position.copy(center);
    ring.quaternion.copy(stage.camera.quaternion);
    ring.visible = sim.p.contain;
    ring.scale.setScalar(sim.p.containR);
    const u = planet.userData.u;
    const flux = sunFlux(posed, stars);
    suns.forEach((s, i) => {
      s.userData.time.value = sim.t * 6;
      u.uDir.value[i].copy(s.position).sub(planet.position).normalize();
      u.uLit.value[i].set(...s.userData.rgb).multiplyScalar(1.6 * Math.pow(Math.min(flux[i], 30), 0.6));
    });
    planet.visible = sim.crashed < 0;
  }

  // 地表場景中隨組態改變的部分：太陽顏色、星空的觀測者
  function dressGround(g) {
    g.setSunColors(stars.color);
    g.setSpin(ref.observer);
  }

  function applyConfig({ init, params: p, observer = DEFAULT_OBSERVER, preset = null }, { autoRun = true } = {}) {
    curCfg = {
      init: {
        mass: [...init.mass],
        temp: [...init.temp],
        pos: init.pos.map((r) => [...r]),
        vel: init.vel.map((r) => [...r]),
      },
      params: { ...p },
      observer: { ...DEFAULT_OBSERVER, ...observer },
      preset,
    };
    sim = posed = new NBody(curCfg.init, curCfg.params);
    sampledAt = 0;
    acc = 0; clock = 0; broken = false; running = autoRun;
    stars = {
      gain: curCfg.init.mass.map((m, i) => luminosity(m, curCfg.init.temp[i]) * CANONICAL_REF.fluxUnit),
      radius: curCfg.init.mass.map(sunRadius),
      color: curCfg.init.temp.map(blackbody),
    };
    ref = { ...CANONICAL_REF, observer: makeObserver(curCfg.observer) };
    live = new LiveSky(ref);
    live.reset(stars, sim.x, sim.v, 0);
    stale = true;
    if (ground) dressGround(ground);

    suns.forEach((s, i) => {
      const rgb = s.userData.rgb = stars.color[i];
      s.userData.color.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
      s.userData.setScale(stars.radius[i] / R_SUN);
      s.userData.gain.value = surfaceGain(curCfg.init.temp[i]);
      trails[i].material.uniforms.uColor.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
    });

    telemetry.reset(live.full[0] + live.full[1] + live.full[2]);   // 起始溫度不計日食
    telemetry.step({ sim, stars, h: 0 });
    pose();
    samples.reset(sim.x);
    count = 1;
    showTrails();
    ui?.populate(curCfg);
  }

  // 數值發散：目前的位置不能畫，天體停在最新的取樣，也就是軌跡的前端。sim 本身不動，停止原因與時間仍由它判斷
  function poseLastSample() {
    const o = samples.offset(N - 1), d = samples.data;
    posed = Object.assign(Object.create(sim), { x: Float64Array.from([0, 4, 8, 12].flatMap((i) => [d[o + i], -d[o + i + 2], d[o + i + 1]])) });
    pose();
  }

  function runSteps(turn, span = Infinity) {
    let sampled = false;
    let budget = span < Infinity ? Infinity : MAX_STEPS;
    acc += Math.min(turn, 1e9);
    const h = SAMPLE * STEP;
    for (let n = Math.round(span / STEP); !broken && acc > 0 && n > 0 && budget >= sim.sub; n--, budget -= sim.sub) {
      for (let k = 0; k < sim.sub; k++) sim.step();
      if (!sim.x.every(Number.isFinite)) { broken = true; running = false; poseLastSample(); break; }   // 同一幀先前的取樣已寫進環，仍要經過下面的 showTrails
      if (sim.collision || sim.imprecise()) {   // 太陽相撞停在接觸的瞬間；數值失效停在第一個不可信的步。與數值發散一樣不能繼續
        broken = true; running = false;
        telemetry.step({ sim, stars, h: 0 });
        pose();
        break;
      }
      acc -= sim.crashed < 0 ? live.step(sim.x, sim.v, sim.t, STEP) : ref.observer.omega * STEP;
      if (sim.steps % (SAMPLE * sim.sub)) continue;
      samples.push(sim.x);
      sampledAt = sim.steps;
      count = Math.min(count + 1, N);
      sampled = true;
      telemetry.step({ sim, stars, h });
    }
    acc = Math.min(acc, 0);
    if (sampled) showTrails();
    trail.uT.value = sim.t;
  }

  function stepFrame(dt) {
    if (running && !broken) {
      const sp = +(speedSel?.value || 1);
      const wall = Math.min(dt, 0.1) * sp;
      clock += wall;
      runSteps(wall * RATE);
    }
    if (!broken) pose();
  }

  // 影響軌道的數值，用來比對組態是否與預設相同（匯入的組態可以沿用預設名稱而改了初值）
  const orbitKey = ({ init, params: q }) => { const { m, p, u, c, collide } = serializeConfig({ init, params: q }); return JSON.stringify([m, p, u, c, collide]); };

  // 鏡頭要放進畫面的軌跡範圍（相對質心的顯示座標）：畫面上的尾跡，加上接下來會經過的地方。
  // 週期解用圖鑑既有的整個週期；其他組態由目前狀態往前試推一小段（約 25 ms，只在換軌道與重設視角時）
  const SCOUT_SPAN = 6, SCOUT_SAMPLE = 50, SCOUT_WORK = 150000;   // 模擬單位、取樣間隔（步）、積分次數上限（一般為 6 萬，極小質量或近距離交會時多很多；不用時間當上限，結果才可重現）
  function extent() {
    const suns = [], planetPath = [];
    const add = (x) => {
      if (!x.every(Number.isFinite)) return;
      const c = [0, 1, 2].map((k) => (sim.m[0] * x[k] + sim.m[1] * x[3 + k] + sim.m[2] * x[6 + k]) / sim.M);
      for (let i = 0; i < x.length; i += 3) (i < 9 ? suns : planetPath).push(x[i] - c[0], x[i + 2] - c[2], c[1] - x[i + 1]);
    };
    add(sim.x.slice(0, 9));
    for (let k = N - count; k < N; k++) {
      const o = samples.offset(k), d = samples.data;
      add([0, 4, 8].flatMap((i) => [d[o + i], -d[o + i + 2], d[o + i + 1]]));
    }
    const entry = PRESETS.find((p) => p.id === curCfg.preset), orbit = entry?.periodic && orbitKey(entry.make()) === orbitKey(curCfg) ? entry.periodic : null;
    const path = orbit && sim.t < orbit.T * (orbit.holds ?? 40) ? ui.orbitPath(orbit.id) : null;
    if (path) {
      for (let i = 0; i < path.length; i += 2) suns.push(path[i], 0, -path[i + 1]);
    } else if (!broken) {
      const row = (a) => [0, 3, 6, 9].map((i) => [...a.slice(i, i + 3)]);
      const scout = new NBody({ mass: curCfg.init.mass, pos: row(sim.x), vel: row(sim.v) }, curCfg.params);
      Object.assign(scout, { crashed: sim.crashed, E0: sim.E0, scale: sim.scale, dissipated: sim.dissipated });   // 接續目前的推演：墜毀的行星不復活，數值失效的判定相同
      let work = 0;
      scout.advance = (dt) => { work++; NBody.prototype.advance.call(scout, dt); };
      while (scout.t < SCOUT_SPAN && !scout.collision && work < SCOUT_WORK) {
        for (let k = 0; k < SCOUT_SAMPLE && !scout.imprecise(); k++) for (let j = 0; j < scout.sub; j++) scout.step();
        if (scout.imprecise() || !scout.x.every(Number.isFinite)) break;   // 失效後的位置不可信，推演也會停在這裡
        add(scout.crashed < 0 ? scout.x : scout.x.slice(0, 9));
      }
    }
    return { suns, planet: planetPath, radius: Math.max(...stars.radius) * SUN_SCALE };
  }

  const spaceSource = { group, bodies, labels, center, update: stepFrame, extent, clearRect: RECORD ? null : (ax, ay) => ui.clearRect(ax, ay) };
  stage.setSource(spaceSource);

  // 按需載入三體星寫實地表場景（僅在首次切到地表時觸發）
  async function ensureGround() {
    if (ground) return ground;
    if (!groundPromise) {
      const had = new Set(scene.children);
      let failed = false;   // 失敗後其他檔案仍在下載，它們的進度不可再把載入畫面叫出來
      dropFailedTextures();
      groundPromise = (async () => {
        ui?.setNotice('load', '');
        ui?.setLoading(true, 0.02, '讀取地表設定…');
        const meta = await loadGroundMeta(GROUND_DIR);
        const g = await createGroundWorld({
          dir: GROUND_DIR,
          meta,
          record: RECORD,
          params,
          W: innerWidth,
          H: innerHeight,
          canvas,
          renderer,
          scene,
          camera,
          onProgress: (ratio, label) => { if (!failed) ui?.setLoading(true, ratio, label); },
        });
        dressGround(g);
        ui?.setLoading(true, 0.94, '預先編譯著色器…');
        live.fill(groundState);
        await g.warmup(groundState, clock * 30);
        dressGround(g);   // 暖機期間可能換了預設
        ground = g;
        g.player.enableTouch();
        ui.setPlayer(g.player);
        shellApi?.setPlayer(g.player);
        ui?.setLoading(false);
        return g;
      })().catch((e) => {
        failed = true;
        groundPromise = null;
        scene.remove(...scene.children.filter((o) => !had.has(o)));   // 載到一半的燈光等物件：留著的話重試後會有兩份
        ui?.setLoading(false);
        ui?.setNotice('load', e.message);
        throw e;
      });
    }
    return groundPromise;
  }

  // 第一次進地表的出生點：原點（近景淨空），面向當下最亮的太陽，沒有太陽時朝東等日出。之後位置與朝向由玩家決定，來回太空不重設
  function spawn() {
    const aim = aimSun(live);
    camera.position.set(0, 1.6, 0);
    camera.quaternion.setFromEuler(new THREE.Euler(aim.pitch, -aim.yaw, 0, 'YXZ'));
    ground.player.enable(camera);
    spawned = true;
  }

  let unframed = 0;   // 進入太空視角後第幾幀重新取景：第一幀畫完，介面的文字與按鈕才換成太空的，才知道哪裡沒被遮住
  const setView = (v) => {
    view = v;
    if (v === 'ground' && !spawned) spawn();
    stage.setActive(v === 'space');
    stale = v === 'ground';
    if (v === 'space') unframed = 2;
  };

  // 建立介面並載入初始組態（支援 #cfg=... 分享連結或 ?preset=...）
  ui = createSimulatorUI({
    onSelectPreset: (id) => {
      const p = buildPreset(id);
      applyConfig({ ...p, preset: id }, { autoRun: true });
      stage.resetView();
    },
    onPreviewEdit: (raw) => {
      const r = parseSimInput(raw);
      ui.showErrors(r.errors);
    },
    onApply: (raw) => {
      const r = parseSimInput(raw);
      ui.showErrors(r.errors);
      if (r.errors.length) return;
      applyConfig({ init: r.init, params: r.params, observer: r.observer, preset: null }, { autoRun: true });
      ui.showToast('已套用新初值');
    },
    onToggleRun: () => { if (!broken) running = !running; },
    onReset: () => applyConfig(curCfg, { autoRun: true }),
    onResetView: () => stage.resetView(),
    onImportConfig: (res) => {
      applyConfig({ init: res.init, params: res.params, observer: res.observer, preset: res.preset }, { autoRun: true });
      stage.resetView();
    },
    onRetryGround: () => shellApi?.toggleView(),
    onLayout: () => stage.refit(),
    getConfig: () => curCfg,
  });

  // 解析 URL 分享組態或預設
  let loadedFromHash = false;
  const hashMatch = location.hash.match(/cfg=([A-Za-z0-9_-]+)/);
  if (hashMatch) {
    const res = decodeConfigHash(hashMatch[1]);
    if (!res.errors.length) {
      applyConfig({ init: res.init, params: res.params, observer: res.observer, preset: res.preset }, { autoRun: true });
      loadedFromHash = true;
    } else {
      ui.showToast(res.errors[0].msg);
    }
  }
  if (!loadedFromHash) {
    const presetId = params.get('preset') || 'chaotic_era';
    const p = buildPreset(presetId);
    applyConfig({ ...p, preset: p.id }, { autoRun: true });
  }

  if (PRESETS.find((p) => p.id === curCfg.preset)?.periodic) await ui.loadOrbits().catch(() => {});   // 載入失敗時改用試推
  stage.resetView();

  // 若網址指定 ?view=ground，啟動前直接載入地表。失敗時從太空開始，原因與重試顯示在畫面上；錄影時照舊中止，以免錄成別的畫面
  let first = 'space';
  if (params.get('view') === 'ground') {
    try {
      await ensureGround();
      first = 'ground';
    } catch (e) {
      if (RECORD) throw e;
      console.error(e);
    }
  }
  setView(first);

  let dashAcc = 0;
  function update(frame, _cinematic, dt = 0) {
    if (view === 'space' && unframed && shellApi && --unframed === 0) stage.refit(true);
    if (view === 'space') {
      stage.update(frame, dt);
    } else if (ground) {
      stepFrame(dt);
      if (sim.crashed < 0 && !broken) live.settle(sim.x, sim.v, sim.t, acc);
      live.fill(groundState);
      ground.setFreeLens();
      const groundFrame = clock * 30;
      ground.applyState(groundState, groundFrame, ground.shouldEnv(stale));
      if (!RECORD) {
        const lights = ground.csm.lights;
        const sun = ground.getShadowSun();
        const lit = groundState.energy[sun] > 0;
        let needInit = !shadowInited;
        if (!needInit) for (let i = 0; i < lights.length; i++) if (!lights[i].shadow.map) { needInit = true; break; }
        const updateShadow = needInit || (lit && (
          stale || !shadowLit || (running && !broken)
          || sun !== shadowSunPrev
          || groundFrame !== shadowFrame
          || shadowLightDir.distanceToSquared(ground.csm.lightDirection) > 1e-20
          || !matSame(shadowCamWorld, camera.matrixWorld)
          || !matSame(shadowCamProj, camera.projectionMatrix)
        ));
        for (let i = 0; i < lights.length; i++) lights[i].shadow.autoUpdate = updateShadow;
        if (updateShadow) {
          shadowInited = true;
          shadowLit = lit;
          if (lit) {
            shadowSunPrev = sun;
            shadowFrame = groundFrame;
            shadowLightDir.copy(ground.csm.lightDirection);
            shadowCamWorld.copy(camera.matrixWorld);
            shadowCamProj.copy(camera.projectionMatrix);
          }
        } else if (!lit) {
          shadowLit = false;
        }
      }
      stale = false;
      ground.composer.render();
    }
    dashAcc += dt;
    if (dashAcc >= 0.08 || dt === 0) {
      dashAcc = 0;
      refreshDash();
    }
  }

  function hud() {
    const s = telemetry.latest;
    const eraEl = document.querySelector('#era');
    const onGround = view === 'ground';
    const stop = halted(), { eraKind, eraLabel } = stop ?? (onGround ? groundEra(s, live) : s);
    if (eraEl) eraEl.style.setProperty('--era-color', ERA_META[eraKind]?.color ?? '#e9a45a');
    if (broken && !stop) return { era: '數值發散，請重跑或調整初值', clock: `t = ${sim.t.toFixed(2)}` };
    const status = stop || running ? '' : '・已暫停';
    // 地面：站在這裡的溫度（含日夜與緯度）與地平面實際受照（夜裡為 0）；太空：全球平均與行星軌道處的照度。兩種照度單位相同（恆紀元軌道處 = 1）
    const env = sim.crashed >= 0 ? ''
      : onGround ? `當地 ${Math.round(groundTempC(live))} °C　地面受照 ${live.ground.toFixed(2)}×`
        : `全球平均 ${Math.round(s.tempC)} °C　照度 ${s.flux.toFixed(2)}×`;
    return {
      era: eraLabel,
      clock: `模擬時間 t = ${sim.t.toFixed(2)}${status}`,
      readout: onGround ? env : `${env}${env && '\n'}太陽與行星為放大顯示`,
    };
  }

  return {
    title: '三體模擬器',
    frames: 1000,
    fps: 30,
    update,
    get player() { return ground?.player ?? null; },
    get composer() { return view === 'ground' && ground ? ground.composer : stage.composer; },
    onResize: () => {
      stage.resize(innerWidth, innerHeight);
      ground?.onResize(innerWidth, innerHeight);
    },
    hud,
    view: {
      get: () => view,
      set: setView,
      prepare: async (next) => { if (next === 'ground') await ensureGround(); },
    },
    hold: () => true,
    freeOnly: true,
    onShell: (api) => {
      shellApi = api;
      stage.bindUI();
      if (ground) api.setPlayer(ground.player);
      addEventListener('keydown', (e) => {
        if (e.repeat || e.target.matches?.('input:not([type=range]), textarea, select')) return;
        if (e.code === 'KeyP') { if (!broken) running = !running; }
        else if (e.code === 'KeyR' && view === 'space') stage.resetView();
      });
    },
    debug: {
      THREE,
      renderer,
      scene,
      camera,
      backend: backendInfo,
      gpuSync,
      get sim() { return sim; },
      get config() { return curCfg; },
      get ground() { return ground; },
      groundState,
      get view() { return view; },
      setView,   // 不經淡出立即切換（地表須已載入），供測試
      get running() { return running; },
      stage,
      trail,
      telemetry,
      advance: (span) => { runSteps(Infinity, span); pose(); refreshDash(); },
      selectPreset: (id) => { const p = buildPreset(id); applyConfig({ ...p, preset: p.id }, { autoRun: true }); },
      ensureGround,
    },
  };
}
