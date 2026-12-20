/* Browser helper for Sphinx live / host APIs. */
(function (global) {
  'use strict';

  var TOKEN_KEY = 'sphinx_host_token';
  var PAGES_HOST = 'pythian-oracle.github.io';
  var PAGES_API = 'https://amne-oracle.apps.grok.bot';

  function apiBase() {
    var host = (global.location && global.location.hostname) || '';
    if (host === PAGES_HOST) return PAGES_API;
    return '';
  }

  function hostToken() {
    try {
      return global.sessionStorage.getItem(TOKEN_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function setHostToken(token) {
    try {
      if (token) global.sessionStorage.setItem(TOKEN_KEY, String(token));
      else global.sessionStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* private mode */ }
  }

  function clearHostToken() {
    setHostToken('');
  }

  function resolveUrl(path) {
    var base = apiBase();
    if (base && path && path.charAt(0) === '/') return base + path;
    return path;
  }

  function request(path, opts) {
    opts = opts || {};
    var headers = Object.assign({
      'content-type': 'application/json',
      'x-sphinx-request': '1'
    }, opts.headers || {});
    var token = hostToken();
    if (token && !headers.Authorization && !headers.authorization) {
      headers.Authorization = 'Bearer ' + token;
    }
    var crossOrigin = apiBase() !== '';
    return fetch(resolveUrl(path), {
      method: opts.method || 'GET',
      headers: headers,
      credentials: crossOrigin ? 'omit' : 'same-origin',
      cache: 'no-store',
      body: opts.body != null ? JSON.stringify(opts.body) : undefined
    });
  }

  function api(path, opts) {
    return request(path, opts).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('application/json') !== -1) {
        return r.json().then(function (data) {
          if (!r.ok) {
            var err = new Error((data && data.error) || ('Request failed (' + r.status + ')'));
            err.status = r.status;
            err.data = data;
            throw err;
          }
          return data;
        });
      }
      if (!r.ok) throw new Error('Request failed (' + r.status + ')');
      return r;
    });
  }

  function download(path, filename) {
    return request(path, { method: 'GET' }).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          throw new Error((data && data.error) || ('Download failed (' + r.status + ')'));
        });
      }
      var disp = r.headers.get('content-disposition') || '';
      var match = /filename="([^"]+)"/.exec(disp);
      var name = (match && match[1]) || filename || 'download.csv';
      return r.blob().then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      });
    });
  }

  function pageUrl(name) {
    return new URL(name, global.location.href).href;
  }

  global.SphinxApi = {
    api: api,
    apiBase: apiBase,
    request: request,
    download: download,
    hostToken: hostToken,
    setHostToken: setHostToken,
    clearHostToken: clearHostToken,
    pageUrl: pageUrl
  };
})(window);
