// cad-oracle as it is, but for an init that fails as a module that can't load does: oracle-here-fails.test.ts puts
// it in cad-oracle's place.
export * from '../../cad-oracle/src/index.ts';

export class StubLoadError extends Error {
  readonly code = 'stubLoad';
}

export const init = (): Promise<never> => Promise.reject(new StubLoadError('cad-oracle stub: not loaded'));
