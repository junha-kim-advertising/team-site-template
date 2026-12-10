(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Fixed structure. The nine sections always appear in the menu. Whether a
  // section is open, read only, or closed comes from course.json, which the
  // course admin sync writes. Students cannot edit course.json.
  // ---------------------------------------------------------------------------
  const SECTIONS = [
    { id: 'home', title: 'Home', file: 'home.md' },
    { id: 'decisions', title: 'Decision log', file: 'decisions.md' },
    { id: 'brief', title: 'Creative brief', file: 'brief.md' },
    { id: 'milestones', title: 'Weekly milestones', file: 'milestones.md' },
    { id: 'evidence', title: 'Evidence library', file: 'evidence.md' },
    { id: 'ai-log', title: 'AI use log', file: 'ai-log.md' },
    { id: 'meetings', title: 'Meeting log', file: 'meetings.md' },
    { id: 'feedback', title: 'Feedback', file: null },
    { id: 'pitch', title: 'Pitch room', file: 'deck.md' }
  ];
  const UTILITIES = [
    { id: 'tasks', title: 'Tasks and deadlines' },
    { id: 'activity', title: 'Change history' }
  ];
  const STATUS_WORDS = ['Locked', 'Agreed', 'Draft', 'Proposed', 'Open', 'Done', 'Checked', 'Submitted', 'In progress', 'Revisited', 'Kept', 'Revised', 'Killed'];
  const TASK_LABELS = { upcoming: 'Upcoming', open: 'Open', past_due: 'Past due', closed: 'Closed' };
  const SECTION_LABELS = { open: 'Open', readonly: 'Read only', closed: 'Closed' };

  const contentEl = document.getElementById('content');
  const toolsEl = document.getElementById('page-tools');
  const navEl = document.getElementById('nav');
  const selectionButton = document.getElementById('selection-comment');

  const state = {
    course: null,
    threads: [],
    names: {},
    history: { commits: [], tags: [], files: [] },
    lastSeen: 0,
    pageId: 'home',
    selectionQuote: '',
    selectionAnchor: null
  };

  // ---------- small helpers ----------

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function renderMarkdown(text) {
    return DOMPurify.sanitize(marked.parse(text || ''));
  }

  function slugify(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';
  }

  function fetchJson(path, fallback) {
    return fetch(path, { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : fallback; })
      .catch(function () { return fallback; });
  }

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }

  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
  }

  function timeZone() {
    return (state.course && state.course.course && state.course.course.timezone) || 'America/New_York';
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString('en-US', {
      timeZone: timeZone(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  }

  // Course times are written as "YYYY-MM-DD HH:MM" in the course time zone.
  function describeLocal(value) {
    if (!value) return '';
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/);
    if (!m) return escapeHtml(value);
    const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    if (!m[4]) return escapeHtml(day);
    let hour = Number(m[4]);
    const suffix = hour >= 12 ? 'pm' : 'am';
    hour = hour % 12 === 0 ? 12 : hour % 12;
    return escapeHtml(day + ', ' + hour + ':' + m[5] + ' ' + suffix);
  }

  // ---------- course data ----------

  function repoInfo() {
    const course = state.course || {};
    let owner = course.course && course.course.org;
    let repo = course.team && course.team.repo;
    const host = window.location.hostname;
    if (host.endsWith('.github.io')) {
      owner = owner || host.split('.')[0];
      repo = repo || window.location.pathname.split('/').filter(Boolean)[0];
    }
    return { owner: owner || 'owner', repo: repo || 'repo' };
  }

  function repoUrl() {
    const info = repoInfo();
    return 'https://github.com/' + info.owner + '/' + info.repo;
  }

  function editUrl(file) { return repoUrl() + '/edit/main/' + file; }
  function historyUrl(file) { return repoUrl() + '/commits/main/' + file; }

  // Forms are GitHub issue forms stored in .github/ISSUE_TEMPLATE. A form fills the page for the team.
  const PAGE_FORMS = {
    home: [{ form: 'current.yml', label: 'Update a current decision' }],
    decisions: [{ form: 'decision.yml', label: 'Add a decision' }],
    evidence: [{ form: 'evidence.yml', label: 'Add evidence' }],
    'ai-log': [{ form: 'ai-log.yml', label: 'Add an AI log entry' }],
    meetings: [{ form: 'meeting.yml', label: 'Add meeting notes' }]
  };

  function formUrl(form, prefill) {
    let url = repoUrl() + '/issues/new?template=' + encodeURIComponent(form);
    Object.keys(prefill || {}).forEach(function (key) {
      if (prefill[key]) url += '&' + encodeURIComponent(key) + '=' + encodeURIComponent(prefill[key]);
    });
    return url;
  }

  function formsFor(pageId, file) {
    if (PAGE_FORMS[pageId]) return PAGE_FORMS[pageId].map(function (f) { return { url: formUrl(f.form), label: f.label }; });
    const week = pageId.match(/^week(\d+)$/);
    if (week && !fileExists(file)) {
      const task = taskForFile(file);
      return [{ url: formUrl('milestone.yml', { week: String(Number(week[1])), title: task ? task.title.replace(/^Week \d+\.?\s*/, '') : '' }), label: 'Fill in this milestone with a form' }];
    }
    return [];
  }

  function instructor() {
    return (state.course && state.course.course && state.course.course.instructor) || { username: '', display: 'Instructor' };
  }

  function members() {
    return (state.course && state.course.members) || [];
  }

  function displayName(username) {
    if (!username) return 'Unknown';
    const lower = username.toLowerCase();
    const inst = instructor();
    if (inst.username && inst.username.toLowerCase() === lower) return inst.display || username;
    const chosen = Object.keys(state.names).find(function (k) { return k.toLowerCase() === lower; });
    if (chosen && state.names[chosen]) return state.names[chosen];
    const member = members().find(function (m) { return m.username && m.username.toLowerCase() === lower; });
    return member && member.display ? member.display : username;
  }

  function sectionStatus(sectionId) {
    const list = (state.course && state.course.sections) || [];
    const entry = list.find(function (s) { return s.id === sectionId; });
    return entry ? entry.status : 'open';
  }

  function taskForFile(file) {
    const tasks = (state.course && state.course.tasks) || [];
    return tasks.find(function (t) { return t.file === file; }) || null;
  }

  function sectionForPage(pageId) {
    if (/^week\d+$/.test(pageId) || pageId === 'milestone-template') return 'milestones';
    const match = SECTIONS.find(function (s) { return s.id === pageId; });
    if (match) return match.id;
    const task = taskForFile(pageId + '.md');
    return task ? task.section : null;
  }

  function fileExists(file) {
    const files = state.history.files || [];
    return files.length === 0 || files.indexOf(file) !== -1;
  }

  // A page can be edited when its section is open and, if a task owns the file, the task is open.
  function canEdit(pageId, file) {
    if (pageId === 'milestone-template') return false;
    const sectionId = sectionForPage(pageId);
    if (sectionId && sectionStatus(sectionId) !== 'open') return false;
    const task = taskForFile(file);
    if (task && !task.editable) return false;
    return true;
  }

  // ---------- comment threads ----------

  function threadsFor(pageId) {
    return state.threads.filter(function (t) { return t.anchor && t.anchor.split('#')[0] === pageId; });
  }

  function isNew(iso) {
    return state.lastSeen && iso && Date.parse(iso) > state.lastSeen;
  }

  function threadIsNew(thread) {
    if (isNew(thread.created)) return true;
    return (thread.comments || []).some(function (c) { return isNew(c.created); });
  }

  function mentionLine() {
    const names = members().map(function (m) { return m.username; }).filter(Boolean);
    const inst = instructor().username;
    if (inst) names.push(inst);
    const unique = Array.from(new Set(names));
    return unique.length ? 'cc ' + unique.map(function (u) { return '@' + u; }).join(' ') : '';
  }

  function newThreadUrl(anchor, label, quote) {
    const pageTitle = pageTitleFor(anchor.split('#')[0]);
    const lines = ['<!-- anchor: ' + anchor + ' -->'];
    if (quote) {
      lines.push(quote.split('\n').map(function (l) { return '> ' + l; }).join('\n'));
      lines.push('');
    }
    lines.push('Write your comment here.');
    const mentions = mentionLine();
    if (mentions) { lines.push(''); lines.push(mentions); }
    const title = 'Comment: ' + pageTitle + ' > ' + label;
    return repoUrl() + '/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(lines.join('\n'));
  }

  function threadHtml(thread) {
    const resolved = thread.state === 'closed';
    let html = '<div class="thread' + (resolved ? ' resolved' : '') + '">';
    html += '<div class="thread-head">' +
      (resolved ? '<span class="badge badge-done">Resolved</span>' : '<span class="badge badge-open">Open</span>') +
      (threadIsNew(thread) ? '<span class="badge badge-new">New</span>' : '') +
      '<a class="thread-link" href="' + escapeHtml(thread.url) + '" target="_blank" rel="noopener">Reply, edit, or resolve on GitHub</a></div>';
    html += postHtml(thread.author, thread.created, thread.body, thread.edited);
    (thread.comments || []).forEach(function (c) {
      html += '<div class="reply">' + postHtml(c.author, c.created, c.body, c.edited) + '</div>';
    });
    html += '</div>';
    return html;
  }

  function postHtml(author, created, body, edited) {
    const cleaned = String(body || '').replace(/<!--[\s\S]*?-->/g, '').replace(/^cc( @[\w-]+)+\s*$/gm, '').trim();
    return '<div class="post"><div class="post-meta"><strong>' + escapeHtml(displayName(author)) + '</strong> ' +
      '<span class="muted">' + escapeHtml(formatDateTime(created)) + (edited ? ', edited' : '') + '</span>' +
      (isNew(created) ? ' <span class="badge badge-new">New</span>' : '') + '</div>' +
      '<div class="post-body">' + renderMarkdown(cleaned) + '</div></div>';
  }

  function attachCommentBars(pageId) {
    const threads = threadsFor(pageId);
    const used = {};
    const anchorsOnPage = {};
    contentEl.querySelectorAll('h1, h2, h3').forEach(function (heading) {
      let slug = slugify(heading.textContent);
      if (used[slug]) { used[slug] += 1; slug = slug + '-' + used[slug]; } else { used[slug] = 1; }
      heading.id = slug;
      const anchor = pageId + '#' + slug;
      anchorsOnPage[anchor] = true;
      const here = threads.filter(function (t) { return t.anchor === anchor; });
      const openCount = here.filter(function (t) { return t.state !== 'closed'; }).length;
      const bar = document.createElement('div');
      bar.className = 'comment-bar';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'comment-toggle' + (openCount ? ' has-open' : '');
      toggle.textContent = here.length ? 'Comments (' + openCount + ' open, ' + here.length + ' total)' : 'Comment';
      const add = document.createElement('a');
      add.className = 'comment-add';
      add.href = newThreadUrl(anchor, heading.textContent.trim(), '');
      add.target = '_blank';
      add.rel = 'noopener';
      add.textContent = 'Add a comment here';
      const panel = document.createElement('div');
      panel.className = 'comment-panel';
      panel.hidden = here.length === 0 || openCount === 0;
      panel.innerHTML = here.map(threadHtml).join('');
      toggle.addEventListener('click', function () {
        if (here.length === 0) { window.open(add.href, '_blank', 'noopener'); return; }
        panel.hidden = !panel.hidden;
      });
      bar.appendChild(toggle);
      if (here.length) bar.appendChild(add);
      heading.insertAdjacentElement('afterend', bar);
      bar.insertAdjacentElement('afterend', panel);
      heading.dataset.anchor = anchor;
    });

    const pageAnchor = pageId + '#' + pageId;
    const pageLevel = threads.filter(function (t) { return t.anchor === pageAnchor && !anchorsOnPage[pageAnchor]; });
    if (pageLevel.length) {
      const top = document.createElement('div');
      top.className = 'page-threads';
      top.innerHTML = '<h3>Comments on the whole page</h3>' + pageLevel.map(threadHtml).join('');
      contentEl.insertBefore(top, contentEl.firstChild);
      anchorsOnPage[pageAnchor] = true;
    }

    const orphans = threads.filter(function (t) { return !anchorsOnPage[t.anchor]; });
    if (orphans.length) {
      const box = document.createElement('div');
      box.className = 'orphan-threads';
      box.innerHTML = '<h3>Comments on parts of this page that have since changed</h3>' + orphans.map(threadHtml).join('');
      contentEl.appendChild(box);
    }
  }

  function nearestHeading(node) {
    const headings = Array.prototype.slice.call(contentEl.querySelectorAll('h1, h2, h3'));
    let found = headings[0] || null;
    headings.forEach(function (h) {
      if (h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) found = h;
    });
    return found;
  }

  function setupSelectionComments() {
    document.addEventListener('mouseup', function (event) {
      if (event.target === selectionButton) return;
      window.setTimeout(function () {
        const selection = window.getSelection();
        const text = selection ? selection.toString().trim() : '';
        if (!text || !contentEl.contains(selection.anchorNode) || !contentEl.dataset.commentable) {
          selectionButton.hidden = true;
          return;
        }
        const heading = nearestHeading(selection.anchorNode);
        if (!heading || !heading.dataset.anchor) { selectionButton.hidden = true; return; }
        state.selectionQuote = text.length > 400 ? text.slice(0, 400) + '...' : text;
        state.selectionAnchor = { anchor: heading.dataset.anchor, label: heading.textContent.trim() };
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        selectionButton.style.top = (window.scrollY + rect.bottom + 6) + 'px';
        selectionButton.style.left = (window.scrollX + rect.left) + 'px';
        selectionButton.hidden = false;
      }, 10);
    });
    selectionButton.addEventListener('click', function () {
      if (!state.selectionAnchor) return;
      window.open(newThreadUrl(state.selectionAnchor.anchor, state.selectionAnchor.label, state.selectionQuote), '_blank', 'noopener');
      selectionButton.hidden = true;
    });
  }

  // ---------- page chrome ----------

  function lockIcon() {
    return '<svg class="lock" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 7V5a4 4 0 1 1 8 0v2h.5A1.5 1.5 0 0 1 14 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-5A1.5 1.5 0 0 1 3.5 7H4Zm1.5 0h5V5a2.5 2.5 0 1 0-5 0v2Z"/></svg>';
  }

  function buildNav() {
    const course = state.course || {};
    const team = course.team || {};
    document.getElementById('team-name').textContent = team.name || 'Team site';
    document.getElementById('team-meta').textContent = [team.brand, team.campus, team.semester].filter(Boolean).join(', ');
    document.getElementById('course-title').textContent = (course.course && course.course.title) || 'Agency Project';

    const openThreads = state.threads.filter(function (t) { return t.state !== 'closed'; }).length;
    let html = '<ul>';
    SECTIONS.forEach(function (section, index) {
      const status = sectionStatus(section.id);
      let extra = '';
      if (status === 'closed') extra = '<span class="nav-state" title="Closed">' + lockIcon() + '</span>';
      else if (status === 'readonly') extra = '<span class="nav-state" title="Read only">' + lockIcon() + '</span>';
      if (section.id === 'feedback' && openThreads) extra += '<span class="nav-count">' + openThreads + '</span>';
      html += '<li><a href="#' + section.id + '" data-page="' + section.id + '" class="' + (status === 'closed' ? 'is-closed' : '') + '">' +
        '<span class="nav-num">' + (index + 1) + '</span><span class="nav-label">' + escapeHtml(section.title) + '</span>' + extra + '</a></li>';
    });
    html += '</ul><div class="nav-divider"></div><ul>';
    UTILITIES.forEach(function (u) {
      html += '<li><a href="#' + u.id + '" data-page="' + u.id + '"><span class="nav-num"></span><span class="nav-label">' + escapeHtml(u.title) + '</span></a></li>';
    });
    html += '</ul>';
    navEl.innerHTML = html;
  }

  function markActive(pageId) {
    const navId = sectionForPage(pageId) || pageId;
    navEl.querySelectorAll('a').forEach(function (link) {
      link.classList.toggle('active', link.dataset.page === navId);
    });
  }

  function pageTitleFor(pageId) {
    const section = SECTIONS.concat(UTILITIES).find(function (s) { return s.id === pageId; });
    if (section) return section.title;
    const task = taskForFile(pageId + '.md');
    if (task) return task.title;
    const week = pageId.match(/^week(\d+)$/);
    return week ? 'Week ' + Number(week[1]) : pageId;
  }

  function setTools(html) { toolsEl.innerHTML = html || ''; }

  function fileTools(pageId, file, editable) {
    let html = '';
    if (editable) {
      formsFor(pageId, file).forEach(function (f) {
        html += '<a class="tool-link tool-form" href="' + f.url + '" target="_blank" rel="noopener">' + escapeHtml(f.label) + '</a>';
      });
      html += '<a class="tool-link" href="' + editUrl(file) + '" target="_blank" rel="noopener">Edit the page text directly</a>';
    } else {
      html += '<span class="tool-locked">' + lockIcon() + ' Editing is locked</span>';
    }
    html += '<a class="tool-link" href="' + historyUrl(file) + '" target="_blank" rel="noopener">See who changed this page</a>';
    html += '<a class="tool-link" href="' + newThreadUrl(pageId + '#' + pageId, 'Whole page', '') + '" target="_blank" rel="noopener">Comment on the whole page</a>';
    html += '<span class="tool-note">Select any text on the page to comment on that exact passage.' +
      (editable ? ' Fill in a form and click Create. The page updates in about a minute, and you get a reply on the form.' : '') + '</span>';
    setTools(html);
  }

  // Puts the page's form buttons right under its title.
  function addTopForms(pageId, file) {
    const forms = formsFor(pageId, file);
    const title = contentEl.querySelector('h1');
    if (!forms.length || !title) return;
    const bar = document.createElement('div');
    bar.className = 'page-actions';
    bar.innerHTML = forms.map(function (f) {
      return '<a class="tool-link tool-form" href="' + f.url + '" target="_blank" rel="noopener">' + escapeHtml(f.label) + '</a>';
    }).join('');
    const after = title.nextElementSibling && title.nextElementSibling.classList.contains('comment-bar') ? title.nextElementSibling : title;
    after.parentNode.insertBefore(bar, after.nextSibling);
  }

  // Adds an Update link to each row of the decision log, so a decision can be changed through the form.
  function addDecisionLinks() {
    contentEl.querySelectorAll('table').forEach(function (table) {
      const headers = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim().toLowerCase(); });
      if (headers[0] !== 'id' || headers.indexOf('what we chose') === -1) return;
      table.querySelectorAll('tbody tr').forEach(function (row) {
        const cells = row.children;
        const id = cells[0].textContent.trim();
        if (!/^D\d+$/.test(id)) return;
        const value = function (name) { const i = headers.indexOf(name); return i >= 0 && cells[i] ? cells[i].innerText.trim() : ''; };
        const link = document.createElement('a');
        link.className = 'row-edit';
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Update';
        link.href = formUrl('decision.yml', { decision_id: id, week: value('week'), before: value('what we thought before'), changed: value('what changed it'), chose: value('what we chose'), cost: value('what it cost') });
        cells[0].appendChild(document.createElement('br'));
        cells[0].appendChild(link);
      });
    });
  }

  function statusBanner(status, task) {
    if (status === 'readonly') return '<div class="banner banner-locked">' + lockIcon() + ' Read only. Your instructor has locked this section.</div>';
    if (task && !task.editable) {
      const label = TASK_LABELS[task.status] || task.status;
      const when = task.status === 'upcoming' ? ' It opens ' + describeLocal(task.opens) + '.' : '';
      return '<div class="banner banner-locked">' + lockIcon() + ' This task is ' + escapeHtml(label.toLowerCase()) + '.' + when + '</div>';
    }
    if (task && task.due) return '<div class="banner banner-task">Task due ' + describeLocal(task.due) + '.' + (task.instructions ? ' ' + escapeHtml(task.instructions) : '') + '</div>';
    return '';
  }

  function closedView(sectionId) {
    const title = pageTitleFor(sectionId);
    contentEl.innerHTML = '<h1>' + escapeHtml(title) + '</h1><div class="closed-card">' + lockIcon() +
      '<p><strong>This section is closed for now.</strong></p><p>Your instructor will open it when the class reaches it. You can see it in the menu so you know it is coming.</p></div>';
    delete contentEl.dataset.commentable;
    setTools('');
  }

  // ---------- table badges and links ----------

  function enhance(root) {
    root.querySelectorAll('a[href]').forEach(function (link) {
      const href = link.getAttribute('href');
      const local = href.match(/^(?:\.\/)?([a-z0-9-]+)\.md(#[a-z0-9-]+)?$/i);
      if (local) link.setAttribute('href', '#' + local[1].toLowerCase() + (local[2] ? '/' + local[2].slice(1) : ''));
      else if (/^https?:\/\//i.test(href)) { link.setAttribute('target', '_blank'); link.setAttribute('rel', 'noopener'); }
    });

    const statusCells = [];
    root.querySelectorAll('table').forEach(function (table) {
      const headers = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim().toLowerCase(); });
      table.querySelectorAll('tbody tr').forEach(function (row) {
        const cells = row.children;
        Array.prototype.forEach.call(cells, function (cell, i) {
          if (headers[i] === 'status' || headers[i] === 'decision') statusCells.push(cell);
          if (headers[i] === 'proposed by' || headers[i] === 'lead' || headers[i] === 'added by' || headers[i] === 'who') cell.dataset.person = '1';
        });
        if (cells.length === 2 && cells[0].textContent.trim().toLowerCase() === 'status') statusCells.push(cells[1]);
      });
    });
    statusCells.forEach(function (cell) {
      if (cell.children.length > 0) return;
      const text = cell.textContent.trim();
      const word = STATUS_WORDS.find(function (w) { return text === w || text.indexOf(w + ',') === 0 || text.indexOf(w + ' ') === 0; });
      if (!word) return;
      const badge = document.createElement('span');
      badge.className = 'badge badge-' + word.toLowerCase().replace(/\s+/g, '-');
      badge.textContent = word;
      const rest = text.slice(word.length).replace(/^,\s*/, ' ');
      cell.textContent = '';
      cell.appendChild(badge);
      if (rest.trim()) cell.appendChild(document.createTextNode(rest));
    });

    // Names typed as @username in tables or text are shown with the person's display name.
    root.querySelectorAll('td, p, li').forEach(function (el) {
      if (el.children.length) return;
      if (!/@[A-Za-z0-9-]+/.test(el.textContent)) return;
      el.innerHTML = escapeHtml(el.textContent).replace(/@([A-Za-z0-9-]+)/g, function (m, user) {
        const name = displayName(user);
        return name === user ? m : '<span class="person" title="@' + user + '">' + escapeHtml(name) + '</span>';
      });
    });

    root.querySelectorAll('table').forEach(function (table) {
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  // ---------- page renderers ----------

  function renderFilePage(pageId, scrollTo) {
    const file = pageId + '.md';
    const sectionId = sectionForPage(pageId);
    const status = sectionId ? sectionStatus(sectionId) : 'open';
    if (status === 'closed') { closedView(sectionId); return Promise.resolve(); }
    const task = taskForFile(file);
    const editable = canEdit(pageId, file);

    if (!fileExists(file)) {
      return startPageView(pageId, file, task, editable);
    }
    return fetch(file, { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('missing'); return r.text(); })
      .then(function (text) {
        let prefix = statusBanner(status, task);
        if (pageId === 'home') prefix += homePanel();
        contentEl.innerHTML = prefix + renderMarkdown(text);
        enhance(contentEl);
        if (pageId === 'decisions' && editable) addDecisionLinks();
        if (editable) addTopForms(pageId, file);
        contentEl.dataset.commentable = '1';
        attachCommentBars(pageId);
        document.title = pageTitleFor(pageId) + ' | ' + ((state.course && state.course.team && state.course.team.name) || 'Team site');
        fileTools(pageId, file, editable);
        if (scrollTo) {
          const target = document.getElementById(scrollTo);
          if (target) target.scrollIntoView();
        }
      })
      .catch(function () { return startPageView(pageId, file, task, editable); });
  }

  function startPageView(pageId, file, task, editable) {
    return fetch('milestone-template.md', { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.text() : '# ' + pageTitleFor(pageId) + '\n'; })
      .catch(function () { return '# ' + pageTitleFor(pageId) + '\n'; })
      .then(function (template) {
        const title = task ? task.title : pageTitleFor(pageId);
        const filled = template.replace(/^# .*$/m, '# ' + title);
        const startUrl = repoUrl() + '/new/main?filename=' + encodeURIComponent(file) + '&value=' + encodeURIComponent(filled);
        contentEl.innerHTML = '<h1>' + escapeHtml(title) + '</h1>' + statusBanner(sectionStatus(sectionForPage(pageId) || 'milestones'), task) +
          '<p>This page has not been started yet.</p>' +
          (editable ? '<p>' + formsFor(pageId, file).map(function (f) { return '<a class="button primary" href="' + f.url + '" target="_blank" rel="noopener">' + escapeHtml(f.label) + '</a> '; }).join('') +
            '<a class="button" href="' + startUrl + '" target="_blank" rel="noopener">Write the page directly</a></p>' +
            '<p class="muted">The form asks for each part of the milestone. Click Create when done, and the page appears here in about a minute.</p>'
            : '<p class="muted">It can be started once the task opens.</p>');
        delete contentEl.dataset.commentable;
        setTools('');
      });
  }

  function homePanel() {
    const tasks = ((state.course && state.course.tasks) || []).filter(function (t) { return t.status === 'open' || t.status === 'past_due'; });
    const upcoming = ((state.course && state.course.tasks) || []).filter(function (t) { return t.status === 'upcoming'; }).slice(0, 2);
    const openThreads = state.threads.filter(function (t) { return t.state !== 'closed'; });
    const newThreads = state.threads.filter(threadIsNew);
    let html = '<div class="home-panels"><div class="panel"><h4>Open tasks</h4>';
    if (!tasks.length) html += '<p class="muted">No task is open right now.</p>';
    tasks.forEach(function (t) {
      html += '<p><a href="#' + escapeHtml(t.file.replace(/\.md$/, '')) + '">' + escapeHtml(t.title) + '</a><br><span class="muted">Due ' + describeLocal(t.due) + '</span></p>';
    });
    upcoming.forEach(function (t) {
      html += '<p class="muted">Next: ' + escapeHtml(t.title) + ', opens ' + describeLocal(t.opens) + '</p>';
    });
    html += '</div><div class="panel"><h4>Comments</h4><p><a href="#feedback">' + openThreads.length + ' open</a>' +
      (newThreads.length ? ', <strong>' + newThreads.length + ' with new activity</strong>' : '') + '</p>' +
      '<p class="muted">You get a GitHub email when a comment mentions you.</p></div>' +
      '<div class="panel"><h4>Your name on this site</h4><p><a href="' + formUrl('name.yml') + '" target="_blank" rel="noopener">Choose the name shown for you</a></p>' +
      '<p class="muted">Until you choose, the site shows your GitHub username.</p></div></div>';
    return html;
  }

  function renderFeedback() {
    const status = sectionStatus('feedback');
    if (status === 'closed') { closedView('feedback'); return; }
    document.title = 'Feedback';
    const filter = storageGet('feedback-filter') || 'open';
    const list = state.threads.filter(function (t) {
      if (filter === 'open') return t.state !== 'closed';
      if (filter === 'resolved') return t.state === 'closed';
      return true;
    });
    let html = '<h1>Feedback</h1><p>Every comment thread on this site, from the instructor and from the team. Threads are resolved on GitHub once the point is addressed.</p>' +
      '<div class="filter-row">' + ['open', 'resolved', 'all'].map(function (f) {
        return '<button type="button" class="filter' + (f === filter ? ' active' : '') + '" data-filter="' + f + '">' + f.charAt(0).toUpperCase() + f.slice(1) + '</button>';
      }).join('') + '</div>';
    if (!list.length) html += '<p class="muted">No threads to show.</p>';
    const groups = {};
    list.forEach(function (t) {
      const page = t.anchor ? t.anchor.split('#')[0] : 'general';
      (groups[page] = groups[page] || []).push(t);
    });
    Object.keys(groups).forEach(function (page) {
      html += '<h2>' + escapeHtml(page === 'general' ? 'General' : pageTitleFor(page)) + '</h2>';
      groups[page].forEach(function (t) {
        const parts = t.anchor ? t.anchor.split('#') : [];
        const jump = parts.length === 2 ? '<a class="jump" href="#' + parts[0] + '/' + parts[1] + '">Go to this part of the page</a>' : '';
        html += '<div class="thread-title">' + escapeHtml(t.title.replace(/^Comment: /, '')) + ' ' + jump + '</div>' + threadHtml(t);
      });
    });
    contentEl.innerHTML = html;
    delete contentEl.dataset.commentable;
    contentEl.querySelectorAll('.filter').forEach(function (b) {
      b.addEventListener('click', function () { storageSet('feedback-filter', b.dataset.filter); renderFeedback(); });
    });
    setTools('<a class="tool-link" href="' + repoUrl() + '/issues" target="_blank" rel="noopener">All threads on GitHub</a>' +
      '<a class="tool-link" href="' + newThreadUrl('general#general', 'General', '') + '" target="_blank" rel="noopener">Start a general thread</a>');
  }

  function renderTasks() {
    document.title = 'Tasks and deadlines';
    const tasks = (state.course && state.course.tasks) || [];
    const tags = {};
    (state.history.tags || []).forEach(function (t) { tags[t.name] = t; });
    let html = '<h1>Tasks and deadlines</h1><p>Times are Eastern. When a deadline passes, a frozen copy of the whole site is saved and used for grading. ' +
      'Edits made after a deadline stay visible in the change history with their time.</p>';
    if (!tasks.length) html += '<p class="muted">No tasks have been posted yet.</p>';
    else {
      html += '<div class="table-wrap"><table><thead><tr><th>Task</th><th>Section</th><th>Opens</th><th>Due</th><th>Status</th><th>Frozen copy</th></tr></thead><tbody>';
      tasks.forEach(function (t) {
        const page = t.file ? t.file.replace(/\.md$/, '') : '';
        const tag = tags['snapshot-' + t.id];
        const label = TASK_LABELS[t.status] || t.status;
        const badgeClass = { upcoming: 'proposed', open: 'agreed', past_due: 'draft', closed: 'locked' }[t.status] || 'open';
        html += '<tr><td>' + (page ? '<a href="#' + escapeHtml(page) + '">' + escapeHtml(t.title) + '</a>' : escapeHtml(t.title)) +
          (t.instructions ? '<div class="muted small">' + escapeHtml(t.instructions) + '</div>' : '') + '</td>' +
          '<td>' + escapeHtml(pageTitleFor(t.section)) + '</td><td>' + describeLocal(t.opens) + '</td><td>' + describeLocal(t.due) + '</td>' +
          '<td><span class="badge badge-' + badgeClass + '">' + escapeHtml(label) + '</span></td>' +
          '<td>' + (tag ? '<a href="' + repoUrl() + '/tree/' + encodeURIComponent(tag.name) + '" target="_blank" rel="noopener">View</a>' : '<span class="muted">Not yet</span>') + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    contentEl.innerHTML = html;
    delete contentEl.dataset.commentable;
    setTools('');
  }

  function isSync(commit) { return /\(sync\)$/.test(commit.message || ''); }

  function renderActivity() {
    document.title = 'Change history';
    const showSync = storageGet('show-sync') === '1';
    const all = state.history.commits || [];
    const commits = all.filter(function (c) { return showSync || !isSync(c); });
    const hidden = all.length - commits.length;
    let html = '<h1>Change history</h1><p>Every saved change, with who made it and when. Open a change to see exactly which lines were added or removed. ' +
      'Nothing here can be erased, and any earlier version of a page can be restored.</p>' +
      '<label class="muted"><input type="checkbox" id="show-sync"' + (showSync ? ' checked' : '') + '> Show changes made by the course sync (locks, tasks, site updates)' +
      (hidden ? ', ' + hidden + ' hidden' : '') + '</label>';
    if (!commits.length) html += '<p class="muted">No changes recorded yet.</p>';
    else {
      html += '<div class="table-wrap"><table><thead><tr><th>When (Eastern)</th><th>Who</th><th>What changed</th><th>Pages</th></tr></thead><tbody>';
      commits.forEach(function (c) {
        const pages = (c.files || []).filter(function (f) { return /\.md$/.test(f); }).map(function (f) {
          const id = f.replace(/\.md$/, '');
          return '<a href="#' + escapeHtml(id) + '">' + escapeHtml(pageTitleFor(id)) + '</a>';
        }).join(', ');
        html += '<tr><td class="nowrap">' + escapeHtml(formatDateTime(c.date)) + '</td><td>' + escapeHtml(isSync(c) ? 'Course sync' : displayName(c.login || c.name)) + '</td>' +
          '<td><a href="' + repoUrl() + '/commit/' + escapeHtml(c.sha) + '" target="_blank" rel="noopener">' + escapeHtml(c.message) + '</a></td><td>' + pages + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    contentEl.innerHTML = html;
    delete contentEl.dataset.commentable;
    document.getElementById('show-sync').addEventListener('change', function (e) { storageSet('show-sync', e.target.checked ? '1' : '0'); renderActivity(); });
    setTools('<a class="tool-link" href="' + repoUrl() + '/commits/main" target="_blank" rel="noopener">Full history on GitHub</a>');
  }

  function renderPitch() {
    const status = sectionStatus('pitch');
    if (status === 'closed') { closedView('pitch'); return Promise.resolve(); }
    document.title = 'Pitch room';
    const version = Date.now();
    const editable = canEdit('pitch', 'deck.md');
    contentEl.innerHTML = '<h1>Pitch room</h1>' + statusBanner(status, taskForFile('deck.md')) +
      '<p>The final deck lives in this site, so the team presents from here on the classroom computer. No laptop handoff.</p>' +
      '<div class="button-row"><a class="button primary" href="present.html?v=' + version + '" target="_blank" rel="noopener">Present the deck</a></div>' +
      '<div class="slide-frame"><iframe src="present.html?embedded=true&amp;v=' + version + '" title="Slide preview"></iframe></div>' +
      '<h2>While presenting</h2><ul><li>Arrow keys move between slides.</li><li>F switches to full screen. Esc leaves it.</li>' +
      '<li>S opens speaker notes in a second window. Use notes for timing cues only, since the course allows no script.</li></ul>' +
      '<h2>How slides are written</h2><p>Each slide is a short block of text in <code>deck.md</code>. A line with three dashes starts a new slide. ' +
      'Upload images to the repository and link them by file name. Speaker notes go under a line that starts with Note:.</p>';
    enhance(contentEl);
    contentEl.dataset.commentable = '1';
    attachCommentBars('pitch');
    fileTools('pitch', 'deck.md', editable);
    return Promise.resolve();
  }

  // ---------- router ----------

  function parseHash() {
    const raw = decodeURIComponent(window.location.hash.replace(/^#\/?/, ''));
    const parts = raw.split('/');
    const page = /^[a-z0-9-]+$/.test(parts[0]) ? parts[0] : 'home';
    return { page: page, scrollTo: parts[1] || '' };
  }

  function render() {
    const route = parseHash();
    state.pageId = route.page;
    selectionButton.hidden = true;
    markActive(route.page);
    window.scrollTo(0, 0);
    if (route.page === 'feedback') return renderFeedback();
    if (route.page === 'tasks') return renderTasks();
    if (route.page === 'activity') return renderActivity();
    if (route.page === 'pitch') return renderPitch();
    return renderFilePage(route.page, route.scrollTo);
  }

  function start() {
    const seenKey = 'last-seen:' + window.location.pathname;
    state.lastSeen = Number(storageGet(seenKey) || 0);
    Promise.all([
      fetchJson('course.json', {}),
      fetchJson('comments.json', { threads: [] }),
      fetchJson('history.json', { commits: [], tags: [], files: [] })
    ]).then(function (results) {
      state.course = results[0] || {};
      state.threads = (results[1] && results[1].threads) || [];
      state.names = (results[1] && results[1].names) || {};
      state.history = results[2] || { commits: [], tags: [], files: [] };
      buildNav();
      setupSelectionComments();
      window.addEventListener('hashchange', render);
      render();
      storageSet(seenKey, String(Date.now()));
    });
  }

  start();
})();
