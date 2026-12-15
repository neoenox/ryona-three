// TS の既定値が、Unity 側 RyonaConfig.cs のフィールド初期化子と一致するかを突き合わせる。
// 移植期間中は C# と TS の両方に既定値があるので、片方だけ変えたらここで気づく。
// 隣に ryona-action（Unity 版）が無い環境では飛ばすが、CI では Unity 版も checkout する
// （.github/workflows/ci.yml）ため、CI で見つからなければ失敗させる。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';

// ローカル（リポジトリの隣）→ CI（リポジトリ直下の ryona-action/）の順に探す。
const CS_CANDIDATES = [
  resolve(__dirname, '../../../ryona-action/MioPrototype/Assets/RyonaGame/Runtime/Config/RyonaConfig.cs'),
  resolve(__dirname, '../../ryona-action/MioPrototype/Assets/RyonaGame/Runtime/Config/RyonaConfig.cs'),
];
const CS_PATH = CS_CANDIDATES.find((p) => existsSync(p)) ?? CS_CANDIDATES[0];

/** C# の入れ子クラス名 → RyonaConfig の節の名前（RyonaConfig.cs の末尾のフィールド宣言と同じ対応）。 */
const SECTION_OF: Record<string, string> = {
  CameraSettings: 'Camera', MotorSettings: 'Motor', CombatSettings: 'Combat', VrmSlotSettings: 'VrmSlot',
  EnemySettings: 'Enemy', EnemyReactionSettings: 'EnemyReaction', GrappleSettings: 'Grapple', GroupSettings: 'Group',
  EncounterSettings: 'Encounter', BeltLockSettings: 'BeltLock', PinballSettings: 'Pinball',
  WristLockSettings: 'WristLock', FeelSettings: 'Feel', CameraDirectionSettings: 'CameraDirection',
};

/** C# の初期化子の右辺を、TS の既定値と同じ形の値にする。 */
function csValue(type: string, raw: string): unknown {
  // new Vector3(0f, 1.45f, 0f) の「Vector3」の 3 を拾わないよう、括弧の中だけを読む
  const args = /\(([^)]*)\)/.exec(raw)?.[1] ?? '';
  const nums = (args.match(/-?\d*\.?\d+/g) ?? []).map(Number);
  switch (type) {
    case 'float':
    case 'int': return Number(raw.replace(/f$/, ''));
    case 'bool': return raw === 'true';
    case 'Vector3': return { x: nums[0], y: nums[1], z: nums[2] };
    case 'Color':
      if (raw === 'Color.white') return { r: 1, g: 1, b: 1, a: 1 };
      return { r: nums[0], g: nums[1], b: nums[2], a: nums[3] };
    default: throw new Error(`未対応の型: ${type}`);
  }
}

describe.skipIf(!existsSync(CS_PATH) && !process.env.CI)('RyonaConfig の既定値が Unity 版と一致する', () => {
  const cs = existsSync(CS_PATH) ? readFileSync(CS_PATH, 'utf8') : '';
  const defaults = RyonaConfig.defaults() as unknown as Record<string, Record<string, unknown>>;

  // [節, 項目, C# の値]
  const fields: [string, string, unknown][] = [];
  let section = '';
  for (const line of cs.split(/\r?\n/)) {
    const cls = /\bclass (\w+)/.exec(line);
    if (cls) { section = SECTION_OF[cls[1]] ?? ''; continue; }
    const f = /public (float|int|bool|Vector3|Color) (\w+) = (.+);/.exec(line);
    if (f && section) fields.push([section, f[2], csValue(f[1], f[3])]);
  }

  test('C# の全フィールドを読めている', () => {
    // 読み取りが壊れて 0 件で素通りしないように
    expect(fields.length).toBeGreaterThan(100);
  });

  test.each(fields)('%s.%s', (s, name, expected) => {
    expect(defaults[s]?.[name], `${s}.${name} が TS に無いか値が違う`).toEqual(expected);
  });

  test('TS だけにある項目が無い', () => {
    const inCs = new Set(fields.map(([s, n]) => `${s}.${n}`));
    const onlyTs = Object.entries(defaults).flatMap(([s, sec]) => Object.keys(sec).map(k => `${s}.${k}`))
      .filter(k => !inCs.has(k));
    expect(onlyTs).toEqual([]);
  });
});
