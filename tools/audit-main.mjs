// main の洗い出し: 敵を無効化した状態で、ダウン／死亡／起き上がり／歩きを数値と画で取る。
import fs from 'node:fs';
import { chromium } from 'playwright';

const URL = 'http://127.0.0.1:5174/?game';
const OUT = 'Verify/audit-main';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true });

const INSTRUMENT = () => {
  window.__audit = { prev: new Map() };
  window.__auditTick = () => {
    const g = window.__game;
    const s = g.session;
    g.step(1 / 60);
    const bones = [];
    g.scene.traverse(o => { if (o.isBone) bones.push(o); });
    const biped = [];
    let minY = 1e9, minName = '';
    let maxStep = 0, maxStepName = '';
    const prev = window.__audit.prev;
    for (const o of bones) {
      const m = o.matrixWorld.elements;
      const isBiped = /^J_(Bip|Adj)_/.test(o.name);
      const rec = { x: m[12], y: m[13], z: m[14] };
      if (isBiped) {
        biped.push({ name: o.name, ...rec });
        if (rec.y < minY) { minY = rec.y; minName = o.name; }
      }
      const p = prev.get(o.name);
      if (p) {
        const d = Math.hypot(rec.x - p.x, rec.y - p.y, rec.z - p.z);
        if (d > maxStep) { maxStep = d; maxStepName = o.name; }
      }
      prev.set(o.name, rec);
    }
    const byName = new Map(biped.map(b => [b.name, b]));
    const hips = byName.get('J_Bip_C_Hips');
    const head = byName.get('J_Bip_C_Head');
    const lh = byName.get('J_Bip_L_Hand');
    const rh = byName.get('J_Bip_R_Hand');
    const lf = byName.get('J_Bip_L_Foot');
    const rf = byName.get('J_Bip_R_Foot');
    const lt = byName.get('J_Bip_L_ToeBase');
    const rt = byName.get('J_Bip_R_ToeBase');
    const f = s.body.forward;
    const left = { x: f.z, z: -f.x };
    const lat = p => p ? p.x * left.x + p.z * left.z : null;
    const cp = g.camera.position;
    const cq = g.camera.quaternion;
    const r3 = v => +v.toFixed(3);
    return {
      t: r3(s.now), hp: s.stats.state.hp, dead: s.stats.isDead, down: s.stats.isDown,
      gettingUp: s.stats.isGettingUp, mount: s.mount.s.stage, held: s.grapple.isGrappled,
      grounded: !!s.motor.grounded,
      bodyY: r3(s.body.position.y), yaw: r3(s.body.yaw),
      anim: g.animator?.current ?? null, animT: r3(g.animator?.stateTime ?? 0),
      minY: r3(minY), minName,
      maxStep: r3(maxStep), maxStepName,
      hipsY: hips ? r3(hips.y) : null, headY: head ? r3(head.y) : null,
      lfY: lf ? r3(lf.y) : null, rfY: rf ? r3(rf.y) : null,
      ltY: lt ? r3(lt.y) : null, rtY: rt ? r3(rt.y) : null,
      handDist: lh && rh ? r3(Math.hypot(lh.x - rh.x, lh.y - rh.y, lh.z - rh.z)) : null,
      lLat: lh ? r3(lat(lh)) : null, rLat: rh ? r3(lat(rh)) : null,
      lHandY: lh ? r3(lh.y) : null, rHandY: rh ? r3(rh.y) : null,
      camX: r3(cp.x), camY: r3(cp.y), camZ: r3(cp.z),
      camQ: cq ? [r3(cq.x), r3(cq.y), r3(cq.z), r3(cq.w)] : null,
      camDistHead: head ? r3(Math.hypot(cp.x - head.x, cp.y - head.y, cp.z - head.z)) : null,
      blink: g.vrm?.expressionManager?.getValue?.('blink') ?? null,
    };
  };
};

async function fresh() {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  page.errors = [];
  page.on('pageerror', e => { page.errors.push(e.message); console.log('PAGEERROR', e.message); });
  await page.addInitScript(() => { window.__manualFrames = true; });
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__game?.rig?.Ready === true, null, { timeout: 60000 });
  await page.evaluate(() => { window.__manualFrames = true; });
  await page.keyboard.press('Space');
  for (let i = 0; i < 30; i++) await page.evaluate(() => window.__game.step(1 / 60));
  await page.evaluate(INSTRUMENT);
  await page.evaluate(() => { const h = document.querySelector('#hud'); if (h) h.style.display = 'none'; });
  return page;
}

const tick = (page) => page.evaluate(() => window.__auditTick());
const run = async (page, n) => { const a = []; for (let i = 0; i < n; i++) a.push(await tick(page)); return a; };
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });

// 敵を遠ざけて 10 分ロック（彼女に触らせない）。
async function neutralize(page) {
  return page.evaluate(() => {
    const s = window.__game.session;
    let n = 0;
    for (const e of s.enemies) {
      const spot = s.body.position.clone();
      spot.x += 40 + n * 2;
      e.place(spot, Math.PI / 2);
      e.lockForHandOff(600);
      n++;
    }
    return { enemies: n, figures: window.__game.figures.length };
  });
}

