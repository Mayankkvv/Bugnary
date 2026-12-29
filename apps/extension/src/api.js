export async function request(path, { token, body, signal } = {}) {
  let response;
  try {
    response = await fetch(__API__ + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Cannot reach the local API. Check that Bugnary is running.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error || 'Unexpected response from the local API.');
    error.expired = token && response.status === 401;
    throw error;
  }
  return data;
}
