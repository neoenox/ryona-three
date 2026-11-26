// Unity 版の撮影シナリオ（MioPrototype/tools/preview.py の SCENARIOS）と、
// spike（?game）で同じ状況を作るための起動オプション・JS セットアップの対応表。
//
// capture.mjs はこのファイルの SCENARIOS / MOTIONSEQ を読む。
// setup は page.evaluate にそのまま渡すので、**外側の変数を参照しない**こと
// （window.__game / window.__cap / Math だけで書く）。setupArgs だけが外から渡る。
// window.__cap（敵の置き方・ダウン・他敵の固定）は capture.mjs が addInitScript で入れる。
//
// 対応の考え方:
//   - Unity に同名の起動オプションがある場面（pinball / wristlock / wristpull / wristpullcounter）は、
//     そのオプションをそのまま使う（spike 側も同名のフラグを実装済み）。
//   - Unity の -grappletest / -pintest / -haultest / -mountprone / -motionseq に当たるフラグは spike に無いので、
//     __game.session の公開 API（enemy.forceStartBackGrab / forceStartPin / forceStartBearHug、
//     stats.forceDown、haul.shouldHaul、mount.update）で同じ初期状態を作る。
//   - これは「自然にその場面になるのを待つ」のではなく、比較のために段階の入口へ直接置く操作。
//     ゲーム本体の挙動を変えるものではない（src/** は触らない）。

/** 背後拘束（羽交い締め）。facePunch=false で腹パン、true で顔パン。 */
const setupBackGrab = (args) => {
  const s = window.__game.session;
  const e = s.enemies[0];
  // Unity の GrappleTestDriver は最初の指示まで 1.5 秒待つ（_timer = 1.5f）。その間にほかの敵が歩いて寄る。保存しない 90 コマを先に進める。
  for (let i = 0; i < 90; i++) window.__game.step(1 / 60);
  e.resetForMotionPreview();
  window.__cap.placeBack(e, s, 0.34); // CombatConstants.BackGrabStandoff
  // ほかの敵は固定しない。殴り役は腹パンの演出が拘束役以外から選ぶので、固定すると（isHandOffLocked で除外）
  // 1 発も殴られない（900 フレームで顔パン 0 発・readable 0 だった）。Unity の GrappleTestDriver も固定しない。
  s.heldPunch.settings.facePunchChance = args.facePunch ? 1 : 0;
  // Unity の -nohaul（facemount）: ダウンのあと引き起こしにせず、馬乗りへ進める。
  if (args.noHaul) s.haul.shouldHaul = () => false;
  const ok = e.forceStartBackGrab(0); // GrappleKind.Back
  return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind, facePunchChance: s.heldPunch.settings.facePunchChance };
};

/** レーンの正面拘束（膝蹴り）。 */
const setupFrontPin = () => {
  const s = window.__game.session;
  const e = s.enemies[0];
  // Unity の GrappleTestDriver は最初の指示まで 1.5 秒待つ（_timer = 1.5f）。その間にほかの敵が歩いて寄る。保存しない 90 コマを先に進める。
  for (let i = 0; i < 90; i++) window.__game.step(1 / 60);
  e.resetForMotionPreview();
  window.__cap.placeFront(e, s, 0.60); // CombatConstants.GrabStandoff
  // ほかの敵は固定しない（Unity の GrappleTestDriver も固定しない。固定すると二人目・殴り役・引き起こしの加勢が来ない）。
  const ok = e.forceStartPin(false);
  return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind, wall: s.grapple.isWallPin };
};

/** 壁押さえつけ（膝→二人がかり→三人がかり→頭上固定）。 */
const setupWallPin = () => {
  const s = window.__game.session;
  const e = s.enemies[0];
  // Unity の GrappleTestDriver は最初の指示まで 1.5 秒待つ（_timer = 1.5f）。その間にほかの敵が歩いて寄る。保存しない 90 コマを先に進める。
  for (let i = 0; i < 90; i++) window.__game.step(1 / 60);
  e.resetForMotionPreview();
  window.__cap.placeFront(e, s, 0.90);
  // ほかの敵は固定しない（Unity の GrappleTestDriver も固定しない。固定すると二人目・殴り役・引き起こしの加勢が来ない）。
  const ok = e.forceStartPin(true);
  return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind, wall: s.grapple.isWallPin };
};

