// The launch URL carries the access token in its fragment. Take it once,
// keep it for this tab only, and remove it from the address bar.

const KEY = 'anthouse-token';

export function takeToken() {
  const found = /(?:^|[#&])token=([\w-]+)/.exec(window.location.hash);
  if (found) {
    sessionStorage.setItem(KEY, found[1]);
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return sessionStorage.getItem(KEY);
}

export class AuthError extends Error {}

export async function get(path) {
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ''}` },
  });
  if (response.status === 401) throw new AuthError('unauthorised');
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}
