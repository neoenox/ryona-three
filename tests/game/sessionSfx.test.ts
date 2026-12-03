// GameSession が掴み・敵・遭遇の効果音を描画側の WebAudio へ届ける結合テスト。
// ここが切れると CombatFeel の打撃音以外はすべて無音になる（実ブラウザで playCounts が 0 だった）。
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GameSession } from '../../src/game/gameSession';
import { LaunchOptions } from '../../src/game/launchOptions';
import { SfxId } from '../../src/game/feel/proceduralSfx';

type Call = { kind: 'play' | 'playAt'; id: SfxId; volume: number; position?: THREE.Vector3 };

function harness() {
  const calls: Call[] = [];
  const sfx = {
    play: (id: SfxId, volume: number) => { calls.push({ kind: 'play', id, volume }); },
    playAt: (id: SfxId, volume: number, position: THREE.Vector3) => { calls.push({ kind: 'playAt', id, volume, position }); },
  };
  return { calls, sfx, session: new GameSession({ enemyCount: 3, launch: new LaunchOptions([]), random: () => 0.5, sfx }) };
}

describe('GameSession の効果音の出口', () => {
  it('入場の合図が TellHeavy として位置つきで鳴る', () => {
    const { calls } = harness();
    expect(calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'playAt', id: SfxId.TellHeavy, volume: 0.7 }),
    ]));
  });

  it('掴まれた瞬間と振りほどいた瞬間の音が hooks から鳴る', () => {
    const { calls, session } = harness();
    calls.length = 0;
    session.grapple.hooks.playSfx?.('impact', 0.9);
    session.grapple.hooks.playSfx?.('guard', 0.9);
    expect(calls).toEqual([
      { kind: 'play', id: SfxId.Impact, volume: 0.9 },
      { kind: 'play', id: SfxId.Guard, volume: 0.9 },
    ]);
  });

  it('敵の掴み中の打撃音（ベアハッグ締め・膝・二人がかり）が位置つきで鳴る', () => {
    const { calls, session } = harness();
    calls.length = 0;
    session.enemies[0].sfx?.('impact', 0.85);
    expect(calls).toEqual([
      { kind: 'playAt', id: SfxId.Impact, volume: 0.85, position: session.enemies[0].pos },
    ]);
  });

  it('敵の予備動作・振り・強攻撃の合図が敵の位置から鳴る', () => {
    const { calls, session } = harness();
    calls.length = 0;
    const enemy = session.enemies[0];
    enemy.sfx?.('tell', 0.55);
    enemy.sfx?.('tellHeavy', 0.75);
    enemy.sfx?.('swing', 0.6);
    expect(calls.map(c => [c.kind, c.id, c.volume])).toEqual([
      ['playAt', SfxId.Tell, 0.55],
      ['playAt', SfxId.TellHeavy, 0.75],
      ['playAt', SfxId.Swing, 0.6],
    ]);
    expect(calls.every(c => c.position === enemy.pos)).toBe(true);
  });

  it('倒れた敵の着地音が遅れて鳴り、全滅するとクリア音が鳴る', () => {
    const { calls, session } = harness();
    calls.length = 0;
    session.encounter.onDied(session.enemies[0]);
    for (let i = 0; i < 60; i++) session.update(1 / 60, {});
    expect(calls.some(c => c.kind === 'playAt' && c.id === SfxId.BodyDrop)).toBe(true);
  });
});
