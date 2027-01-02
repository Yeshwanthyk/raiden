export const SANDBOX_HOST = "sandbox.raiden.test";

export const FRAMES = { stdout: 1, stderr: 2, exit: 3 } as const;

export const HEAD_BYTES = 5;

export const BOX_SECRET = "x-local-box";

export const BOX_ROUTE = /^\/__box\/(?<session>[\w-]+)(?<path>\/.+)$/u;
