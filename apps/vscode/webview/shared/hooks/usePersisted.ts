import { useEffect, useState } from 'react';
import { vscodeApi } from '../utils/vscodeApi';

/** State that survives a reload of the page. `start` wins over the saved value, once, at the first render. */
export function usePersisted<T>(
  key: string,
  initial: T,
  start?: T | null
): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(
    () => start ?? ((vscodeApi.getState() ?? {})[key] as T | undefined) ?? initial
  );
  useEffect(() => {
    vscodeApi.setState({ ...(vscodeApi.getState() ?? {}), [key]: v });
  }, [key, v]);
  return [v, setV];
}
