#!/usr/bin/env python3
"""Applies a submitted form (a GitHub issue made from a form in .github/ISSUE_TEMPLATE) to the team site.

Run by .github/workflows/forms.yml. The change is committed in the student's name, then saved through a
pull request, so a locked page still needs the instructor's approval. The student gets a reply on the form.
"""
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = os.environ.get('REPO', '')
TOKEN = os.environ.get('GH_TOKEN', '')
API = 'https://api.github.com/repos/' + REPO

KINDS = {
    '[My name]': 'name',
    '[Decision]': 'decision',
    '[Evidence]': 'evidence',
    '[AI log]': 'ai-log',
    '[Meeting]': 'meeting',
    '[Current decision]': 'current',
    '[Milestone]': 'milestone',
}

LABELS = {
    'Name to show': 'display_name',
    'Decision ID to update': 'decision_id', 'Week': 'week', 'Area': 'area', 'What we thought before': 'before',
    'What changed it': 'changed', 'What we chose': 'chose', 'What it cost': 'cost', 'Status': 'status',
    'Source': 'source', 'Link': 'link', 'Date examined': 'examined', 'What it shows': 'shows', 'Supports': 'supports',
    'Artifact': 'artifact', 'Tool': 'tool', 'Mode': 'mode', 'What we asked for': 'asked', 'What we kept': 'kept',
    'What we rejected, and why': 'rejected',
    'Meeting': 'when', 'Attended': 'attended', 'Led by': 'led_by', 'Decided': 'decided', 'Tasks': 'tasks',
    'Decision': 'area', 'Current version': 'current', 'Last changed': 'week',
    'Week number': 'week', 'Milestone title': 'title', 'Lead': 'lead', 'Deliverable': 'deliverable', 'AI mode': 'mode',
    'What we produced': 'produced', 'Pivot line': 'pivot', 'Decisions made this week': 'decisions',
    'Open questions': 'questions', 'AI use log for this milestone': 'ai_rows',
}


class FormError(Exception):
    pass


# ---------------------------------------------------------------------------
# GitHub calls
# ---------------------------------------------------------------------------

def api(method, path, body=None, allow=()):
    url = path if path.startswith('http') else API + path
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header('Authorization', 'Bearer ' + TOKEN)
    req.add_header('Accept', 'application/vnd.github+json')
    req.add_header('X-GitHub-Api-Version', '2022-11-28')
    if data is not None:
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=60) as response:
            raw = response.read()
            return response.status, (json.loads(raw.decode('utf-8')) if raw else None)
    except urllib.error.HTTPError as error:
        detail = error.read().decode('utf-8', errors='replace')
        if error.code in allow:
            return error.code, detail
        raise RuntimeError(method + ' ' + path + ' failed with ' + str(error.code) + ': ' + detail[:300])


def reply(number, text, close=False):
    api('POST', '/issues/' + str(number) + '/comments', {'body': text})
    if close:
        api('PATCH', '/issues/' + str(number), {'state': 'closed', 'state_reason': 'completed'})


def git(*args):
    subprocess.run(['git'] + list(args), check=True)


# ---------------------------------------------------------------------------
# Reading the form
# ---------------------------------------------------------------------------

def parse_body(body):
    fields = {}
    label = None
    lines = []
    for line in (body or '').replace('\r\n', '\n').split('\n'):
        if line.startswith('### '):
            if label is not None:
                fields[label] = '\n'.join(lines).strip()
            label = LABELS.get(line[4:].strip(), line[4:].strip())
            lines = []
        else:
            lines.append(line)
    if label is not None:
        fields[label] = '\n'.join(lines).strip()
    return {k: ('' if v == '_No response_' else v) for k, v in fields.items()}


def cell(text):
    text = (text or '').strip().replace('|', '\\|')
    return '<br>'.join(part.strip() for part in text.split('\n') if part.strip())


def split_row(line):
    inner = line.strip()
    if inner.startswith('|'):
        inner = inner[1:]
    if inner.endswith('|'):
        inner = inner[:-1]
    cells, current, escaped = [], '', False
    for ch in inner:
        if escaped:
            current += ch
            escaped = False
        elif ch == '\\':
            current += ch
            escaped = True
        elif ch == '|':
            cells.append(current.strip())
            current = ''
        else:
            current += ch
    cells.append(current.strip())
    return cells