const orbit = async (page, name, angle, radius, height, aimY = 0.25) => {
  await page.evaluate(({ angle, radius, height, aimY }) => {
    const g = window.__game;
    const rig = g.session.cameraRig;
    rig.update = () => {};
    let hips = null;
    g.scene.traverse(o => { if (!hips && o.isBone && o.name === 'J_Bip_C_Hips') hips = o.matrixWorld.elements; });
    const hx = hips[12], hz = hips[14];
    const cam = g.camera;
    cam.position.set(hx + Math.sin(angle) * radius, height, hz + Math.cos(angle) * radius);
    cam.up.set(0, 1, 0);
    cam.lookAt(cam.position.clone().set(hx, aimY, hz));
    cam.rotateY(Math.PI);
    rig.position.copy(cam.position);
    rig.rotation.copy(cam.quaternion);
  }, { angle, radius, height, aimY });
  await page.evaluate(() => window.__game.step(1 / 60));
  await shot(page, name);
};

// 骨の静止ジッタ（死体・ダウン中に体が動き続けていないか）とカメラの揺れ。
const restStats = (frames) => {
  const f = frames.slice(2);
  const step = Math.max(...f.map(x => x.maxStep));
  const stepName = f.reduce((a, b) => (b.maxStep > a.maxStep ? b : a), f[0]).maxStepName;
  let camMove = 0, camRot = 0;
  for (let i = 1; i < f.length; i++) {
    const a = f[i - 1], b = f[i];
    camMove = Math.max(camMove, Math.hypot(b.camX - a.camX, b.camY - a.camY, b.camZ - a.camZ));
    if (a.camQ && b.camQ) {
      const d = Math.abs(a.camQ[0] * b.camQ[0] + a.camQ[1] * b.camQ[1] + a.camQ[2] * b.camQ[2] + a.camQ[3] * b.camQ[3]);
      camRot = Math.max(camRot, 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI);
    }
  }
  const range = (key) => {
    const vals = f.map(x => x[key]).filter(v => typeof v === 'number');
    return vals.length ? +(Math.max(...vals) - Math.min(...vals)).toFixed(4) : null;
  };
  return {
    boneStepMax: +step.toFixed(4), boneStepName: stepName,
    camMoveMax: +camMove.toFixed(4), camRotMaxDeg: +camRot.toFixed(3),
    hipsYRange: range('hipsY'), headYRange: range('headY'), lHandYRange: range('lHandY'),
    minY: Math.min(...frames.map(x => x.minY)),
  };
};

const summary = (frames) => {
  const last = frames[frames.length - 1];
  const worst = frames.reduce((a, b) => (b.minY < a.minY ? b : a), frames[0]);
  return {
    last, worstPenetration: { y: worst.minY, name: worst.minName, t: worst.t },
    restTail: restStats(frames.slice(-60)),
  };
};

const out = {};
const page0Errors = [];

// ---------------- 1. idle / walk
{
  const p = await fresh();
  await neutralize(p);
  const idle = await run(p, 60);
  out.idle = { ...summary(idle), errors: p.errors };
  await shot(p, 'idle_gamecam');
  await p.keyboard.down('KeyD');
  const walk = await run(p, 120);
  await p.keyboard.up('KeyD');
  out.walk = { ...summary(walk), errors: p.errors };
  await shot(p, 'walk_gamecam');
  await p.close();
}

// ---------------- 2. うつ伏せダウン（死なない）→ 起き上がり
{
  const p = await fresh();
  const neutral = await neutralize(p);
  await p.evaluate(() => {
    const s = window.__game.session;
    s.stats.forceDown({ seconds: 2.2, reason: 'audit', attacker: { position: { x: s.body.position.x + 1, y: 0, z: s.body.position.z } }, forward: true, launchDistance: 0 });
  });
  const fall = await run(p, 60);
  await shot(p, 'prone_fall_gamecam');
  const rest = await run(p, 110);
  await shot(p, 'prone_rest_gamecam');
  await orbit(p, 'prone_top', 0, 1.7, 2.3, 0.15);
  await orbit(p, 'prone_side', 1.15, 2.0, 1.0, 0.2);
  await orbit(p, 'prone_head', Math.PI, 2.2, 1.0, 0.25);
  out.downProne = { ...summary([...fall, ...rest]), neutral, errors: p.errors };
  // 起き上がり
  await p.evaluate(() => window.__game.session.stats.requestGetUp());
  const getup = await run(p, 140);
  await shot(p, 'prone_getup_end_gamecam');
  out.getupProne = { ...summary(getup), errors: p.errors };
  await p.close();
}

// ---------------- 3. 仰向けダウン
{
  const p = await fresh();
  await neutralize(p);
  await p.evaluate(() => {
    const s = window.__game.session;
    s.stats.forceDown({ seconds: 6, reason: 'audit', attacker: { position: { x: s.body.position.x - 1, y: 0, z: s.body.position.z } }, forward: false, launchDistance: 0 });
  });
  await p.evaluate(() => { window.__game.session.mount.active = false; });
  const frames = await run(p, 140);
  await shot(p, 'supine_rest_gamecam');
  await orbit(p, 'supine_top', 0, 1.8, 2.3, 0.15);
  await orbit(p, 'supine_side', 1.15, 2.0, 1.0, 0.25);
  out.downSupine = { ...summary(frames), errors: p.errors };
  await p.close();
}

