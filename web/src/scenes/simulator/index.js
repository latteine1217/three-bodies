// 獨立三體模擬器場景：啟動即進即時推演（零 84 MB 預載），太空與三體星寫實地表無縫切換，搭配經典預設庫與紀元儀表板。
import * as THREE from 'three';
import { NBody, STEP, R_SUN, NAMES, sunRadius, luminosity, blackbody } from '../chaotic_era/nbody.js';
import { LiveSky, AutoAim, RATE } from '../chaotic_era/live.js';
import { newState, era as eraGround } from '../chaotic_era/timeline.js';
import {
  SUN_SCALE, TRAIL, PLANET_COLOR, makeSun, makePlanet, makeLabel, makeTrail, fillTrail, createSpaceStage,
} from '../chaotic_era/space.js';
import { createGroundWorld, loadGroundMeta } from '../chaotic_era/ground.js';
import {
  CANONICAL_REF, DEFAULT_OBSERVER, buildPreset, parseSimInput, makeObserver, decodeConfigHash,
} from './presets.js';
import { Telemetry, ERA_META } from './telemetry.js';
import { createSimulatorUI } from './dashboard.js';

const GROUND_DIR = 'scenes/chaotic_era/';
const SAMPLE = 20;
const MAX_STEPS = 5000;
const N = Math.ceil(TRAIL / (SAMPLE * STEP)) + 2;
const toView = (a, i, out) => out.set(a[i], a[i + 2], -a[i + 1]);

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say }) {
  document.body.classList.add('simulator');
  say('初始化三體模擬器…');

  const stage = createSpaceStage({ renderer, canvas, W, H, rSun: R_SUN, fps: 30 });
  const track = { meta: { samples: N, t0: 0, dt: SAMPLE * STEP }, data: new Float32Array(N * 12) };
  const uniforms = { uT: { value: 0 }, uFull: { value: 0 }, uStart: { value: 0 }, uPixel: stage.trail.uPixel };
  const suns = [0, 1, 2].map(() => makeSun([1, 1, 1], R_SUN * SUN_SCALE));
  const planet = makePlanet([0, 1, 2]);
  planet.userData.obs.visible = false;
  const bodies = [...suns, planet];
  const trails = bodies.map((_, i) => makeTrail(track, i, i < 3 ? [1, 1, 1] : PLANET_COLOR, uniforms));
  const ring = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([...Array(128)].map((_, i) => new THREE.Vector3(Math.cos(i * Math.PI / 64), Math.sin(i * Math.PI / 64), 0))),
    new THREE.LineBasicMaterial({ color: 0x5a7a90, transparent: true, opacity: 0.35, depthWrite: false }),
  );
  const group = new THREE.Group();
  group.add(...bodies, ...trails, ring);
  const labels = NAMES.map((n, i) => makeLabel(n, i < 3 ? '#f3ece0' : '#a5f5dc', 14, i < 3 ? [-0.25, -0.35] : [1.35, 1.1]));
  const center = new THREE.Vector3();

  // 核心推演狀態
  const telemetry = new Telemetry();
  const groundState = newState();
  const speedSel = document.querySelector('#speed');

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

  const recordAt = (k) => {
    for (let i = 0; i < 4; i++) {
      track.data.set([sim.x[i * 3], sim.x[i * 3 + 2], -sim.x[i * 3 + 1]], (k * 4 + i) * 3);
    }
  };
  function showTrails() {
    track.meta.t0 = (Math.floor(sim.steps / (SAMPLE * sim.sub)) - N + 1) * SAMPLE * STEP;
    uniforms.uT.value = sim.t;
    trails.forEach((m, i) => {
      fillTrail(m.geometry, track, i);
      m.geometry.setDrawRange((N - count) * 6, Math.max(count - 1, 0) * 6);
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
    suns.forEach((s, i) => {
      const f = stars.gain[i] / (sim.sunDistance(i) ** 2);
      s.userData.gain.value = THREE.MathUtils.clamp(1.25 * Math.pow(f, 0.2), 0.7, 2.2);
      s.userData.time.value = sim.t * 6;
      u.uDir.value[i].copy(s.position).sub(planet.position).normalize();
      u.uLit.value[i].set(...s.userData.rgb).multiplyScalar(1.6 * Math.pow(Math.min(f, 30), 0.6));
    });
    planet.visible = sim.crashed < 0;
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
    live = new LiveSky(ref);
    live.reset(stars, sim.x, sim.v, 0, null);
    stale = true;
    if (ground) ground.setSunColors(stars.color);

    suns.forEach((s, i) => {
      const rgb = s.userData.rgb = stars.color[i];
      s.userData.color.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
      s.userData.setScale(stars.radius[i] / R_SUN);
      trails[i].material.uniforms.uColor.value.setRGB(...rgb, THREE.LinearSRGBColorSpace);
    });

    const f0 = [0, 1, 2].reduce((sum, i) => sum + stars.gain[i] / (sim.sunDistance(i) ** 2), 0);
    telemetry.reset(f0);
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
    for (let n = Math.round(span / STEP); acc > 0 && n > 0 && budget >= sim.sub; n--, budget -= sim.sub) {
      for (let k = 0; k < sim.sub; k++) sim.step();
      if (!sim.x.every(Number.isFinite)) { broken = true; running = false; return; }
      if (sim.collision) {   // 太陽相撞：停在接觸的瞬間，與數值發散一樣不能繼續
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

  function stepFrame(dt, sp = +(speedSel?.value || 1)) {
    if (running && !broken) {
      const wall = Math.min(dt, 0.1) * sp;
      clock += wall;
      runSteps(wall * RATE);
    }
    if (!broken) pose();
  }

  const spaceSource = { group, bodies, labels, center, update: stepFrame };
  if (document.body.classList.contains('wallpaper')) {   // 由 index.html（?wallpaper）或 scripts/build_wallpaper.mjs 加上
    group.remove(ring);
    const { createWallpaper } = await import('./wallpaper.js');
    return createWallpaper({ params, canvas, renderer, stage, source: spaceSource, applyConfig, step: stepFrame, status: () => ({ sim, broken }) });
  }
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
        g.setSunColors(stars.color);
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
      ground.applyState(groundState, clock * 30, ground.shouldEnv(stale));
      stale = false;
      ground.composer.render();
    }
    dashAcc += dt;
    if (dashAcc >= 0.08 || dt === 0) {
      dashAcc = 0;
      ui.updateDashboard(telemetry.summary(), running, broken);
    }
  }

  function hud() {
    const s = telemetry.latest;
    const eraEl = document.querySelector('#era');
    if (eraEl) eraEl.style.setProperty('--era-color', ERA_META[s.eraKind]?.color ?? '#e9a45a');
    if (broken) return { era: '數值發散，請重跑或調整初值', clock: `t = ${sim.t.toFixed(2)}` };
    const eraText = view === 'ground' && sim.crashed < 0 && !sim.ejected() && s.eraKind !== 'triple'
      ? eraGround({ t: s.stable ? -1 : 1, ang: live.ang, temp: live.temp, sunDir: live.sun.map(([, y]) => ({ y })) }, 0)
      : s.eraLabel;
    const status = running ? '' : '・已暫停';
    const env = sim.crashed >= 0 ? '' : `地表 ${Math.round(s.tempC)} °C　照度 ${s.flux.toFixed(2)}×`;
    return {
      era: eraText,
      clock: `模擬時間 t = ${sim.t.toFixed(2)}${status}`,
      readout: env,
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
      get sim() { return sim; },
      get config() { return curCfg; },
      get ground() { return ground; },
      get view() { return view; },
      get running() { return running; },
      stage,
      telemetry,
      advance: (span) => { runSteps(Infinity, span); pose(); ui.updateDashboard(telemetry.summary(), running, broken); },
      selectPreset: (id) => { const p = buildPreset(id); applyConfig({ ...p, preset: p.id }, { autoRun: true }); },
      ensureGround,
    },
  };
}