def find_table(lines, first_header):
    """Returns (header index, first row index, end index) for the table whose first header cell matches."""
    for i, line in enumerate(lines):
        if line.strip().startswith('|') and split_row(line)[0].lower() == first_header.lower():
            if i + 1 < len(lines) and re.match(r'^\s*\|?\s*:?-{3,}', lines[i + 1]):
                end = i + 2
                while end < len(lines) and lines[end].strip().startswith('|'):
                    end += 1
                return i, i + 2, end
    raise FormError('The page does not have the expected table. Ask the instructor to check the page layout.')


def is_placeholder(cells, keep_first=True):
    body = cells[1:] if keep_first else cells
    return all(not c or c in ('Proposed', 'Draft') for c in body)


def read(path):
    with open(path, encoding='utf-8') as handle:
        return handle.read()


def write(path, text):
    with open(path, 'w', encoding='utf-8') as handle:
        handle.write(text)


# ---------------------------------------------------------------------------
# One function per form
# ---------------------------------------------------------------------------

def apply_name(fields, author):
    if not fields.get('display_name', '').strip():
        raise FormError('Please enter a name to show.')
    return None, 'Your name is set to ' + fields['display_name'].strip()[:60]


def apply_decision(fields, author):
    lines = read('decisions.md').split('\n')
    head, start, end = find_table(lines, 'ID')
    rows = [split_row(l) for l in lines[start:end]]
    wanted = fields.get('decision_id', '').strip().upper()
    numbers = [int(r[0][1:]) for r in rows if re.match(r'^D\d+$', r[0]) and not is_placeholder(r)]
    new_cells = [None, cell(fields.get('week')), cell(fields.get('area')), cell(fields.get('before')),
                 cell(fields.get('changed')), cell(fields.get('chose')), cell(fields.get('cost')),
                 '@' + author, cell(fields.get('status'))]
    if wanted:
        for index, row in enumerate(rows):
            if row[0].upper() == wanted:
                new_cells[0] = row[0]
                if len(row) > 7 and row[7]:
                    new_cells[7] = row[7]
                lines[start + index] = '| ' + ' | '.join(new_cells) + ' |'
                write('decisions.md', '\n'.join(lines))
                return 'decisions.md', 'Update decision ' + row[0]
        raise FormError('There is no decision with the ID ' + wanted + '. Leave the ID empty to add a new one.')
    new_cells[0] = 'D' + str(max(numbers + [0]) + 1)
    kept = [lines[start + i] for i, r in enumerate(rows) if not is_placeholder(r)]
    lines[start:end] = ['| ' + ' | '.join(new_cells) + ' |'] + kept
    write('decisions.md', '\n'.join(lines))
    return 'decisions.md', 'Add decision ' + new_cells[0] + ' (' + fields.get('area', '') + ')'


def apply_evidence(fields, author):
    lines = read('evidence.md').split('\n')
    head, start, end = find_table(lines, 'ID')
    rows = [split_row(l) for l in lines[start:end]]
    numbers = [int(r[0][1:]) for r in rows if re.match(r'^E\d+$', r[0]) and not is_placeholder(r)]
    source = cell(fields.get('source'))
    if fields.get('link', '').startswith('http'):
        source = '[' + source + '](' + fields['link'].strip() + ')'
    new_id = 'E' + str(max(numbers + [0]) + 1)
    row = '| ' + ' | '.join([new_id, source, cell(fields.get('examined')), cell(fields.get('shows')),
                             cell(fields.get('supports')), '@' + author]) + ' |'
    kept = [lines[start + i] for i, r in enumerate(rows) if not is_placeholder(r)]
    lines[start:end] = kept + [row]
    write('evidence.md', '\n'.join(lines))
    return 'evidence.md', 'Add evidence ' + new_id


def apply_ai_log(fields, author):
    if fields.get('mode') != 'Not used' and not fields.get('rejected', '').strip():
        raise FormError('Please fill in What we rejected, and why. It is required whenever a tool was used.')
    lines = read('ai-log.md').split('\n')
    head, start, end = find_table(lines, 'Artifact')
    rows = [split_row(l) for l in lines[start:end]]
    row = '| ' + ' | '.join([cell(fields.get('artifact')), cell(fields.get('week')), cell(fields.get('tool')),
                             cell(fields.get('mode')), cell(fields.get('asked')), cell(fields.get('kept')),
                             cell(fields.get('rejected'))]) + ' |'
    kept = [lines[start + i] for i, r in enumerate(rows) if not is_placeholder(r, keep_first=False)]
    lines[start:end] = kept + [row]
    write('ai-log.md', '\n'.join(lines))
    return 'ai-log.md', 'Add AI log entry for ' + fields.get('artifact', '')


