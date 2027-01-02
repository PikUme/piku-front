// 기존 자격의 이행 상관관계에만 Web Crypto 지문을 사용한다.
export const legacyFingerprint = async (token: string | null): Promise<string | undefined> => {
  if (!token || !globalThis.crypto?.subtle) return undefined;
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return undefined; }
};
