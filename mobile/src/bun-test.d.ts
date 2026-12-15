declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function expect<T>(actual: T): {
    toBe(expected: T): void;
    toEqual(expected: T): void;
    toHaveLength(expected: number): void;
    toContain(expected: string): void;
    toBeUndefined(): void;
    not: {
      toBe(expected: T): void;
      toEqual(expected: T): void;
    };
  };
}
