import { useEffect, useRef } from 'react';

/**
 * One cancellable call per component. `begin()` returns the signal to pass to
 * it, `cancel()` stops it, and so does leaving the page: a call nobody can see
 * is one the user starts, and pays for, a second time.
 */
export function useCancel() {
  const ref = useRef(null);
  useEffect(() => () => ref.current?.abort(), []);
  return {
    begin() {
      ref.current?.abort();
      ref.current = new AbortController();
      return ref.current.signal;
    },
    cancel() {
      ref.current?.abort();
    },
  };
}
