/** Fixed-size log buffer per server, so new viewers get recent history only. */
export class RingBuffer {
  private buf: string[] = [];

  constructor(private readonly capacity = 500) {}

  push(line: string): void {
    this.buf.push(line);
    if (this.buf.length > this.capacity) {
      this.buf.splice(0, this.buf.length - this.capacity);
    }
  }

  snapshot(): string[] {
    return [...this.buf];
  }

  clear(): void {
    this.buf = [];
  }
}
