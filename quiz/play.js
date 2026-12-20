(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var quiz = null;
  var roomCode = null;
  var myUid = null;
  var myNick = null;
  var playerToken = null;
  var currentMeta = null;
  var hardMode = false;
  var answersTree = {};
  var lastSubmittedQ = null;
  var renderedRound = 0;
  var renderedQ = null;
  var pollTimer = null;
  var myScore = 0;
  var myRank = 0;
  var playerCount = 0;

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }
  function kind(q) { return QuizNormalize.questionKind(q); }

  function tokenKey(code) { return 'sphinx-player-' + code; }

  function loadQuiz(id) {
    if (!roomCode || !playerToken) return Promise.reject(new Error('Join the room first.'));
    return SphinxApi.api('/api/rooms/' + encodeURIComponent(roomCode) + '/quiz', {
      headers: { 'x-player-token': playerToken }
    })
      .then(function (data) {
        if (id && data && data.id && data.id !== id) throw new Error('Quiz file missing: ' + id);
        return data;
      });
  }

  function questionAt(i) {
    if (!quiz || !quiz.questions) return null;
    if (i < 0 || i >= quiz.questions.length) return null;
    return quiz.questions[i];
  }

  function setStatus(kindName, text) {
    var s = $('status');
    s.className = 'notice ' + (kindName || '');
    s.textContent = text;
    show(s);
  }

  function hideInputs() {
    hide($('answer')); hide($('answerLong')); hide($('mcBox')); if ($('hardMcBox')) { hide($('hardMcBox')); $('hardMcBox').innerHTML = ''; } hide($('cloudBox'));
    $('mcBox').innerHTML = '';
    $('cloudBox').innerHTML = '';
  }

  function refreshMyScore() {
    var text = 'Score ' + myScore + (playerCount ? (' · rank ' + myRank + '/' + playerCount) : '');
    ['myScore', 'waitScore', 'endScore', 'reviewScore'].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = text + (myNick ? ' · ' + myNick : '');
    });
  }

  function renderMc(q) {
    var multi = !!q.multi;
    var opts = q.options || [];
    var box = $('mcBox');
    var i, btn;
    box.innerHTML = '';
    for (i = 0; i < opts.length; i++) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tap-option';
      btn.dataset.index = String(i);
      btn.textContent = opts[i];
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function (ev) {
        var el = ev.currentTarget;
        var on = el.getAttribute('aria-pressed') === 'true';
        if (!multi) {
          Array.prototype.forEach.call(box.querySelectorAll('.tap-option'), function (b) {
            b.setAttribute('aria-pressed', 'false');
            b.classList.remove('selected');
          });
          el.setAttribute('aria-pressed', 'true');
          el.classList.add('selected');
        } else {
          el.setAttribute('aria-pressed', on ? 'false' : 'true');
          el.classList.toggle('selected', !on);
        }
      });
      box.appendChild(btn);
    }
    show(box);
  }

  function selectedMc() {
    var btns = $('mcBox').querySelectorAll('.tap-option[aria-pressed="true"]');
    var out = [], i;
    for (i = 0; i < btns.length; i++) out.push(Number(btns[i].dataset.index));
    return out;
  }

  function renderHardMc(q) {
    var box = $('hardMcBox');
    var multi = !!q.multi;
    var ta;
    box.innerHTML = '';
    ta = document.createElement('textarea');
    ta.className = 'hard-entry';
    ta.rows = multi ? 3 : 2;
    ta.autocomplete = 'off';
    ta.autocapitalize = 'words';
    ta.maxLength = 280;
    box.appendChild(ta);
    show(box);
    ta.focus();
  }

  function hardMcEntries(q) {
    var box = $('hardMcBox');
    var ta, raw, hints;
    if (!box) return [];
    ta = box.querySelector('textarea.hard-entry, input.hard-entry');
    if (!ta) return [];
    raw = String(ta.value || '').trim();
    if (!raw) return [];
    hints = QuizNormalize.hardModePhraseHints ? QuizNormalize.hardModePhraseHints(q || {}) : [];
    return QuizNormalize.parseHardModeEntries(raw, hints);
  }

  function renderCloud(q) {
    var n = Math.min(5, Math.max(1, Number(q.max) || 3));
    var box = $('cloudBox'), i, inp;
    box.innerHTML = '';
    for (i = 0; i < n; i++) {
      inp = document.createElement('input');
      inp.type = 'text';
      inp.maxLength = 40;
      inp.autocomplete = 'off';
      box.appendChild(inp);
    }
    show(box);
  }

  function cloudWords() {
    var inputs = $('cloudBox').querySelectorAll('input');
    var out = [], i, t;
    for (i = 0; i < inputs.length; i++) {
      t = String(inputs[i].value || '').trim();
      if (t) out.push(t);
    }
    return out;
  }

  function showAnswerUI(q, qIndex) {
    var k = kind(q);
    var qs = quiz.questions || [];
    var total = QuizNormalize.countableLength ? QuizNormalize.countableLength(qs) : qs.length;
    var disp = QuizNormalize.displayQuestionNumber ? QuizNormalize.displayQuestionNumber(qs, qIndex) : (qIndex + 1);
    hide($('joinPanel'));
    hide($('waitPanel'));
    hide($('endedPanel'));
    hidePlayerReview();
    show($('answerPanel'));
    $('progress').textContent = (disp != null && total)
      ? ('Question ' + disp + ' of ' + total)
      : '';
    $('sectionBadge').textContent = q.section || 'Question';
    $('prompt').textContent = q.prompt;

    if (renderedQ !== qIndex) {
      hideInputs();
      hide($('status'));
      $('submitBtn').disabled = false;
      $('submitBtn').textContent = 'Send answer';
      if (k === 'open') {
        $('typeHint').textContent = 'Open-ended — write briefly.';
        show($('answerLong'));
        $('answerLong').value = '';
        $('answerLong').placeholder = '';
        $('answerLong').focus();
      } else if (k === 'mc') {
        if (hardMode) {
          $('typeHint').textContent = q.multi
            ? 'Name as many as you can — separate with commas or spaces.'
            : 'Type your answer (spelling variants OK).';
          renderHardMc(q);
        } else {
          $('typeHint').textContent = q.multi ? 'Tap all that apply.' : 'Tap one option.';
          renderMc(q);
        }
      } else if (k === 'cloud') {
        $('typeHint').textContent = 'Up to ' + (q.max || 3) + ' words or phrases.';
        renderCloud(q);
      } else {
        $('typeHint').textContent = 'Short answer — spelling variants OK.';
        show($('answer'));
        $('answer').value = '';
        $('answer').placeholder = '';
        $('answer').focus();
      }
      renderedQ = qIndex;
    }
    if (lastSubmittedQ === qIndex || myAnswerFor(qIndex)) {
      lastSubmittedQ = qIndex;
      $('submitBtn').disabled = true;
      setStatus('ok', 'Answer sent. Watch the screen.');
    }
    refreshMyScore();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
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

  function answersForQuestion(qIndex) {
    var map = answersTree[qIndex] || answersTree[String(qIndex)] || {};
    return map || {};
  }

  function myAnswerFor(qIndex) {
    var map = answersForQuestion(qIndex);
    if (!myUid || !map) return null;
    return map[myUid] || map[String(myUid)] || null;
  }

  function describeOwnAnswer(q, ans) {
    var k = kind(q);
    var g, sel, opts, labels, key, parts;
    if (!ans) return { text: '—', mark: 'none' };
    if (k === 'mc') {
      opts = q.options || [];
      if (ans.hardMode && ans.raw && QuizNormalize.gradeHardModeMc) {
        g = QuizNormalize.gradeHardModeMc(ans.raw, q);
        return {
          text: String(ans.raw),
          mark: g.exact ? 'correct' : (g.partial ? 'partial' : 'incorrect')
        };
      }
      sel = ans.choices
        ? QuizNormalize.sortedUniqueNums(ans.choices)
        : QuizNormalize.indicesFromChoiceStr(ans.choiceStr);
      g = QuizNormalize.gradeMc(sel, q.correct || [], !!q.multi);
      labels = sel.map(function (ix) { return opts[ix] != null ? opts[ix] : String(ix); });
      return {
        text: labels.length ? labels.join(', ') : '—',
        mark: g.exact ? 'correct' : (g.partial ? 'partial' : 'incorrect')
      };
    }
    if (k === 'short' || k === 'type') {
      g = QuizNormalize.matchesAccepted(ans.raw || '', q.accepted || []);
      return { text: String(ans.raw || '—'), mark: g.ok ? 'correct' : 'incorrect' };
    }
    if (k === 'cloud') {
      parts = [];
      if (ans.words) {
        for (key in ans.words) {
          if (Object.prototype.hasOwnProperty.call(ans.words, key) && ans.words[key] && ans.words[key].raw) {
            parts.push(ans.words[key].raw);
          }
        }
      }
      if (!parts.length && ans.raw) parts = String(ans.raw).split(/,\s*/);
      return { text: parts.length ? parts.join(' · ') : '—', mark: 'none' };
    }
    if (k === 'open') {
      return { text: String(ans.raw || '—'), mark: 'none' };
    }
    return { text: String(ans.raw || '—'), mark: 'none' };
  }

  function markLabel(mark) {
    if (mark === 'correct') return '<mark class="ok">Correct</mark>';
    if (mark === 'partial') return '<mark class="partial">Partial</mark>';
    if (mark === 'incorrect') return '<mark class="bad">Incorrect</mark>';
    return '<mark class="neutral">No mark</mark>';
  }

  function renderPlayerReview() {
    var list = $('reviewList');
    var qs, i, q, k, html, disp, accepted, opts, cor, j, groups, own, map;
    if (!list || !quiz) return;
    qs = quiz.questions || [];
    html = '';
    for (i = 0; i < qs.length; i++) {
      q = qs[i];
      k = kind(q);
      if (k === 'hardModeGate') continue;
      disp = QuizNormalize.displayQuestionNumber
        ? QuizNormalize.displayQuestionNumber(qs, i)
        : (i + 1);
      own = describeOwnAnswer(q, myAnswerFor(i));
      html += '<article class="review-item">';
      html += '<p class="rq-num">Question ' + disp +
        (q.section ? ' · ' + escapeHtml(q.section) : '') +
        ' · ' + markLabel(own.mark) + '</p>';
      html += '<p class="rq-prompt">' + escapeHtml(q.prompt || '') + '</p>';
      html += '<p class="rq-you"><strong>Your answer:</strong> ' + escapeHtml(own.text) + '</p>';
      if (k === 'short' || k === 'type') {
        accepted = q.accepted || [];
        if (accepted.length) {
          html += '<p class="rq-correct rq-primary">' + escapeHtml(accepted[0]) + '</p>';
          if (accepted.length > 1) {
            html += '<p class="rq-variants">Also accepted: ' + escapeHtml(accepted.slice(1).join(', ')) + '</p>';
          }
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
        map = QuizNormalize.filterCloudRound(answersForQuestion(i), QuizNormalize.cloudRoundFor(currentMeta, i));
        groups = QuizNormalize.groupCloudWords(map) || [];
        if (groups.length) {
          html += '<p class="rq-cloud-list" aria-label="Submitted words">' +
            formatCloudWordList(groups.slice(0, 80)) + '</p>';
        } else {
          html += '<p class="hint">Word cloud — see the screen.</p>';
        }
      }
      if (q.revealNote) {
        html += '<p class="rq-note">' + escapeHtml(q.revealNote) + '</p>';
      }
      html += '</article>';
    }
    list.innerHTML = html || '<p class="hint">No questions to review.</p>';
  }

  function showPlayerReview() {
    hide($('joinPanel'));
    hide($('waitPanel'));
    hide($('answerPanel'));
    hide($('endedPanel'));
    show($('reviewPanel'));
    renderPlayerReview();
    refreshMyScore();
    try { $('reviewPanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
  }

  function hidePlayerReview() {
    if ($('reviewPanel')) hide($('reviewPanel'));
  }

  function showWaiting(msg) {
    hide($('joinPanel'));
    hide($('answerPanel'));
    hide($('endedPanel'));
    hidePlayerReview();
    show($('waitPanel'));
    $('waitText').textContent = msg || 'Waiting for a question…';
    $('waitRoom').textContent = roomCode || '';
    $('waitNick').textContent = myNick || '';
    refreshMyScore();
  }

  function onMeta(meta) {
    var prevHard = hardMode;
    currentMeta = meta;
    hardMode = !!(meta && meta.hardMode);
    if (!meta || meta.ended) {
      hide($('joinPanel'));
      hide($('waitPanel'));
      hide($('answerPanel'));
      hidePlayerReview();
      show($('endedPanel'));
      refreshMyScore();
      return;
    }
    if (meta.review) {
      showPlayerReview();
      return;
    }
    hidePlayerReview();
    var qIndex = Number(meta.currentQ) || 0;
    var q = questionAt(qIndex);
    if (!q) {
      showWaiting('Waiting…');
      return;
    }
    if (QuizNormalize.isHardModeGate && QuizNormalize.isHardModeGate(q)) {
      renderedQ = -1;
      showWaiting('Waiting for a decision…');
      return;
    }
    if (prevHard !== hardMode) renderedQ = -1;
    if (QuizNormalize.questionKind(q) === 'cloud') {
      var round = QuizNormalize.cloudRoundFor(meta, qIndex);
      if (round !== renderedRound) {
        renderedRound = round;
        renderedQ = -1;
        if (lastSubmittedQ === qIndex) lastSubmittedQ = null;
      }
    } else {
      renderedRound = 0;
    }
    showAnswerUI(q, qIndex);
  }

  function applyPlayState(state) {
    myUid = String(state.studentId);
    myNick = state.displayName;
    myScore = state.score || 0;
    myRank = state.rank || 0;
    playerCount = state.playerCount || 0;
    var merged = {};
    var q, uid;
    var src = state.answers && Object.keys(state.answers).length ? state.answers : {};
    for (q in src) {
      if (Object.prototype.hasOwnProperty.call(src, q)) merged[q] = src[q];
    }
    for (q in (state.myAnswers || {})) {
      if (!Object.prototype.hasOwnProperty.call(state.myAnswers, q)) continue;
      if (!merged[q]) merged[q] = {};
      merged[q][String(myUid)] = state.myAnswers[q];
    }
    answersTree = merged;
    var meta = state.meta;
    if (state.quiz) {
      quiz = state.quiz;
      onMeta(meta);
    } else if (!quiz || quiz.id !== state.quizId) {
      loadQuiz(state.quizId).then(function (data) {
        quiz = data;
        onMeta(meta);
      }).catch(function (e) { setStatus('warn', e.message || String(e)); });
    } else {
      onMeta(meta);
    }
    if (currentMeta && currentMeta.review && $('reviewPanel') &&
        !$('reviewPanel').classList.contains('hidden')) {
      renderPlayerReview();
    }
    refreshMyScore();
  }

  function pollPlay() {
    if (!roomCode || !playerToken) return;
    SphinxApi.api('/api/rooms/' + encodeURIComponent(roomCode) + '/play', {
      headers: { 'x-player-token': playerToken }
    })
      .then(applyPlayState)
      .catch(function (err) {
        if (err.status === 410 || err.status === 404) {
          hide($('joinPanel')); hide($('waitPanel')); hide($('answerPanel'));
          hidePlayerReview();
          show($('endedPanel'));
        }
      });
  }

  function listen() {
    if (pollTimer) clearInterval(pollTimer);
    pollPlay();
    pollTimer = setInterval(pollPlay, 700);
  }

  function join() {
    var code = String($('roomInput').value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    var nameRaw = $('nickInput').value;
    var cleaned = QuizNormalize.sanitizeRealName ? QuizNormalize.sanitizeRealName(nameRaw) : String(nameRaw || '').trim();
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      alert('Enter the 4-character room code');
      return;
    }
    if (!cleaned) {
      alert('Enter your full name');
      return;
    }
    roomCode = code;
    $('joinBtn').disabled = true;
    var savedTok = null;
    try { savedTok = localStorage.getItem(tokenKey(code)); } catch (e) {}
    SphinxApi.api('/api/rooms/' + encodeURIComponent(code) + '/join', {
      method: 'POST',
      body: { name: cleaned, playerToken: savedTok }
    }).then(function (joined) {
      playerToken = joined.playerToken;
      myUid = String(joined.studentId);
      myNick = joined.displayName;
      try {
        localStorage.setItem(tokenKey(code), playerToken);
        localStorage.setItem('sphinx-quiz-name', myNick);
      } catch (e) {}
      history.replaceState(null, '', 'play.html?room=' + encodeURIComponent(code));
      showWaiting('Connected. Loading…');
      if (joined.state) applyPlayState(joined.state);
      listen();
    }).catch(function (err) {
      $('joinBtn').disabled = false;
      alert(err.message || String(err));
    });
  }

  function buildPayload(q) {
    var k = kind(q);
    var raw, norm, sel, words, i, wnorm, wordsObj, labels, choiceStr;
    if (k === 'mc') {
      if (hardMode) {
        var entries = hardMcEntries(q);
        if (!entries.length) return { error: 'Type at least one answer.' };
        var mapped = QuizNormalize.mapHardModeAnswer(entries, q);
        raw = mapped.raw || entries.join(', ');
        return {
          kind: 'mc',
          choiceStr: mapped.choiceStr,
          raw: String(raw).slice(0, 280),
          hardMode: true
        };
      }
      sel = selectedMc();
      if (!sel.length) return { error: 'Tap at least one option.' };
      choiceStr = QuizNormalize.choiceStrFromIndices(sel);
      labels = sel.map(function (ix) { return (q.options || [])[ix] || String(ix); });
      raw = labels.join(', ');
      return { kind: 'mc', choiceStr: choiceStr, raw: raw.slice(0, 280), choices: sel };
    }
    if (k === 'cloud') {
      words = cloudWords();
      if (!words.length) return { error: 'Enter at least one word or phrase.' };
      if (words.length > (q.max || 3)) return { error: 'Too many words.' };
      wordsObj = {};
      for (i = 0; i < words.length; i++) {
        if (words[i].length > 40) return { error: 'Keep each word under 40 characters.' };
        wnorm = QuizNormalize.normalizeAnswer(words[i]);
        if (!wnorm) continue;
        wordsObj[i] = { raw: words[i], norm: wnorm };
      }
      if (!Object.keys(wordsObj).length) return { error: 'Words were empty after cleaning.' };
      return { kind: 'cloud', words: wordsObj };
    }
    raw = (k === 'open' ? $('answerLong').value : $('answer').value);
    raw = String(raw || '').trim();
    if (!raw) return { error: 'Type an answer first.' };
    if (raw.length > 280) return { error: 'Keep it under 280 characters.' };
    return { kind: k === 'open' ? 'open' : 'short', raw: raw };
  }

  function submit() {
    if (!roomCode || !currentMeta || !playerToken) return;
    var qIndex = Number(currentMeta.currentQ) || 0;
    var q = questionAt(qIndex);
    if (!q) return;
    var payload = buildPayload(q);
    if (payload.error) { setStatus('warn', payload.error); return; }
    $('submitBtn').disabled = true;
    SphinxApi.api('/api/rooms/' + encodeURIComponent(roomCode) + '/answer', {
      method: 'POST',
      headers: { 'x-player-token': playerToken },
      body: { playerToken: playerToken, payload: payload }
    }).then(function () {
      lastSubmittedQ = qIndex;
      setStatus('ok', 'Answer sent. Watch the screen.');
      $('submitBtn').textContent = 'Sent';
      pollPlay();
    }).catch(function (e) {
      $('submitBtn').disabled = false;
      setStatus('warn', e.message || String(e));
    });
  }

  $('joinBtn').addEventListener('click', join);
  $('roomInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); join(); }
  });
  $('nickInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); $('roomInput').focus(); }
  });
  $('submitBtn').addEventListener('click', submit);
  $('answer').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
  });

  try {
    var savedName = localStorage.getItem('sphinx-quiz-name') || localStorage.getItem('sphinx-quiz-nick');
    if (savedName && $('nickInput') && !$('nickInput').value) {
      $('nickInput').value = savedName;
    }
  } catch (e) {}

  var params = new URLSearchParams(location.search);
  var pre = params.get('room');
  if (pre) $('roomInput').value = pre.toUpperCase();

  if (pre && /^[A-Z0-9]{4}$/.test(pre.toUpperCase())) {
    try {
      var existingTok = localStorage.getItem(tokenKey(pre.toUpperCase()));
      var existingName = localStorage.getItem('sphinx-quiz-name');
      if (existingTok && existingName) {
        $('nickInput').value = existingName;
        join();
      }
    } catch (e) {}
  }
})();
