// HTTP probes. No dependencies: Node's built-in fetch.

const UA = 'SauceServerStatus (+https://github.com/Gheat1/SauceServerStatus)';

// One request, following redirects. `ok` means the page itself was served:
// a 5xx (Cloudflare answers 52x when the origin is dead) or a 404 is not ok.
async function probeUrl(url, { timeoutMs = 10_000 } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': UA, 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    res.body?.cancel().catch(() => {});
    return { ok: res.status < 400, status: res.status, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err.cause?.code || err.name || String(err), ms: Date.now() - started };
  }
}

// Unrelated, very reliable endpoints. If none of them answers, the problem is
// our own connection (power cut, router, ISP), not Shredsauce.
const CONTROL_URLS = [
  'https://www.gstatic.com/generate_204',
  'https://1.1.1.1/cdn-cgi/trace',
  'https://discord.com/api/v10/gateway',
];

async function weAreOnline(urls = CONTROL_URLS, { timeoutMs = 5_000 } = {}) {
  const results = await Promise.all(urls.map((u) => probeUrl(u, { timeoutMs })));
  // Any HTTP answer at all proves we have a working connection.
  return results.some((r) => r.status !== undefined);
}

module.exports = { probeUrl, weAreOnline, CONTROL_URLS };
