(function () {
  'use strict';

  var LS_KEY = 'sphinx-host-v2';
  var $ = function (id) { return document.getElementById(id); };
  var quiz = null;
  var roomCode = null;
  var hostToken = null;
  var currentMeta = null;
  var currentAnswers = null;
  var playersMap = {};
  var answersTree = {};
  var boardCache = [];
  var boardVisible = false;
  var pollTimer = null;
  var LS_LIVE = 'sphinx-host-live-answers';
  var LS_NAMES = 'sphinx-host-show-names';
  var catalog = null;

  function lsGet(key, dflt) {
    try { var v = localStorage.getItem(key); return v == null ? dflt : v; } catch (e) { return dflt; }
  }
  function lsSet(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }
  function liveAnswersOn() { return lsGet(LS_LIVE, '1') === '1'; }
  function showNamesOn() { return lsGet(LS_NAMES, '1') === '1'; }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function showConfigBanner(msg) {
    var b = $('configBanner');
    b.innerHTML = msg;
    show(b);
  }

  function joinUrlFor(code) {
    var u = new URL('play.html', location.href);
    u.searchParams.set('room', code);
    return u.href;
  }

  function hostUrlFor(code) {
    var u = new URL('host.html', location.href);
    u.searchParams.set('room', code);
    u.searchParams.delete('host');
    return u.href;
  }

  function saveSession(code, token, quizId) {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        room: code, hostToken: token, quizId: quizId, at: Date.now()
      }));
    } catch (e) { /* ignore */ }
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    } catch (e) { return null; }
  }

  function renderQr(url) {
    var box = $('qr');
    box.innerHTML = '';
    if (typeof QRCode === 'undefined') {
      box.textContent = 'QR library failed to load. Use the join URL below.';
      return;
    }
    try {
      new QRCode(box, {
        text: url,
        width: 220,
        height: 220,
        colorDark: '#2B2420',
        colorLight: '#FFFFFF',
        correctLevel: QRCode.CorrectLevel.M
      });
    } catch (e) {
      box.textContent = 'Could not draw QR.';
      console.warn(e);
    }
  }

  function questionAt(i) {
    if (!quiz || !quiz.questions) return null;
    if (i < 0 || i >= quiz.questions.length) return null;
    return quiz.questions[i];
  }

  function countAnswers(map) {
    var n = 0, k;
    if (!map) return 0;
    for (k in map) if (Object.prototype.hasOwnProperty.call(map, k) && map[k]) n++;
    return n;
  }

  function openedAtForQuestion(qIndex) {
    var map;
    if (!currentMeta) return null;
    map = currentMeta.openedByQ;
    if (map && map[qIndex] != null) return map[qIndex];
    if (map && map[String(qIndex)] != null) return map[String(qIndex)];
    if (Number(currentMeta.currentQ) === qIndex && currentMeta.questionOpenedAt) {
      return currentMeta.questionOpenedAt;
    }
    return null;
  }

  function displayName(row) {
    if (!showNamesOn()) return 'Student ' + row.rank;
    return row.nick || 'Student';
  }

  function renderLeaderboard(finalPodium) {
    var board = boardCache || [];
    var ol = $('leaderboard');
    var podium = $('podium');
    var panel = $('boardPanel');
    var i, li, top, html;
    show(panel);
    $('boardTitle').textContent = finalPodium ? 'Final podium' : 'Top scorers';
    ol.innerHTML = '';
    top = board.slice(0, finalPodium ? 10 : 5);
    if (!top.length) {
      ol.innerHTML = '<li class="hint">No players yet</li>';
    }
    for (i = 0; i < top.length; i++) {
      li = document.createElement('li');
      li.innerHTML = '<strong>' + escapeHtml(displayName(top[i])) + '</strong> <span class="pts">' + top[i].score + ' pts</span>';
      ol.appendChild(li);
    }
    if (finalPodium) {
      show(podium);
      html = '';
      if (board[1]) html += '<div class="place p2"><span>2</span><b>' + escapeHtml(displayName(board[1])) + '</b>' + board[1].score + '</div>';
      if (board[0]) html += '<div class="place p1"><span>1</span><b>' + escapeHtml(displayName(board[0])) + '</b>' + board[0].score + '</div>';
      if (board[2]) html += '<div class="place p3"><span>3</span><b>' + escapeHtml(displayName(board[2])) + '</b>' + board[2].score + '</div>';
      podium.innerHTML = html || '<p class="hint">No scores yet</p>';
      if ($('reviewFromPodiumBtn')) show($('reviewFromPodiumBtn'));
    } else {
      hide(podium);
      podium.innerHTML = '';
      if ($('reviewFromPodiumBtn')) hide($('reviewFromPodiumBtn'));
    }
  }

  function formatCloudWordList(words) {
    var parts = [], i, w, c, lab;
    for (i = 0; i < (words || []).length; i++) {
      w = words[i];
      if (!w || !w.label) continue;
      c = Number(w.count) || 1;
      lab = escapeHtml(w.label);
      parts.push(c > 1 ? (lab + ' ×' + c) : lab);
    }
    return parts.join(', ');
  }

  function topCloudWordsForQuestion(qIndex, limit) {
    var map = {};
    if (answersTree) {
      map = answersTree[qIndex] || answersTree[String(qIndex)] || {};
    }
    if ((!map || !Object.keys(map).length) && currentAnswers &&
        currentMeta && Number(currentMeta.currentQ) === Number(qIndex)) {
      map = currentAnswers;
    }
    map = QuizNormalize.filterCloudRound(map, QuizNormalize.cloudRoundFor(currentMeta, qIndex));
    var groups = QuizNormalize.groupCloudWords(map) || [];
    return groups.slice(0, limit || 80);
  }

  function questionRoomStats(qIndex, q) {
    var map = (answersTree && answersTree[qIndex]) || {};
    var k = QuizNormalize.questionKind(q || {});
    var answered = 0, correct = 0, partial = 0, uid, ans, g, sel, pct, label;
    if (k === 'cloud') map = QuizNormalize.filterCloudRound(map, QuizNormalize.cloudRoundFor(currentMeta, qIndex));
    for (uid in map) {
      if (!Object.prototype.hasOwnProperty.call(map, uid) || !map[uid]) continue;
      ans = map[uid];
      answered += 1;
      if (k === 'short' || k === 'type') {
        if (QuizNormalize.matchesAccepted(ans.raw || '', (q && q.accepted) || []).ok) correct += 1;
      } else if (k === 'mc') {
        if (ans.hardMode && ans.raw && QuizNormalize.gradeHardModeMc) {
          g = QuizNormalize.gradeHardModeMc(ans.raw, q || {});
        } else {
          sel = ans.choices
            ? QuizNormalize.sortedUniqueNums(ans.choices)
            : QuizNormalize.indicesFromChoiceStr(ans.choiceStr);
          g = QuizNormalize.gradeMc(sel, (q && q.correct) || [], !!(q && q.multi));
        }
        if (g.exact) correct += 1;
        else if (g.partial) partial += 1;
      }
    }
    if (!answered) {
      return { answered: 0, correct: 0, partial: 0, kind: k, label: '—' };
    }
    if (k === 'open' || k === 'cloud') {
      label = answered + (answered === 1 ? ' response' : ' responses');
    } else {
      pct = Math.round((correct / answered) * 100);
      label = correct + '/' + answered + ' correct (' + pct + '%)';
      if (k === 'mc' && q && q.multi && partial > 0) {
        label += '; ' + partial + ' partial';
      }
    }
    return { answered: answered, correct: correct, partial: partial, kind: k, label: label };
  }

  function renderHostReview() {
    var list = $('reviewList');
    var panel = $('reviewPanel');
    var qs, i, q, k, html, accepted, opts, cor, j, words, st, disp;
    if (!list || !quiz) return;
    qs = quiz.questions || [];
    html = '';
    for (i = 0; i < qs.length; i++) {
      q = qs[i];
      k = QuizNormalize.questionKind(q);
      if (k === 'hardModeGate') continue;
      st = questionRoomStats(i, q);
      disp = QuizNormalize.displayQuestionNumber
        ? QuizNormalize.displayQuestionNumber(qs, i)
        : (i + 1);
      html += '<article class="review-item">';
      html += '<p class="rq-num">Question ' + disp + ' · ' + escapeHtml(q.section || k) +
        ' · <span class="rq-stat">' + escapeHtml(st.label) + '</span></p>';
      html += '<p class="rq-prompt">' + escapeHtml(q.prompt || '') + '</p>';
      if (k === 'short' || k === 'type') {
        accepted = q.accepted || [];
        if (accepted.length) {
          html += '<p class="rq-correct rq-primary">' + escapeHtml(accepted[0]) + '</p>';
          if (accepted.length > 1) {
            html += '<p class="rq-variants">Also accepted: ' + escapeHtml(accepted.slice(1).join(', ')) + '</p>';
          }
        } else {
          html += '<p class="hint">No accepted list.</p>';
        }
      } else if (k === 'mc') {
        opts = q.options || [];
        cor = q.correct || [];
        html += '<ul class="rq-opts">';
        for (j = 0; j < opts.length; j++) {
          html += '<li class="' + (cor.indexOf(j) !== -1 ? 'is-correct' : '') + '">' +
            escapeHtml(opts[j]) +
            (cor.indexOf(j) !== -1 ? ' ✓' : '') +
            '</li>';
        }
        html += '</ul>';
      } else if (k === 'open') {
        html += '<p class="rq-correct"><strong>Model answer</strong></p>';
        html += '<p class="rq-primary" style="font-weight:normal">' + escapeHtml(q.modelAnswer || '—') + '</p>';
      } else if (k === 'cloud') {
        if (q.modelAnswer) {
          html += '<p class="rq-correct"><strong>Notes</strong></p>';
          html += '<p>' + escapeHtml(q.modelAnswer) + '</p>';
        }
        words = topCloudWordsForQuestion(i, 80);
        if (words.length) {
          html += '<p class="rq-cloud-list" aria-label="Submitted words">' + formatCloudWordList(words) + '</p>';
        } else {
          html += '<p class="hint">No words submitted.</p>';
        }
      }
      if (q.revealNote) {
        html += '<p class="rq-note">' + escapeHtml(q.revealNote) + '</p>';
      }
      html += '</article>';
    }
    list.innerHTML = html;
    show(panel);
    try { panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
  }

  function hideHostReview() {
    if ($('reviewPanel')) hide($('reviewPanel'));
    if (roomCode) {
      updateMeta({ review: false }).catch(function (e) {
        console.warn('Could not clear review flag', e);
      });
    }
  }

  function onReview() {
    renderHostReview();
    updateMeta({ review: true }).catch(function (e) {
      alert('Could not share review with phones: ' + (e.message || e));
    });
  }

  function renderAnswerWall(container) {
    var entries = [], key, i, html, nick, showNames = showNamesOn();
    show(container);
    container.classList.add('answer-wall');
    for (key in (currentAnswers || {})) {
      if (Object.prototype.hasOwnProperty.call(currentAnswers, key) && currentAnswers[key] && currentAnswers[key].raw) {
        entries.push({ uid: key, ans: currentAnswers[key] });
      }
    }
    entries.sort(function (a, b) { return (b.ans.at || 0) - (a.ans.at || 0); });
    if (!entries.length) {
      container.innerHTML = '<p class="hint">Answers appear as students send them.</p>';
      return;
    }
    html = '';
    for (i = 0; i < entries.length; i++) {
      nick = (playersMap && playersMap[entries[i].uid] && playersMap[entries[i].uid].nick) || '';
      html += '<div class="open-card">' + escapeHtml(entries[i].ans.raw || '') +
        (showNames && nick ? '<span class="wall-name">' + escapeHtml(nick) + '</span>' : '') +
        '</div>';
    }
    container.innerHTML = html;
  }

  function renderResults() {
    var qIndex = currentMeta ? currentMeta.currentQ : 0;
    var q = questionAt(qIndex);
    var bars = $('bars');
    var cloud = $('cloud');
    var openCards = $('openCards');
    var k, groups, max, i, g, pct, row, counts, opts, revealed;
    var shown = currentAnswers || {};
    if (q && QuizNormalize.questionKind(q) === 'cloud') {
      shown = QuizNormalize.filterCloudRound(shown, QuizNormalize.cloudRoundFor(currentMeta, qIndex));
    }
    if ($('newCloudBtn')) {
      if (q && QuizNormalize.questionKind(q) === 'cloud') show($('newCloudBtn')); else hide($('newCloudBtn'));
    }
    $('respCount').textContent = String(countAnswers(shown));
    hide(bars); hide(openCards);
    bars.innerHTML = '';
    openCards.innerHTML = '';
    openCards.classList.remove('answer-wall');
    if (!q) return;
    k = QuizNormalize.questionKind(q);
    revealed = !!(currentMeta && currentMeta.revealed);
    if (k === 'hardModeGate') return;

    if (k !== 'cloud') {
      hide(cloud);
      cloud.innerHTML = '';
    }

    if (k !== 'mc' && k !== 'cloud' && !revealed && !liveAnswersOn()) {
      show(bars);
      bars.innerHTML = '<p class="hint hard-hidden">Students are typing. ' +
        'Answers stay hidden until you reveal.</p>';
    } else if (k === 'mc' && currentMeta && currentMeta.hardMode && !revealed) {
      show(bars);
      bars.innerHTML = '<p class="hint hard-hidden">Hard Mode: students are typing. ' +
        'Choices stay hidden until you reveal.</p>';
    } else if (k === 'mc') {
      show(bars);
      opts = q.options || [];
      counts = QuizNormalize.tallyMc(currentAnswers || {}, opts.length);
      max = counts.reduce(function (m, x) { return Math.max(m, x); }, 1) || 1;
      if (!countAnswers(currentAnswers)) {
        bars.innerHTML = '<p class="hint">Waiting for answers…</p>';
      }
      for (i = 0; i < opts.length; i++) {
        pct = Math.round((counts[i] / max) * 100);
        row = document.createElement('div');
        row.className = 'bar-row' + (revealed && (q.correct || []).indexOf(i) !== -1 ? ' correct' : '');
        row.innerHTML =
          '<div class="name" title="' + escapeHtml(opts[i]) + '">' + escapeHtml(opts[i]) + '</div>' +
          '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
          '<div class="bar-count">' + counts[i] + '</div>';
        bars.appendChild(row);
      }
    } else if (k === 'cloud') {
      show(cloud);
      groups = QuizNormalize.groupCloudWords(shown);
      if (typeof SphinxWordCloud !== 'undefined' && SphinxWordCloud.render) {
        SphinxWordCloud.render(cloud, groups, {
          totalResponses: countAnswers(shown),
          height: 340,
          animate: true
        });
      } else {
        cloud.innerHTML = groups.length
          ? groups.map(function (g) { return '<span>' + escapeHtml(g.label) + '</span>'; }).join(' ')
          : '<span style="color:var(--muted)">Words will gather here…</span>';
      }
    } else if (k === 'open' || ((k === 'short' || k === 'type') && !revealed)) {
      renderAnswerWall(openCards);
    } else {
      show(bars);
      groups = QuizNormalize.groupAnswers(currentAnswers || {}, q.accepted || []);
      max = groups.reduce(function (m, x) { return Math.max(m, x.count); }, 1) || 1;
      if (!groups.length) {
        bars.innerHTML = '<p class="hint">Waiting for answers…</p>';
      }
      for (i = 0; i < groups.length; i++) {
        g = groups[i];
        pct = Math.round((g.count / max) * 100);
        row = document.createElement('div');
        row.className = 'bar-row' + (g.correct && revealed ? ' correct' : '');
        row.innerHTML =
          '<div class="name" title="' + escapeHtml(g.label) + '">' + escapeHtml(g.label) + '</div>' +
          '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
          '<div class="bar-count">' + g.count + '</div>';
        bars.appendChild(row);
      }
    }

    var rb = $('revealBox');
    var stLine, stCur;
    if (revealed && q && k !== 'cloud') {
      show(rb);
      stCur = questionRoomStats(qIndex, q);
      stLine = '<br><span class="rq-stat">' + escapeHtml(stCur.label) + '</span>';
      if (k === 'mc') {
        var labels = (q.correct || []).map(function (ix) { return (q.options || [])[ix]; });
        rb.innerHTML = '<strong>Correct:</strong> ' + escapeHtml(labels.join(', ')) + stLine +
          (q.revealNote ? '<br><span class="hint">' + escapeHtml(q.revealNote) + '</span>' : '');
      } else if (k === 'short' || k === 'type') {
        rb.innerHTML = '<strong>Accepted:</strong> ' + escapeHtml((q.accepted || []).join(', ')) + stLine +
          (q.revealNote ? '<br><span class="hint">' + escapeHtml(q.revealNote) + '</span>' : '');
      } else if (k === 'cloud') {
        rb.innerHTML = (q.modelAnswer ? '<strong>Notes:</strong> ' + escapeHtml(q.modelAnswer) : '<strong>Word cloud</strong> — no single correct answer.') + stLine +
          (q.revealNote ? '<br><span class="hint">' + escapeHtml(q.revealNote) + '</span>' : '');
      } else {
        rb.innerHTML = '<strong>Model answer:</strong> ' + escapeHtml(q.modelAnswer || '') + stLine +
          (q.revealNote ? '<br><span class="hint">' + escapeHtml(q.revealNote) + '</span>' : '');
      }
    } else {
      hide(rb);
      rb.innerHTML = '';
    }
  }

  function isGateQuestion(q) {
    return !!(q && QuizNormalize.isHardModeGate && QuizNormalize.isHardModeGate(q));
  }

  function renderMeta() {
    var qIndex = currentMeta ? Number(currentMeta.currentQ) || 0 : 0;
    var q = questionAt(qIndex);
    var qs = quiz ? quiz.questions : [];
    var total = QuizNormalize.countableLength ? QuizNormalize.countableLength(qs) : (qs ? qs.length : 0);
    var disp = QuizNormalize.displayQuestionNumber ? QuizNormalize.displayQuestionNumber(qs, qIndex) : (qIndex + 1);
    if (isGateQuestion(q)) {
      $('qPos').textContent = '—';
      $('phaseLabel').textContent = 'decision';
      $('sectionBadge').textContent = (q && q.section) || 'Mode';
      $('prompt').textContent = (q && q.prompt) || 'Hard Mode?';
      $('respCount').textContent = '0';
      hide($('bars')); hide($('cloud')); hide($('openCards'));
      $('bars').innerHTML = '';
      $('cloud').innerHTML = '';
      $('openCards').innerHTML = '';
      renderHardModeGate(q);
      return;
    }
    clearHardModeGateUI();
    updateAdvanceLabel(qIndex);
    $('qPos').textContent = total && disp != null ? (disp + '/' + total) : '—';
    $('phaseLabel').textContent = (currentMeta && currentMeta.phase) ? currentMeta.phase : '—';
    if (q) {
      $('sectionBadge').textContent = q.section || 'Question';
      $('prompt').textContent = q.prompt;
    } else {
      $('sectionBadge').textContent = '—';
      $('prompt').textContent = 'No question';
    }
    renderResults();
  }

  function applyHostState(state) {
    quiz = state.quiz;
    currentMeta = state.meta;
    playersMap = state.players || {};
    answersTree = state.answers || {};
    boardCache = state.board || [];
    var qIndex = currentMeta ? Number(currentMeta.currentQ) || 0 : 0;
    currentAnswers = answersTree[qIndex] || answersTree[String(qIndex)] || {};
    if ($('liveMetaHint')) {
      $('liveMetaHint').textContent = (state.sectionName || '') + ' · Week ' + (state.weekNumber || '');
    }
    if (!currentMeta) {
      $('prompt').textContent = 'Room ended or missing.';
      return;
    }
    renderMeta();
    if (boardVisible) {
      var last = quiz && currentMeta.revealed && (qIndex >= quiz.questions.length - 1);
      renderLeaderboard(!!last);
    }
  }

  function pollHost() {
    if (!roomCode) return Promise.resolve();
    return SphinxApi.api('/api/host/sessions/' + encodeURIComponent(roomCode), {
      headers: { 'x-sphinx-room-token': hostToken || '' }
    })
      .then(applyHostState)
      .catch(function (err) {
        if (err.status === 401) location.reload();
      });
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollHost, 700);
    return pollHost();
  }

  function enterLiveUI(code, token) {
    roomCode = code;
    hostToken = token;
    hide($('setup'));
    show($('live'));
    $('roomCodeDisplay').textContent = code;
    $('joinUrl').textContent = joinUrlFor(code);
    renderQr(joinUrlFor(code));
    history.replaceState(null, '', hostUrlFor(code));
  }

  function chooseHardModeGate(enableHard) {
    if (!quiz || !currentMeta) return;
    var qIndex = Number(currentMeta.currentQ) || 0;
    var q = questionAt(qIndex);
    if (!isGateQuestion(q)) return;
    var nextQ = qIndex + 1;
    var now = Date.now();
    var openedByQ = Object.assign({}, currentMeta.openedByQ || {});
    var patch = {
      hardMode: !!enableHard,
      revealed: false,
      phase: 'question'
    };
    if (nextQ < quiz.questions.length) {
      openedByQ[nextQ] = now;
      patch.currentQ = nextQ;
      patch.questionOpenedAt = now;
      patch.openedByQ = openedByQ;
    }
    updateMeta(patch).catch(function (e) {
      alert(e.message || e);
    });
  }

  function renderHardModeGate(q) {
    var box = $('hmGateBox');
    var barsWrap = $('barsWrap');
    var html;
    if (!box) return;
    html = '';
    html += '<div class="hm-gate-actions">';
    html += '<button type="button" class="btn big choice" id="hmGateChooseMc">Multiple Choice</button>';
    html += '<button type="button" class="btn big choice" id="hmGateChooseType">Freeform Entry</button>';
    html += '</div>';
    box.innerHTML = html;
    show(box);
    if (barsWrap) hide(barsWrap);
    hide($('revealBox'));
    if ($('nextBtn')) hide($('nextBtn'));
    $('hmGateChooseMc').onclick = function () { chooseHardModeGate(false); };
    $('hmGateChooseType').onclick = function () { chooseHardModeGate(true); };
  }

  function clearHardModeGateUI() {
    var box = $('hmGateBox');
    var barsWrap = $('barsWrap');
    if (box) { hide(box); box.innerHTML = ''; }
    if (barsWrap) show(barsWrap);
    if ($('nextBtn')) show($('nextBtn'));
  }

  function fillSetup(data) {
    catalog = data;
    var sectionSel = $('sectionSelect');
    var weekSel = $('weekSelect');
    var quizSel = $('quizSelect');
    var i, opt, assigned;
    sectionSel.innerHTML = '';
    (data.sections || []).forEach(function (s) {
      opt = document.createElement('option');
      opt.value = String(s.id);
      opt.textContent = s.name;
      sectionSel.appendChild(opt);
    });
    weekSel.innerHTML = '';
    (data.weeks || []).forEach(function (w) {
      opt = document.createElement('option');
      opt.value = String(w.week_number);
      opt.textContent = w.label;
      weekSel.appendChild(opt);
    });
    function fillQuizzes() {
      quizSel.innerHTML = '';
      (data.quizzes || []).forEach(function (q) {
        opt = document.createElement('option');
        opt.value = q.id;
        opt.textContent = q.title;
        quizSel.appendChild(opt);
      });
      assigned = (data.weekQuizzes || []).filter(function (w) {
        return String(w.week_number) === weekSel.value;
      })[0];
      if (assigned && assigned.quiz_id) quizSel.value = assigned.quiz_id;
    }
    weekSel.onchange = fillQuizzes;
    fillQuizzes();
  }

  function createRoom() {
    var quizId = $('quizSelect').value;
    var sectionId = Number($('sectionSelect').value);
    var weekNumber = Number($('weekSelect').value);
    $('startRoomBtn').disabled = true;
    SphinxApi.api('/api/host/sessions', {
      method: 'POST',
      body: { sectionId: sectionId, weekNumber: weekNumber, quizId: quizId }
    }).then(function (created) {
      saveSession(created.roomCode, created.hostToken, created.quizId);
      enterLiveUI(created.roomCode, created.hostToken);
      return startPolling();
    }).catch(function (err) {
      $('startRoomBtn').disabled = false;
      alert('Could not open room: ' + (err.message || err));
    });
  }

  function updateMeta(patch) {
    if (!roomCode) return Promise.reject(new Error('No room'));
    return SphinxApi.api('/api/host/sessions/' + encodeURIComponent(roomCode) + '/meta', {
      method: 'POST',
      body: { hostToken: hostToken, patch: patch }
    }).then(applyHostState);
  }

  function updateAdvanceLabel(qIndex) {
    var btn = $('nextBtn');
    if (!btn || !quiz) return;
    if (!(currentMeta && currentMeta.revealed)) {
      btn.textContent = 'Reveal correct';
    } else if (qIndex >= quiz.questions.length - 1) {
      btn.textContent = 'Final leaderboard';
    } else {
      btn.textContent = 'Next question';
    }
  }

  function onAdvance() {
    if (!quiz || !currentMeta) return;
    if (isGateQuestion(questionAt(Number(currentMeta.currentQ) || 0))) return;
    if (!currentMeta.revealed) { onReveal(); return; }
    onNext();
  }

  function onNext() {
    if (!quiz || !currentMeta) return;
    if (isGateQuestion(questionAt(Number(currentMeta.currentQ) || 0))) return;
    if ($('reviewPanel') && !$('reviewPanel').classList.contains('hidden')) {
      hide($('reviewPanel'));
    }
    var nextQ = Number(currentMeta.currentQ) + 1;
    if (nextQ >= quiz.questions.length) {
      boardVisible = true;
      renderLeaderboard(true);
      if ($('reviewFromPodiumBtn')) show($('reviewFromPodiumBtn'));
      alert('That was the last question. Open Review answers, then End session when finished.');
      return;
    }
    var now = Date.now();
    var openedByQ = Object.assign({}, currentMeta.openedByQ || {});
    openedByQ[nextQ] = now;
    updateMeta({
      currentQ: nextQ,
      revealed: false,
      phase: 'question',
      questionOpenedAt: now,
      openedByQ: openedByQ,
      review: false
    }).catch(function (e) {
      alert(e.message || e);
    });
  }

  function onReveal() {
    if (isGateQuestion(questionAt(currentMeta ? Number(currentMeta.currentQ) || 0 : 0))) return;
    updateMeta({ revealed: true, phase: 'reveal' }).then(function () {
      var qIndex = currentMeta ? Number(currentMeta.currentQ) : 0;
      var last = quiz && (qIndex >= quiz.questions.length - 1);
      boardVisible = true;
      renderLeaderboard(!!last);
    }).catch(function (e) {
      alert(e.message || e);
    });
  }

  function onNewCloud() {
    if (!quiz || !currentMeta) return;
    var qIndex = Number(currentMeta.currentQ) || 0;
    var q = questionAt(qIndex);
    if (!q || QuizNormalize.questionKind(q) !== 'cloud') return;
    var rounds = Object.assign({}, currentMeta.cloudRounds || {});
    rounds[qIndex] = QuizNormalize.cloudRoundFor(currentMeta, qIndex) + 1;
    updateMeta({ cloudRounds: rounds, revealed: false, phase: 'question' }).catch(function (e) {
      alert(e.message || e);
    });
  }

  function onBoard() {
    boardVisible = true;
    var qIndex = currentMeta ? Number(currentMeta.currentQ) : 0;
    var last = quiz && currentMeta && currentMeta.revealed && (qIndex >= quiz.questions.length - 1);
    renderLeaderboard(!!last);
  }

  function onEnd() {
    if (!confirm('End the session and save attendance and weekly scores? Self-study for this week will unlock.')) return;
    SphinxApi.api('/api/host/sessions/' + encodeURIComponent(roomCode) + '/end', {
      method: 'POST',
      body: { hostToken: hostToken }
    }).then(function () {
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      location.href = 'host.html';
    }).catch(function (e) {
      alert('Could not end session: ' + (e.message || e));
    });
  }

  function resumeIfPossible() {
    var params = new URLSearchParams(location.search);
    var code = (params.get('room') || '').toUpperCase();
    var saved = loadSession();
    var token = saved && saved.hostToken ? saved.hostToken : '';
    if (!code && saved) {
      code = saved.room;
    }
    if (saved && saved.room && code && saved.room !== code) token = '';
    if (!code || !token) return;
    if (params.get('host')) {
      history.replaceState(null, '', hostUrlFor(code));
    }
    hostToken = token;
    SphinxApi.api('/api/host/sessions/' + encodeURIComponent(code), {
      headers: { 'x-sphinx-room-token': token || '' }
    })
      .then(function (state) {
        if (state.meta && state.meta.ended) throw new Error('Room already ended.');
        saveSession(code, token, state.meta.quizId);
        enterLiveUI(code, token);
        applyHostState(state);
        return startPolling();
      })
      .catch(function (err) {
        console.warn(err);
        showConfigBanner('<strong>Could not resume host session:</strong> ' + escapeHtml(err.message || String(err)));
      });
  }

  $('startRoomBtn').addEventListener('click', createRoom);
  $('nextBtn').addEventListener('click', onAdvance);
  if ($('newCloudBtn')) $('newCloudBtn').addEventListener('click', onNewCloud);
  if ($('boardBtn')) $('boardBtn').addEventListener('click', onBoard);
  if ($('reviewBtn')) $('reviewBtn').addEventListener('click', onReview);
  if ($('reviewFromPodiumBtn')) $('reviewFromPodiumBtn').addEventListener('click', onReview);
  if ($('closeReviewBtn')) $('closeReviewBtn').addEventListener('click', hideHostReview);
  $('endBtn').addEventListener('click', onEnd);
  if ($('logoutBtn')) {
    $('logoutBtn').addEventListener('click', function () {
      SphinxApi.api('/api/host/logout', { method: 'POST', body: {} }).catch(function () { /* cookie may already be gone */ }).then(function () {
        SphinxApi.clearHostToken();
        location.href = 'host.html';
      });
    });
  }
  if ($('liveAnswersToggle')) {
    $('liveAnswersToggle').checked = liveAnswersOn();
    $('liveAnswersToggle').addEventListener('change', function () {
      lsSet(LS_LIVE, this.checked ? '1' : '0');
      if (currentMeta) renderResults();
    });
  }
  if ($('showNamesToggle')) {
    $('showNamesToggle').checked = showNamesOn();
    $('showNamesToggle').addEventListener('change', function () {
      lsSet(LS_NAMES, this.checked ? '1' : '0');
      if (currentMeta) renderResults();
      if (boardVisible) renderLeaderboard(false);
    });
  }

  SphinxApi.api('/api/host/me').then(function (me) {
    if (!me.ok) {
      location.href = 'host-login.html?next=' + encodeURIComponent('host.html' + (location.search || ''));
      return;
    }
    return SphinxApi.api('/api/host/catalog').then(function (data) {
      fillSetup(data);
      resumeIfPossible();
    });
  }).catch(function (err) {
    showConfigBanner('<strong>Could not reach the quiz server:</strong> ' + escapeHtml(err.message || String(err)));
    $('startRoomBtn').disabled = true;
  });
})();
