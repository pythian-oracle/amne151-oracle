(function () {
  'use strict';

  var currentSection = 'all';
  var catalog = null;

  function $(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function renderTabs(sections) {
    var box = $('sectionTabs');
    var html = '<button type="button" class="btn' + (currentSection === 'all' ? ' primary' : '') + '" data-section="all">All sections</button>';
    (sections || []).forEach(function (s) {
      html += '<button type="button" class="btn' + (String(currentSection) === String(s.id) ? ' primary' : '') +
        '" data-section="' + s.id + '">' + escapeHtml(s.name) + '</button>';
    });
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (btn) {
      btn.addEventListener('click', function () {
        currentSection = btn.getAttribute('data-section');
        loadScorebook();
        renderTabs(sections);
      });
    });
  }

  function renderRename(sections) {
    var box = $('renameBox');
    var html = '';
    (sections || []).forEach(function (s) {
      html += '<label>Rename ' + escapeHtml(s.name) +
        ' <input type="text" data-section="' + s.id + '" value="' + escapeHtml(s.name) + '" maxlength="40"></label>';
    });
    html += '<button type="button" class="btn" id="saveNamesBtn">Save section names</button>';
    box.innerHTML = html;
    $('saveNamesBtn').onclick = function () {
      var inputs = box.querySelectorAll('input[data-section]');
      var chain = Promise.resolve();
      Array.prototype.forEach.call(inputs, function (inp) {
        chain = chain.then(function () {
          return SphinxApi.api('/api/host/sections/' + inp.getAttribute('data-section'), {
            method: 'POST',
            body: { name: inp.value }
          });
        });
      });
      chain.then(loadAll).catch(function (e) { alert(e.message || e); });
    };
  }

  function renderTable(data) {
    var table = $('scoreTable');
    var thead = table.querySelector('thead');
    var tbody = table.querySelector('tbody');
    var head = '<tr><th>Section</th><th>Student</th>';
    var w, i, row, cell, html;
    for (w = 1; w <= 12; w++) head += '<th>W' + w + '</th>';
    head += '<th>Attended</th><th>Total</th></tr>';
    thead.innerHTML = head;
    html = '';
    (data.rows || []).forEach(function (row) {
      html += '<tr><td>' + escapeHtml(row.sectionName) + '</td><td>' + escapeHtml(row.name) + '</td>';
      for (w = 1; w <= 12; w++) {
        cell = row.weeks[w] || row.weeks[String(w)] || {};
        html += '<td>' + (cell.attended ? ('P · ' + (cell.score == null ? 0 : cell.score)) : '—') + '</td>';
      }
      html += '<td>' + row.attendedCount + '</td><td>' + row.total + '</td></tr>';
    });
    tbody.innerHTML = html;
    $('scoreEmpty').hidden = !!(data.rows && data.rows.length);
  }

  function renderWeekAdmin() {
    var box = $('weekAdmin');
    if (!catalog) return;
    var html = '<table class="scorebook week-admin"><thead><tr><th>Week</th><th>Quiz</th><th>Self-study</th></tr></thead><tbody>';
    (catalog.weeks || []).forEach(function (w) {
      var assigned = (catalog.weekQuizzes || []).filter(function (x) { return Number(x.week_number) === Number(w.week_number); })[0];
      html += '<tr><td>' + escapeHtml(w.label) + '</td><td><select data-week="' + w.week_number + '">';
      html += '<option value="">—</option>';
      (catalog.quizzes || []).forEach(function (q) {
        html += '<option value="' + escapeHtml(q.id) + '"' +
          (assigned && assigned.quiz_id === q.id ? ' selected' : '') + '>' +
          escapeHtml(q.title) + '</option>';
      });
      html += '</select></td><td class="unlock-cell">';
      (catalog.sections || []).forEach(function (s) {
        var unlocked = (catalog.unlocks || []).some(function (u) {
          return Number(u.section_id) === Number(s.id) &&
            Number(u.week_number) === Number(w.week_number) &&
            u.unlocked &&
            (!assigned || u.quiz_id === assigned.quiz_id);
        });
        html += '<label><input type="checkbox" data-unlock-section="' + s.id +
          '" data-unlock-week="' + w.week_number + '"' + (unlocked ? ' checked' : '') + '> ' +
          escapeHtml(s.name) + '</label> ';
      });
      html += '</td></tr>';
    });
    html += '</tbody></table>';
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('select[data-week]'), function (sel) {
      sel.addEventListener('change', function () {
        SphinxApi.api('/api/host/weeks/' + sel.getAttribute('data-week'), {
          method: 'POST',
          body: { quizId: sel.value || null }
        }).then(loadAll).catch(function (e) { alert(e.message || e); });
      });
    });
    Array.prototype.forEach.call(box.querySelectorAll('input[data-unlock-section]'), function (inp) {
      inp.addEventListener('change', function () {
        var week = inp.getAttribute('data-unlock-week');
        var sel = box.querySelector('select[data-week="' + week + '"]');
        var quizId = sel && sel.value;
        if (!quizId) {
          alert('Assign a quiz to this week first.');
          inp.checked = !inp.checked;
          return;
        }
        SphinxApi.api('/api/host/self-study', {
          method: 'POST',
          body: {
            sectionId: Number(inp.getAttribute('data-unlock-section')),
            weekNumber: Number(week),
            quizId: quizId,
            unlocked: inp.checked
          }
        }).then(loadAll).catch(function (e) { alert(e.message || e); });
      });
    });
  }

  function loadScorebook() {
    return SphinxApi.api('/api/host/scorebook?section=' + encodeURIComponent(currentSection))
      .then(function (data) {
        renderTabs(data.sections);
        renderRename(data.sections);
        renderTable(data);
      });
  }

  function loadAll() {
    return SphinxApi.api('/api/host/catalog').then(function (data) {
      catalog = data;
      renderWeekAdmin();
      return loadScorebook();
    });
  }

  $('csvBtn').addEventListener('click', function () {
    SphinxApi.download(
      '/api/host/scorebook.csv?section=' + encodeURIComponent(currentSection),
      'amne151-scorebook.csv'
    ).catch(function (e) { alert(e.message || e); });
  });

  SphinxApi.api('/api/host/me').then(function (me) {
    if (!me.ok) {
      location.href = 'host-login.html?next=' + encodeURIComponent('scorebook.html');
      return;
    }
    return loadAll();
  }).catch(function (e) {
    alert(e.message || e);
  });
})();
