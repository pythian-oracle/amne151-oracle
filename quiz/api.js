/* Browser helper for Sphinx live / host APIs. */
(function (global) {
  'use strict';

  function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({
      'content-type': 'application/json',
      'x-sphinx-request': '1'
    }, opts.headers || {});
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: opts.body != null ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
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

  global.SphinxApi = { api: api };
})(window);
