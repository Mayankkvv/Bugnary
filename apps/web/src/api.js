export const apiOrigin = import.meta.env.VITE_API_URL || '';

export async function request(path, { token, body, signal, expire, chunk, method } = {}) {
  const res = await fetch(apiOrigin + '/api/' + path, {
    redirect: 'error',
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    signal,
  });
  if (res.status === 401 && token) expire();
  if (chunk && res.status === 404) return null;
  if (chunk && res.status === 410) throw Object.assign(new Error('Trace expired'), { expiredTrace: true });
  if (res.status === 204) return;
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    const fallback = res.status === 429 ? 'Too many submissions. Try again in a minute.'
      : 'Cannot reach the API. Please try again.';
    throw new Error(data?.error || fallback);
  }
  return data;
}

export async function loadTrace(id, options) {
  const events = [];
  for (let index = 0; ; index++) {
    const chunk = await request('sessions/' + id + '/trace?chunk=' + index,
      { ...options, chunk: true });
    if (!chunk) return events;
    if (chunk.index !== index || !Array.isArray(chunk.events) ||
        chunk.events.some(event => !event || typeof event.type !== 'string' ||
          !Number.isInteger(event.step) || !Number.isInteger(event.line))) {
      throw new Error('Invalid trace chunk.');
    }
    events.push(...chunk.events);
  }
}
