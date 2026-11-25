// Unity のコルーチン（StartCoroutine / yield return null / yield return 別のコルーチン）の最小の置き換え。
// ジェネレータを 1 フレームに 1 回ずつ進める。start は最初の yield まで即座に進め（Unity と同じ）、以降は update ごとに 1 歩ずつ。
// StopCoroutine と同じく、stop は finally を走らせない（呼び出し側が後始末を自分で呼ぶ）。
export type Routine = Generator<void, void, void>;

export class Coroutines {
  private readonly active = new Set<Routine>();

  /** 開始する。最初の yield（または終わり）まで、その場で進める。 */
  start(routine: Routine): Routine {
    this.active.add(routine);
    this.step(routine);
    return routine;
  }

  /** 止める（finally は走らない）。 */
  stop(routine: Routine | null): void {
    if (routine) this.active.delete(routine);
  }

  isRunning(routine: Routine | null): boolean {
    return !!routine && this.active.has(routine);
  }

  /** 1 フレーム進める。動いているすべてのコルーチンを 1 歩ずつ。 */
  update(): void {
    for (const routine of [...this.active]) {
      if (this.active.has(routine)) this.step(routine);
    }
  }

  get count(): number { return this.active.size; }

  private step(routine: Routine): void {
    const r = routine.next();
    if (r.done) this.active.delete(routine);
  }
}