/** ベアハッグ（正面抱え締め）。 */
const setupBearHug = () => {
  const s = window.__game.session;
  const e = s.enemies[0];
  e.resetForMotionPreview();
  window.__cap.placeFront(e, s, 0.54); // CombatConstants.BearHugStandoff
  // ほかの敵は固定しない（Unity の GrappleTestDriver も固定しない。固定すると二人目・殴り役・引き起こしの加勢が来ない）。
  const ok = e.forceStartBearHug();
  return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind };
};

/** 足取り（背後の足首掴み）。 */
const setupAnkle = () => {
  const s = window.__game.session;
  const e = s.enemies[0];
  // Unity の GrappleTestDriver は最初の指示まで 1.5 秒待つ（_timer = 1.5f）。その間にほかの敵が歩いて寄る。保存しない 90 コマを先に進める。
  for (let i = 0; i < 90; i++) window.__game.step(1 / 60);
  e.resetForMotionPreview();
  window.__cap.placeBack(e, s, 0.72);
  // ほかの敵は固定しない（Unity の GrappleTestDriver も固定しない。固定すると二人目・殴り役・引き起こしの加勢が来ない）。
  const ok = e.forceStartBackGrab(3); // GrappleKind.AnkleGrab
  return { ok, grappled: s.grapple.isGrappled, kind: s.grapple.kind };
};

/** 引き起こし（仰向け false / うつ伏せ true）。馬乗りは止める。 */
const setupHaul = (args) => {
  const s = window.__game.session;
  // 引き起こしの判定は馬乗りの相手探しの中にある（Unity の FindAttacker）。shouldHaul を常に true にすれば、
  // 最初の探索で必ず引き起こしになる（Unity の -haultest の Forced と同じ）。馬乗りの更新は止めない。
  s.haul.shouldHaul = () => true;
  // Unity の GroundMountTestDriver（-mountburst）と同じ手順: 2 秒進めて敵を寄せ、4m 以内でいちばん近い敵を正面 1.15m に置いて
  // 8 秒のダウン。撮影は引き起こしが始まった瞬間から（Haul.Active）。それまでのコマは保存しない。
  for (let i = 0; i < 120; i++) window.__game.step(1 / 60);
  const her = s.body.position;
  const e = s.enemies.filter((x) => x.isAlive).sort((a, b) => a.pos.distanceTo(her) - b.pos.distanceTo(her))[0];
  const nearest = e.pos.distanceTo(her);
  window.__cap.placeFront(e, s, 1.15);
  s.stats.forceDown({ seconds: 8, reason: 'mounttest', attacker: { position: e.pos }, forward: !!args.prone });
  let waited = 0;
  while (!s.haul.active && waited < 600) { window.__game.step(1 / 60); waited++; }
  return { down: s.stats.isDown, forward: s.stats.downIsForward, haulActive: s.haul.active, nearest: +nearest.toFixed(2), waitedFrames: waited,
    near2m: s.enemies.filter((x) => x.pos.distanceTo(her) < 2).length };
};

