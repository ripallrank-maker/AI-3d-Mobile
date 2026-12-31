import { useCallback, useEffect, useState } from 'react';
import { loadApiKey, saveApiKey } from './storage';

export function useApiKey() {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    void loadApiKey().then(setKey, () => {});
  }, []);
  const change = useCallback(async (next: string | null) => {
    await saveApiKey(next);
    setKey(next);
  }, []);
  return [key, change] as const;
}
