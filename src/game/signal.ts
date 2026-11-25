/** C# の event Action<T> 相当の小さな購読口。on() は解除関数を返す。 */
export class Signal<T = void> {
  private readonly listeners = new Set<(value: T) => void>();

  on(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(value: T): void {
    for (const l of [...this.listeners]) l(value);
  }

  get count(): number {
    return this.listeners.size;
  }
}
