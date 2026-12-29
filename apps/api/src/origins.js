export const extensionOrigin = 'chrome-extension://fgcegcnpihpjjjphcjmadbdgolkkedif';
export const localWeb = () => 'http://127.0.0.1:5173';

// Command-line clients can omit Origin. All protected routes still require a JWT.
export function allowed(origin, web) {
  return origin === undefined || origin === web() || origin === extensionOrigin;
}

export function browserOrigins(web) {
  return (req, res, next) => {
    const origin = req.headers.origin;
    res.vary('Origin');
    if (!allowed(origin, web)) return res.status(403).json({ error: 'Origin denied' });
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS') {
        res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE');
        res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        return res.sendStatus(204);
      }
    }
    next();
  };
}
