export const freshSseUrl = (url: string) => {
  const value = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return `${url}${url.includes('?') ? '&' : '?'}__pikuFresh=${encodeURIComponent(value)}`;
};