/** 地面マウント（仰向け false / うつ伏せ true）。引き起こしを止める。 */
const setupMount = (args) => {
  const s = window.__game.session;
  s.haul.shouldHaul = () => false;
  // Unity の GroundMountTestDriver と同じ手順（setupHaul を参照）。撮影は馬乗りが Mount 以上 Dismount 未満になった瞬間から。
  for (let i = 0; i < 120; i++) window.__game.step(1 / 60);
  const her = s.body.position;
  const e = s.enemies.filter((x) => x.isAlive).sort((a, b) => a.pos.distanceTo(her) - b.pos.distanceTo(her))[0];
  const nearest = e.pos.distanceTo(her);
  window.__cap.placeFront(e, s, 1.15);
  s.stats.forceDown({ seconds: 8, reason: 'mounttest', attacker: { position: e.pos }, forward: !!args.prone });
  let waited = 0;
  const mounted = () => s.mount.s.stage >= 2 && s.mount.s.stage < 7; // MountBeat.Mount 〜 Dismount の手前
  while (!mounted() && waited < 600) { window.__game.step(1 / 60); waited++; }
  return { down: s.stats.isDown, forward: s.stats.downIsForward, mountStage: s.mount.s.stage, nearest: +nearest.toFixed(2), waitedFrames: waited,
    near2m: s.enemies.filter((x) => x.pos.distanceTo(her) < 2).length };
};

/** 放っておく（入力なし）。 */
const setupIdle = () => {
  const s = window.__game.session;
  // Unity の IdleCaptureDriver と同じく、死亡から 2 秒（実時間）で自動復帰する。
  // 無いと約 48 秒で HP 0 になり、残りの 70 秒は倒れたまま何も起きない（Unity は 2 分間拘束が続く）。
  const update = s.update.bind(s);
  let deadFor = -1;
  s.update = (dt, input = {}) => {
    const hud = update(dt, input);
    if (s.stats.isDead) {
      deadFor = deadFor < 0 ? 0 : deadFor + (input.unscaledDeltaTime ?? dt);
      if (deadFor >= 2) { s.stats.restoreAll(); deadFor = -1; }
    } else deadFor = -1;
    return hud;
  };
  return { enemies: s.enemies.length, player: { x: s.body.position.x, z: s.body.position.z }, autoRestoreSeconds: 2 };
};

/** 挟み撃ち（-pinballtest が配置まで面倒を見る）。 */
const setupPinball = () => {
  const s = window.__game.session;
  // Unity の -pinballburst は挟み撃ちが始まった瞬間（PinballDirector.cs:327 の [Pinball] start）から撮る。
  // それまでのコマ（敵が寄ってくる間）は保存しない。spike の startPinball で isActive が立つ。
  let waited = 0;
  while (!s.pinball.isActive && waited < 1800) { window.__game.step(1 / 60); waited++; }
  return { pinballTest: true, enemies: s.enemies.length, started: s.pinball.isActive, waitedFrames: waited };
};

/** 手首ロック系。Unity の -wristlockburst は輪が付いた瞬間（PlayerWristLock.cs:94 の TryAttach）から撮る。 */
const setupWristLock = () => {
  const s = window.__game.session;
  let waited = 0;
  while (!s.wristLock.isLocked && waited < 1800) { window.__game.step(1 / 60); waited++; }
  return { locked: s.wristLock.isLocked, waitedFrames: waited };
};

/**
 * Unity の 19 キー + overhead（20 場面）。
 * frames は 1/60 秒ステップでの既定フレーム数。every は何フレームごとに PNG を残すか。
 * note は「Unity の撮影条件との違い」を compare-conditions.md に書くための覚え書き。
 */