// ---------------- 4. うつ伏せで死亡
{
  const p = await fresh();
  await neutralize(p);
  await p.evaluate(() => {
    const s = window.__game.session;
    s.stats.forceDown({ seconds: 8, reason: 'audit', attacker: { position: { x: s.body.position.x + 1, y: 0, z: s.body.position.z } }, forward: true, launchDistance: 0 });
  });
  await run(p, 10);
  await p.evaluate(() => { const s = window.__game.session; s.stats.state.applyHpDamage(s.stats.state.maxHp); });
  const frames = await run(p, 160);
  await shot(p, 'death_prone_gamecam');
  await orbit(p, 'death_prone_top', 0, 1.7, 2.3, 0.15);
  await orbit(p, 'death_prone_side', 1.15, 2.0, 0.9, 0.2);
  await orbit(p, 'death_prone_head', Math.PI, 2.2, 0.9, 0.25);
  out.deathProne = { ...summary(frames), errors: p.errors };
  await p.close();
}

// ---------------- 5. 仰向けで死亡
{
  const p = await fresh();
  await neutralize(p);
  await p.evaluate(() => {
    const s = window.__game.session;
    s.stats.forceDown({ seconds: 8, reason: 'audit', attacker: { position: { x: s.body.position.x - 1, y: 0, z: s.body.position.z } }, forward: false, launchDistance: 0 });
  });
  await run(p, 90);
  await p.evaluate(() => { const s = window.__game.session; s.stats.state.applyHpDamage(s.stats.state.maxHp); });
  const frames = await run(p, 120);
  await shot(p, 'death_supine_gamecam');
  await orbit(p, 'death_supine_top', 0, 1.8, 2.3, 0.15);
  out.deathSupine = { ...summary(frames), errors: p.errors };
  await p.close();
}

// ---------------- 6. 立ったまま死亡（ダウンを経ない）
{
  const p = await fresh();
  await neutralize(p);
  await p.evaluate(() => { const s = window.__game.session; s.stats.state.applyHpDamage(s.stats.state.maxHp); });
  const frames = await run(p, 90);
  await shot(p, 'death_standing_gamecam');
  out.deathStanding = { ...summary(frames), errors: p.errors };
  await p.close();
}

// ---------------- 7. 吹き飛ばされて空中で死亡
{
  const p = await fresh();
  await neutralize(p);
  await p.evaluate(() => {
    const s = window.__game.session;
    s.stats.forceDown({ seconds: 8, reason: 'audit', attacker: { position: { x: s.body.position.x - 1, y: 0, z: s.body.position.z } }, forward: false, launchDistance: 2.6, launchHeight: 1.4 });
  });
  await run(p, 5);
  await p.evaluate(() => { const s = window.__game.session; s.stats.state.applyHpDamage(s.stats.state.maxHp); });
  const frames = await run(p, 200);
  await shot(p, 'death_air_gamecam');
  await orbit(p, 'death_air_side', 1.15, 3.0, 1.6, 0.5);
  out.deathAirborne = { ...summary(frames), errors: p.errors };
  await p.close();
}

// ---------------- 8. 掴まれたまま死亡（背後拘束）
{
  const p = await fresh();
  const info = await p.evaluate(() => {
    const s = window.__game.session;
    for (let i = 0; i < 90; i++) window.__game.step(1 / 60);
    const e = s.enemies[0];
    e.resetForMotionPreview();
    const spot = s.body.position.clone();
    spot.x -= 0.30;
    e.place(spot, Math.PI / 2);
    for (const o of s.enemies.slice(1)) { const sp = s.body.position.clone(); sp.x += 40; o.place(sp, 0); o.lockForHandOff(600); }
    const ok = e.forceStartBackGrab(0);
    return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind };
  });
  const held = await run(p, 30);
  await shot(p, 'death_held_gamecam');
  await p.evaluate(() => { const s = window.__game.session; s.stats.state.applyHpDamage(s.stats.state.maxHp); });
  const frames = await run(p, 120);
  await shot(p, 'death_held_after_gamecam');
  out.deathHeld = { ...summary(frames), info, errors: p.errors };
  await p.close();
}

fs.writeFileSync(`${OUT}/audit-main.json`, JSON.stringify(out, null, 2));
for (const [k, v] of Object.entries(out)) {
  console.log(k, JSON.stringify({
    dead: v.last.dead, down: v.last.down, gettingUp: v.last.gettingUp,
    anim: v.last.anim, hp: v.last.hp, bodyY: v.last.bodyY,
    pen: v.worstPenetration, rest: v.restTail,
    hands: [v.last.lLat, v.last.rLat, v.last.lHandY, v.last.handDist],
    blink: v.last.blink, camDist: v.last.camDistHead,
    errors: v.errors?.length ?? 0,
  }));
}
await browser.close();