def apply_meeting(fields, author):
    text = read('meetings.md')
    decided = [l.strip(' -') for l in fields.get('decided', '').split('\n') if l.strip(' -')]
    tasks = [l for l in fields.get('tasks', '').split('\n') if l.strip()]
    block = ['## ' + fields.get('when', 'Meeting').strip(), '', '| | |', '|---|---|',
             '| Attended | ' + cell(fields.get('attended')) + ' |', '| Led by | ' + cell(fields.get('led_by') or '@' + author) + ' |', '']
    if decided:
        block += ['**Decided**', ''] + ['- ' + d for d in decided] + ['']
    if tasks:
        block += ['**Tasks**', '', '| Who | Task | By |', '|---|---|---|']
        for line in tasks:
            parts = [p.strip() for p in line.split('|')] + ['', '']
            block.append('| ' + ' | '.join(cell(p) for p in parts[:3]) + ' |')
        block.append('')
    position = text.find('\n## ')
    if position == -1:
        text = text.rstrip('\n') + '\n\n' + '\n'.join(block)
    else:
        text = text[:position + 1] + '\n'.join(block) + '\n' + text[position + 1:]
    write('meetings.md', text)
    return 'meetings.md', 'Add meeting notes for ' + fields.get('when', '')


def apply_current(fields, author):
    lines = read('home.md').split('\n')
    head, start, end = find_table(lines, 'Decision')
    area = fields.get('area', '').strip()
    new_row = '| ' + ' | '.join([area, cell(fields.get('current')), cell(fields.get('status')), cell(fields.get('week'))]) + ' |'
    for index in range(start, end):
        if split_row(lines[index])[0].lower() == area.lower():
            lines[index] = new_row
            break
    else:
        lines.insert(end, new_row)
    write('home.md', '\n'.join(lines))
    return 'home.md', 'Update the current ' + area.lower()


def apply_milestone(fields, author):
    week = re.sub(r'\D', '', fields.get('week', ''))
    if not week:
        raise FormError('Please enter the week as a number, for example 9.')
    file_name = 'week' + week.zfill(2) + '.md'
    if os.path.exists(file_name):
        raise FormError('The Week ' + str(int(week)) + ' page already exists, so the form did not replace it. '
                        'To change it, open the page on the site and click Edit the page text directly.')
    out = ['# Week ' + str(int(week)) + '. ' + fields.get('title', '').strip(), '', '| | |', '|---|---|',
           '| Lead | ' + cell(fields.get('lead')) + ' |', '| Deliverable | ' + cell(fields.get('deliverable')) + ' |',
           '| AI mode | ' + cell(fields.get('mode')) + ' |', '| Status | Submitted |', '',
           '## What we produced', '', fields.get('produced', '').strip(), '',
           '## Pivot line', '', fields.get('pivot', '').strip() or 'Nothing changed our thinking this week.', '']
    decisions = [l.strip(' -') for l in fields.get('decisions', '').split('\n') if l.strip(' -')]
    out += ['## Decisions made this week', ''] + (['- ' + d for d in decisions] or ['- None']) + ['']
    questions = [l.strip(' -') for l in fields.get('questions', '').split('\n') if l.strip(' -')]
    out += ['## Open questions', ''] + ([str(i + 1) + '. ' + q for i, q in enumerate(questions)] or ['1. None']) + ['']
    out += ['## AI use log for this milestone', '', '| Tool | What we asked for | What we kept | What we rejected, and why |', '|---|---|---|---|']
    rows = [l for l in fields.get('ai_rows', '').split('\n') if l.strip()]
    for line in rows or ['None | | |']:
        parts = [p.strip() for p in line.split('|')] + ['', '', '']
        out.append('| ' + ' | '.join(cell(p) for p in parts[:4]) + ' |')
    write(file_name, '\n'.join(out) + '\n')
    return file_name, 'Fill in the Week ' + str(int(week)) + ' milestone'


