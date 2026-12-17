import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseSecretFieldResult {
  value: string;
  setValue: (next: string) => void;
  clear: () => void;
}

/**
 * Owns a secret string in React state plus a ref mirror so callers can read
 * the latest value synchronously (e.g. inside async handlers) without stale
 * closures. The secret is cleared automatically on unmount, when the document
 * becomes hidden (`visibilitychange`), and when the window loses focus
 * (`blur`).
 */
export function useSecretField(initialValue = ''): UseSecretFieldResult {
  const [value, setValueState] = useState<string>(initialValue);
  const valueRef = useRef<string>(initialValue);

  const setValue = useCallback((next: string) => {
    valueRef.current = next;
    setValueState(next);
  }, []);

  const clear = useCallback(() => {
    valueRef.current = '';
    setValueState('');
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        clear();
      }
    };

    const handleBlur = () => {
      clear();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', handleBlur);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', handleBlur);
      }
      clear();
    };
  }, [clear]);

  return { value, setValue, clear };
}

export default useSecretField;