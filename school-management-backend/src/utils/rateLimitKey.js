// Builds the key the API rate limiter counts requests under.
// A request with a valid access token counts against that USER, not the network address,
// because a whole school office usually shares one public IP. Anything else (no token, a bad
// or expired token) falls back to the IP address, so tokens can't be used to dodge the limit.
const makeClientKey = (verifyAccessToken) => (req) => {
  const header = req.headers?.authorization || '';
  if (header.startsWith('Bearer ')) {
    try {
      const decoded = verifyAccessToken(header.slice(7));
      const id = decoded && (decoded.userId || decoded.id);
      if (id) return `user:${id}`;
    } catch { /* fall through to the IP address */ }
  }
  return req.ip || 'unknown';
};

module.exports = { makeClientKey };
