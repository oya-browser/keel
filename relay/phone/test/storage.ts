// Shared, inspectable Web Storage for a simulated restart, with quota failures on demand.
export class PhoneStorage implements Storage {
  readonly values = new Map<string, string>();
  full = false;
  get length() { return this.values.size; }
  key(i: number) { return [...this.values.keys()][i] ?? null; }
  getItem(k: string) { return this.values.get(k) ?? null; }
  setItem(k: string, value: string) {
    if (this.full) throw new Error("Quota exceeded");
    this.values.set(k, value);
  }
  removeItem(k: string) { this.values.delete(k); }
  clear() { this.values.clear(); }
}
