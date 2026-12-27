export async function request(path, { token, body, signal, expire, chunk } = {}) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    signal,
  });
  if (res.status === 401 && token) expire();
  if (chunk && res.status === 404) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    const fallback = res.status === 429 ? 'Too many submissions. Try again in a minute.'
      : 'Cannot reach the API. Please try again.';
    throw new Error(data?.error || fallback);
  }
  return data;
}

export async function countTrace(id, options) {
  let count = 0;
  for (let index = 0; ; index++) {
    const chunk = await request('sessions/' + id + '/trace?chunk=' + index,
      { ...options, chunk: true });
    if (!chunk) return count;
    if (chunk.index !== index || !Array.isArray(chunk.events)) throw new Error('Invalid trace chunk.');
    count += chunk.events.length;
  }
}