export const SCENARIOS = {
  idle: {
    unity: 'idle',
    query: 'game',
    frames: 240,
    every: 1,
    setup: setupIdle,
    note: 'Unity は -idleburst で 0.5 秒ごと・2 分。spike は 1/60 秒を 240 コマ（4 秒）だけ撮る。敵は右端から歩いてくる途中。',
  },
  motionseq: {
    unity: 'motionseq',
    query: 'game',
    frames: 700,
    every: 1,
    setup: null,
    motionseq: true,
    note: 'Unity は -motionseq=1..10 -motionseqinterval=3.5 -motionseqburst（0.05 秒ごと・760 コマ）。spike は 10 場面を 1 場面 3.5 秒ずつ別ページで撮り、3 コマ（0.05 秒）ごとに 1 枚残して 700 コマにする。',
  },
  wristlock: {
    unity: 'wristlock',
    query: 'game&wristlocktest',
    frames: 300,
    every: 1,
    setup: setupWristLock,
    note: '同名フラグ。Unity は -wristlocktest + -wristlockburst 140 コマ（0.05 秒）。spike は 5 秒。',
  },
  pinball: {
    unity: 'pinball',
    query: 'game&pinballtest',
    frames: 480,
    every: 1,
    setup: setupPinball,
    note: '同名フラグ（-pinballtest）。Unity は 320 コマ（0.05 秒 = 16 秒）。spike は 1/60 秒で 8 秒（2.0 秒配置 → 7.7 秒ダウンまで）。',
  },
  wristpull: {
    unity: 'wristpull',
    query: 'game&wristlocktest&wristpulltest',
    frames: 300,
    every: 1,
    setup: setupWristLock,
    note: '同名フラグ 2 つ。Unity は 220 コマ（0.05 秒 = 11 秒）。spike は 5 秒。',
  },
  wristpullcounter: {
    unity: 'wristpullcounter',
    query: 'game&wristlocktest&wristpulltest&wristpullcounter',
    frames: 300,
    every: 1,
    setup: setupWristLock,
    note: '同名フラグ 3 つ。Unity は 100 コマ（0.05 秒 = 5 秒）。spike は 5 秒。',
  },
  wallpin: {
    unity: 'wallpin',
    query: 'game',
    frames: 360,
    every: 1,
    setup: setupWallPin,
    note: 'spike に -grappletest / -wallpintest が無いので forceStartPin(true) で壁拘束の入口へ置く。Unity は 200 コマ（0.05 秒 = 10 秒）。',
  },
  frontpin: {
    unity: 'frontpin',
    query: 'game',
    frames: 300,
    every: 1,
    setup: setupFrontPin,
    note: 'spike に -pintest が無いので forceStartPin(false)。Unity は 140 コマ（0.05 秒 = 7 秒）。',
  },
  bearhug: {
    unity: 'bearhug',
    query: 'game',
    frames: 180,
    every: 1,
    setup: setupBearHug,
    note: 'Unity は -motionseq=5（寄りの別カメラ）。spike は実プレイのカメラで forceStartBearHug。Unity は 140 コマ（0.05 秒 = 7 秒）、spike は 3 秒。',
  },
  wallsplit: {
    unity: 'wallsplit',
    query: 'game',
    frames: 420,
    every: 1,
    setup: setupWallPin,
    note: 'spike は forceStartPin(true) のまま膝→二人がかり→三人がかりまで進める。Unity は 360 コマ（0.05 秒 = 18 秒）。',
  },
  belly: {
    unity: 'belly',
    query: 'game',
    frames: 360,
    every: 1,
    setup: setupBackGrab,
    setupArgs: { facePunch: false },
    note: 'spike は背後拘束（forceStartBackGrab(Back)）+ facePunchChance=0。Unity は -grappletest + 195 コマ（0.05 秒 = 9.75 秒）。',
  },
  face: {
    unity: 'face',
    query: 'game',
    frames: 360,
    every: 1,
    setup: setupBackGrab,
    setupArgs: { facePunch: true },
    note: 'spike は背後拘束 + facePunchChance=1。Unity は -grappletest -heldpunchface=1 + 195 コマ。',
  },
  facemount: {
    unity: 'facemount',
    query: 'game',
    frames: 480,
    every: 1,
    setup: setupBackGrab,
    setupArgs: { facePunch: true, noHaul: true },
    note: 'Unity は -nohaul 付き 400 コマ（0.05 秒 = 20 秒）。spike は顔パン後のダウンから馬乗りまで 8 秒。',
  },
  bellybody: {
    unity: 'bellybody',
    query: 'game',
    frames: 360,
    every: 1,
    setup: setupBackGrab,
    setupArgs: { facePunch: false },
    note: 'spike は背後拘束 + facePunchChance=0。Unity は -grappletest -heldpunchface=0 + 195 コマ。',
  },
  ankle: {
    unity: 'ankle',
    query: 'game',
    frames: 240,
    every: 1,
    setup: setupAnkle,
    note: 'spike は forceStartBackGrab(AnkleGrab)。Unity は -grappletest -anklegrabtest + 90 コマ（0.05 秒 = 4.5 秒）。',
  },
  haul: {
    unity: 'haul',
    query: 'game',
    frames: 420,
    every: 1,
    setup: setupHaul,
    setupArgs: { prone: false },
    note: 'spike は forceDown(仰向け) + haul.shouldHaul=true + mount.update 停止。Unity は -haultest + 100 コマ（0.05 秒 = 5 秒）。',
  },
  haulprone: {
    unity: 'haulprone',
    query: 'game',
    frames: 420,
    every: 1,
    setup: setupHaul,
    setupArgs: { prone: true },
    note: 'spike は forceDown(うつ伏せ) + haul.shouldHaul=true + mount.update 停止。Unity は -haultest -mountprone + 100 コマ（5 秒）。',
  },
  mount: {
    unity: 'mount',
    query: 'game',
    frames: 420,
    every: 1,
    setup: setupMount,
    setupArgs: { prone: false },
    note: 'spike は forceDown(仰向け) + haul.shouldHaul=false。Unity は -mountlog + 110 コマ（5.5 秒）。',
  },
  mountprone: {
    unity: 'mountprone',
    query: 'game',
    frames: 420,
    every: 1,
    setup: setupMount,
    setupArgs: { prone: true },
    note: 'spike は forceDown(うつ伏せ) + haul.shouldHaul=false。Unity は -mountprone -mountlog + 110 コマ（5.5 秒）。',
  },
  overhead: {
    unity: 'overhead',
    query: 'game',
    frames: 360,
    every: 1,
    setup: setupWallPin,
    note: 'Unity の 19 キーには無いが preview.py には -overheadtest がある（120 コマ = 6 秒）。spike は forceStartPin(true) で壁拘束の Held（頭上固定）まで進める。',
  },
};

