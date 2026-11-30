const qa = '/qa-preview/';
const qaFiles = new Set(['','index.html','config.json','qa-devices.json','qa.css','xdsite-toolbar.mjs',
  'qa-chrome.mjs','qa-comments.mjs','locale-switcher.mjs','multilang-guide.mjs']);

export default {
  async fetch(request, env) {
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{ status:405 });
    const url = new URL(request.url);
    if (url.pathname === '/') return Response.redirect(new URL(qa + url.search,url),302);
    const asset = (path, method = request.method) => env.ASSETS.fetch(new Request(new URL(path,url),{ method,headers:request.headers }));
    if (url.pathname.startsWith(qa)) {
      if (!qaFiles.has(url.pathname.slice(qa.length))) return new Response(null,{ status:404 });
      const upstream = await asset(url.pathname === qa ? qa + 'index.html' : url.pathname);
      const response = new Response(upstream.body,upstream);
      response.headers.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
      response.headers.set('X-Content-Type-Options','nosniff');
      response.headers.set('Referrer-Policy','no-referrer');
      return response;
    }
    const route = /^\/product\/(real|sample-(0|[1-9]\d*))\/(.+)$/.exec(url.pathname);
    if (!route || url.search || !route[3].split('/').every((part) => {
      try { return /^[^/\\\x00-\x1f]+$/.test(decodeURIComponent(part)) && !['.','..'].includes(decodeURIComponent(part)); }
      catch { return false; }
    })) return new Response(null,{ status:404 });
    const [,state,index,path] = route;
    let sample;
    if (state !== 'real') {
      const response = await asset(qa + 'samples.json','GET');
      if (!response.ok) return new Response(null,{ status:503 });
      sample = (await response.json())[Number(index)];
      if (!sample || sample.testData !== true) return new Response(null,{ status:404 });
    }
    if (path === '__data__') {
      if (!sample) return new Response(null,{ status:404 });
      const status = ['missing','404'].includes(sample.state) ? 404 : sample.state === 'failure' ? 503 : 200;
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(sample.data ?? null),{
        status,headers:{ 'Content-Type':'application/json','Cache-Control':'no-store' },
      });
    }
    const rewrite = sample && /^js\/config(?:-[a-z]+)?\.js$/.test(path) && request.method === 'GET';
    const response = await asset('/product/' + path);
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy',"frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
    headers.set('Referrer-Policy','no-referrer');
    headers.set('X-Content-Type-Options','nosniff');
    if (!rewrite || !response.ok) return new Response(response.body,{ status:response.status,headers });
    headers.delete('content-length');
    headers.delete('content-encoding');
    headers.delete('etag');
    headers.set('Cache-Control','no-store');
    const dataUrl = sample.state === 'missing' ? 'null' : 'location.origin + ' + JSON.stringify('/product/' + state + '/__data__');
    return new Response(await response.text() + '\nwindow.OnePageConfig.dataUrl = ' + dataUrl + ';\n',{ headers });
  },
};
