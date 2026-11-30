export function buildSignedVideoShareUrl(apiUrl: string, sharePath: string): string {
  const base = apiUrl.replace(/\/+$/, '');
  const rel = sharePath.startsWith('/') ? sharePath : `/${sharePath}`;
  return `${base}${rel}`;
}