/**
 * Unity の -motionseq=1,2,...,10 に対応する 10 場面（MotionShortcut.cs の Entries 1〜10）。
 * 各場面を 3.5 秒（210 コマ）進め、3 コマ（0.05 秒）ごとに 1 枚残す。
 */
export const MOTIONSEQ = [
  { id: 1, key: 'belly', label: '羽交い締め → 腹パン連撃', scenario: 'belly' },
  { id: 2, key: 'face', label: '羽交い締め → 顔パン連撃', scenario: 'face' },
  { id: 3, key: 'frontpin', label: '正面拘束（膝蹴り）', scenario: 'frontpin' },
  { id: 4, key: 'wallpin', label: '壁押さえつけ（膝→2人→3人）', scenario: 'wallpin' },
  { id: 5, key: 'bearhug', label: 'ベアハッグ（正面抱え締め）', scenario: 'bearhug' },
  { id: 6, key: 'ankle', label: '足取り（足首掴み→転倒）', scenario: 'ankle' },
  { id: 7, key: 'haul', label: '引き起こし（仰向け→羽交い締め）', scenario: 'haul' },
  { id: 8, key: 'haulprone', label: '引き起こし（うつ伏せ→正面拘束）', scenario: 'haulprone' },
  { id: 9, key: 'mount', label: 'マウントパンチ（仰向け）', scenario: 'mount' },
  { id: 10, key: 'mountprone', label: 'マウント（うつ伏せ寝返り→殴り）', scenario: 'mountprone' },
];

/** 場面名の一覧（--list 用）。 */
export const SCENARIO_KEYS = Object.keys(SCENARIOS);

/** Unity の 19 キー（overhead を除く）。 */
export const UNITY_KEYS = [
  'motionseq', 'wristlock', 'pinball', 'wristpull', 'wristpullcounter', 'wallpin', 'frontpin',
  'bearhug', 'wallsplit', 'belly', 'face', 'facemount', 'bellybody', 'ankle', 'haul', 'haulprone',
  'mount', 'mountprone', 'idle',
];
