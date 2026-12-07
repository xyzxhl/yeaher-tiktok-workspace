const callbackPath = '/oauth/tiktok/accounts/callback/';
const localCallback = `http://127.0.0.1:3000${callbackPath}`;
const responseHeaders = {
  'Cache-Control': 'no-store',
  'Content-Type': 'text/plain; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export default {
  fetch(request) {
    const incoming = new URL(request.url);
    if (incoming.pathname !== callbackPath) {
      return new Response('Not found.\n', { status: 404, headers: responseHeaders });
    }
    if (request.method !== 'GET') {
      return new Response('Method not allowed.\n', {
        status: 405,
        headers: { ...responseHeaders, Allow: 'GET' },
      });
    }
    if (!incoming.search) {
      return new Response('TikTok Accounts OAuth callback is ready.\n', {
        headers: responseHeaders,
      });
    }

    const states = incoming.searchParams.getAll('state');
    const codes = [...incoming.searchParams.getAll('code'), ...incoming.searchParams.getAll('auth_code')];
    const errors = incoming.searchParams.getAll('error');
    const [state] = states;
    const [code] = codes;
    const hasValidState = states.length === 1 && /^[A-Za-z0-9_-]{32,128}$/.test(state);
    const hasCode = codes.length === 1 && /^[\x21-\x7e]{1,2048}$/.test(code) && !errors.length;
    const hasDenial = errors.length === 1 && Boolean(errors[0]) && !codes.length;
    if (!hasValidState || (!hasCode && !hasDenial)) {
      return new Response('Invalid TikTok authorization response.\n', {
        status: 400,
        headers: responseHeaders,
      });
    }

    // The local app reads the fragment and validates state against the flow it started.
    // The browser omits the fragment from the request to the local HTTP server.
    const destination = new URL(localCallback);
    destination.hash = new URLSearchParams(hasCode
      ? { state, auth_code: code }
      : { state, error: 'authorization_failed' }).toString();
    return new Response(null, {
      status: 303,
      headers: { ...responseHeaders, Location: destination.href },
    });
  },
};
