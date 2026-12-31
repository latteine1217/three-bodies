// 獨立三體模擬器場景（原生 WebGPU）：啟動即進即時推演（零 84 MB 預載），太空與三體星寫實地表無縫切換，搭配經典預設庫與紀元儀表板。
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { NBody, STEP, R_SUN, NAMES, sunRadius, luminosity, blackbody } from '../chaotic_era/nbody.js';
import { LiveSky, AutoAim, RATE } from '../chaotic_era/live.js';
import { newState } from '../chaotic_era/timeline.js';
import {
  SUN_SCALE, TRAIL, PLANET_COLOR, makeSunGPU as makeSun, makePlanetGPU as makePlanet,
  makeLabelGPU as makeLabel, makeTrailGPU as makeTrail, fillTrail, createSpaceStageGPU as createSpaceStage, surfaceGain,
} from '../chaotic_era/space_gpu.js';
import { createGroundWorldGPU as createGroundWorld, loadGroundMetaGPU as loadGroundMeta } from '../chaotic_era/ground_gpu.js';
import {
  CANONICAL_REF, DEFAULT_OBSERVER, buildPreset, parseSimInput, makeObserver, decodeConfigHash,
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

  const stage = createSpaceStage({ renderer, canvas, W, H, rSun: R_SUN, fps: 30 });
  const track = { meta: { samples: N, t0: 0, dt: SAMPLE * STEP }, data: new Float32Array(N * 12) };
  const uniforms = { uT: uniform(0), uFull: uniform(0), uStart: uniform(0), uPixel: stage.trail.uPixel };
  const suns = [0, 1, 2].map(() => makeSun([1, 1, 1], R_SUN * SUN_SCALE));
  const planet = makePlanet([0, 1, 2]);
  planet.userData.obs.visible = false;
  const bodies = [...suns, planet];
  const trails = bodies.map((_, i) => makeTrail(track, i, i < 3 ? [1, 1, 1] : PLANET_COLOR, uniforms));
  const ring = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([...Array(129)].map((_, i) => new THREE.Vector3(Math.cos(i * Math.PI / 64), Math.sin(i * Math.PI / 64), 0))),
    new THREE.LineBasicNodeMaterial({ color: 0x5a7a90, transparent: true, opacity: 0.35, depthWrite: false, fog: false }),
  );
  const group = new THREE.Group();
  group.add(...bodies, ...trails, ring);
  const labels = NAMES.map((n, i) => makeLabel(n, i < 3 ? '#f3ece0' : '#a5f5dc', 14, i < 3 ? [-0.25, -0.35] : [1.35, 1.1]));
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
  const refreshDash = () => ui.updateDashboard(telemetry.summary(), running, broken, halted()?.eraLabel);

  const recordAt = (k) => {
    for (let i = 0; i < 4; i++) {
      track.data.set([sim.x[i * 3], sim.x[i * 3 + 2], -sim.x[i * 3 + 1]], (k * 4 + i) * 3);
    }
  };
  function showTrails() {
    track.meta.t0 = (Math.floor(sim.steps / (SAMPLE * sim.sub)) - N + 1) * SAMPLE * STEP;
    uniforms.uT.value = sim.t;
    const drawCount = Math.max(count - 1, 0) * 6;
    trails.forEach((m, i) => {
      m.visible = drawCount > 0;
      fillTrail(m.geometry, track, i);
      m.geometry.setDrawRange((N - count) * 6, drawCount);
    });
  }

  function pose() {
    const { x } = sim;
    bodies.forEach((b, i) => toView(x, i * 3, b.position));
    toView(sim.centerOfMass(), 0, center);
    ring.position.copy(center);
    ring.quaternion.copy(stage.camera.quaternion);
    ring.visible = sim.p.contain;
    ring.scale.setScalar(sim.p.containR);
    const u = planet.userData.u;
    const flux = sunFlux(sim, stars);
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
    sim = new NBody(curCfg.init, curCfg.params);
    acc = 0; clock = 0; broken = false; running = autoRun;
    stars = {
      gain: curCfg.init.mass.map((m, i) => luminosity(m, curCfg.init.temp[i]) * CANONICAL_REF.fluxUnit),
      radius: curCfg.init.mass.map(sunRadius),
      color: curCfg.init.temp.map(blackbody),
    };
    ref = { ...CANONICAL_REF, observer: makeObserver(curCfg.observer) };
    live = new LiveSky(ref, { eclipse: true, trueDist: true });
    live.reset(stars, sim.x, sim.v, 0, null);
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
    for (let k = 0; k < N; k++) recordAt(k);
    count = 1;
    showTrails();
    ui?.populate(curCfg);
  }

  function runSteps(turn, span = Infinity) {
    let sampled = false;
    let budget = span < Infinity ? Infinity : MAX_STEPS;
    acc += Math.min(turn, 1e9);
    const h = SAMPLE * STEP;
    for (let n = Math.round(span / STEP); !broken && acc > 0 && n > 0 && budget >= sim.sub; n--, budget -= sim.sub) {
      for (let k = 0; k < sim.sub; k++) sim.step();
      if (!sim.x.every(Number.isFinite)) { broken = true; running = false; return; }
      if (sim.collision || sim.imprecise()) {   // 太陽相撞停在接觸的瞬間；數值失效停在第一個不可信的步。與數值發散一樣不能繼續
        broken = true; running = false;
        telemetry.step({ sim, stars, h: 0 });
        pose();
        break;
      }
      acc -= sim.crashed < 0 ? live.step(sim.x, sim.v, sim.t, STEP) : ref.observer.omega * STEP;
      if (sim.steps % (SAMPLE * sim.sub)) continue;
      track.data.copyWithin(0, 12);
      recordAt(N - 1);
      count = Math.min(count + 1, N);
      sampled = true;
      telemetry.step({ sim, stars, h });
    }
    acc = Math.min(acc, 0);
    if (sampled) showTrails();
    uniforms.uT.value = sim.t;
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

  const spaceSource = { group, bodies, labels, center, update: stepFrame };
  stage.setSource(spaceSource);

  // 按需載入三體星寫實地表場景（僅在首次切到地表時觸發）
  async function ensureGround() {
    if (ground) return ground;
    if (!groundPromise) {
      groundPromise = (async () => {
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
          onProgress: (ratio, label) => ui?.setLoading(true, ratio, label),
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
        groundPromise = null;
        ui?.setLoading(false);
        ui?.showToast(`地表載入失敗：${e.message}`);
        throw e;
      });
    }
    return groundPromise;
  }

  // 第一次進地表的出生點：原點（近景淨空），面向當下最亮的太陽，沒有太陽時朝東等日出。之後位置與朝向由玩家決定，來回太空不重設
  function spawn() {
    const aim = new AutoAim();
    aim.update(live, 0, true);
    camera.position.set(0, 1.6, 0);
    camera.quaternion.setFromEuler(new THREE.Euler(aim.pitch, -aim.yaw, 0, 'YXZ'));
    ground.player.enable(camera);
    spawned = true;
  }

  const setView = (v) => {
    view = v;
    if (v === 'ground' && !spawned) spawn();
    stage.setActive(v === 'space');
    stale = v === 'ground';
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

  // 若網址指定 ?view=ground，啟動前直接載入地表
  if (params.get('view') === 'ground') {
    await ensureGround();
    setView('ground');
  } else {
    setView('space');
  }

  let dashAcc = 0;
  function update(frame, _cinematic, dt = 0) {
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
      get running() { return running; },
      stage,
      telemetry,
      advance: (span) => { runSteps(Infinity, span); pose(); refreshDash(); },
      selectPreset: (id) => { const p = buildPreset(id); applyConfig({ ...p, preset: p.id }, { autoRun: true }); },
      ensureGround,
    },
  };
}
