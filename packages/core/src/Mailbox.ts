export class Mailbox<T> {
  private _a = false;
  private _q: T[] = [];
  private _i = 0;
  private _d: Array<() => void> | undefined;
  private _p = false;
  private _f = false;

  constructor(private _process: (ev: T) => void) {}

  public start(): void {
    this._a = true;
    this.flush();
  }

  public clear(): void {
    this._q.length = this._p ? this._i + 1 : 0;
    if (!this._p) {
      this._i = 0;
    }
  }

  public enqueue(event: T): void {
    this._q.push(event);
    if (this._a && !this._p) {
      this.flush();
    }
  }

  public defer(fn: () => void): void {
    if (this._p || this._f) {
      (this._d ??= []).push(fn);
    } else {
      fn();
    }
  }

  private flush(): void {
    while (this._i < this._q.length) {
      this._p = true;
      try {
        this._process(this._q[this._i]);
      } finally {
        this._p = false;
      }
      this._i++;
      if (!this._f && this._d) {
        this._f = true;
        try {
          for (let j = 0; j < this._d.length; j++) {
            this._d[j]();
          }
        } finally {
          this._d = undefined;
          this._f = false;
        }
      }
    }
    this._q.length = this._i = 0;
  }
}