APPLY = {
    'name': apply_name, 'decision': apply_decision, 'evidence': apply_evidence, 'ai-log': apply_ai_log,
    'meeting': apply_meeting, 'current': apply_current, 'milestone': apply_milestone,
}


# ---------------------------------------------------------------------------
# Saving through a pull request
# ---------------------------------------------------------------------------

def pull_state(pr_number):
    for _ in range(10):
        _, pr = api('GET', '/pulls/' + str(pr_number))
        if pr.get('mergeable_state') not in (None, 'unknown'):
            return pr
        time.sleep(3)
    return pr


def save(number, author, author_id, kind, fields):
    """Commits the change in the author's name on a branch, opens a pull request, and merges it.

    A locked page blocks the merge until the instructor approves, exactly as with a direct edit.
    If another form changed the same page at the same moment, the change is redone on the newest page.
    """
    branch = 'form-' + str(number)
    email = str(author_id) + '+' + author + '@users.noreply.github.com'
    pr = None
    for attempt in range(4):
        git('fetch', 'origin', 'main')
        git('checkout', '-B', branch, 'origin/main')
        file_name, summary = APPLY[kind](fields, author)
        if not subprocess.run(['git', 'status', '--porcelain', file_name], capture_output=True, text=True).stdout.strip():
            reply(number, 'Nothing changed, so there was nothing to save.', close=True)
            return
        git('add', file_name)
        git('-c', 'user.name=' + author, '-c', 'user.email=' + email, 'commit', '-q', '-m', summary + ' (form #' + str(number) + ')')
        git('push', '-q', '--force', 'origin', branch)
        if pr is None:
            status, created = api('POST', '/pulls', {'title': summary, 'head': branch, 'base': 'main',
                                                     'body': 'Saved from form #' + str(number) + ' by @' + author + '.'}, allow=(403, 422))
            if status != 201:
                link = ('https://github.com/' + REPO + '/compare/main...' + branch + '?expand=1&title=' +
                        urllib.parse.quote(summary) + '&body=' + urllib.parse.quote('Saves form #' + str(number) + '.'))
                reply(number, 'One more step. [Open this page](' + link + ') and click **Create pull request**. The site saves your entry after that.')
                return
            pr = created
        current = pull_state(pr['number'])
        if current.get('mergeable_state') == 'dirty':
            continue
        status, _ = api('PUT', '/pulls/' + str(pr['number']) + '/merge', {'merge_method': 'rebase'}, allow=(405, 409, 422))
        if status == 200:
            api('DELETE', '/git/refs/heads/' + branch, allow=(404, 422))
            api('POST', '/actions/workflows/deploy.yml/dispatches', {'ref': 'main'}, allow=(404, 422))
            reply(number, 'Saved. ' + summary + '. The site shows it in about a minute.', close=True)
            return
        if pull_state(pr['number']).get('mergeable_state') != 'dirty':
            reply(number, 'This page is locked right now, so the change was not saved yet. It is waiting for the instructor in ' + pr['html_url'] + '.')
            return
        time.sleep(4)
    reply(number, 'This form could not be saved because the page kept changing. Please fill in the form again.', close=True)


def main():
    with open(os.environ['GITHUB_EVENT_PATH'], encoding='utf-8') as handle:
        event = json.load(handle)
    issue = event['issue']
    number = issue['number']
    author = issue['user']['login']
    kind = next((v for k, v in KINDS.items() if issue['title'].startswith(k)), None)
    if not kind:
        return 0
    status, permission = api('GET', '/collaborators/' + author + '/permission', allow=(404,))
    if status != 200 or permission.get('permission') not in ('admin', 'maintain', 'write'):
        reply(number, 'Only members of this team can use these forms.', close=True)
        return 0
    fields = parse_body(issue.get('body'))
    try:
        if kind == 'name':
            _, summary = apply_name(fields, author)
            api('POST', '/actions/workflows/deploy.yml/dispatches', {'ref': 'main'}, allow=(404, 422))
            reply(number, 'Saved. ' + summary + '. The site shows it in about a minute.', close=True)
            return 0
        save(number, author, issue['user']['id'], kind, fields)
    except FormError as error:
        reply(number, 'This form could not be saved. ' + str(error) + ' Please fill in a new form.', close=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
