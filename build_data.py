#!/usr/bin/env python3
"""Builds the published site folder (_site) for a team repository.

Run by .github/workflows/deploy.yml. It copies the site files, then writes:
  comments.json  every comment thread (GitHub issue) with its replies
  history.json   every saved change with who made it, plus frozen copies and file list
Only threads and replies written by team members or the instructor are published,
so comments from strangers on this public repository never appear on the site.
"""
import json
import os
import re
import shutil
import subprocess
import urllib.request

REPO = os.environ.get('REPO', '')
TOKEN = os.environ.get('GITHUB_TOKEN', '')
SITE = '_site'
SKIP = {'.git', '.github', SITE, 'build_data.py', 'CODEOWNERS'}
ANCHOR = re.compile(r'<!--\s*anchor:\s*([^\s>]+)\s*-->')


def api_get_all(path):
    items = []
    page = 1
    while True:
        sep = '&' if '?' in path else '?'
        url = 'https://api.github.com/repos/' + REPO + path + sep + 'per_page=100&page=' + str(page)
        req = urllib.request.Request(url)
        req.add_header('Accept', 'application/vnd.github+json')
        req.add_header('X-GitHub-Api-Version', '2022-11-28')
        if TOKEN:
            req.add_header('Authorization', 'Bearer ' + TOKEN)
        with urllib.request.urlopen(req) as response:
            batch = json.loads(response.read().decode('utf-8'))
        items.extend(batch)
        if len(batch) < 100 or page >= 20:
            return items
        page += 1


def git(*args):
    return subprocess.run(['git'] + list(args), capture_output=True, text=True, check=True).stdout


def copy_site():
    if os.path.exists(SITE):
        shutil.rmtree(SITE)
    os.makedirs(SITE)
    for name in os.listdir('.'):
        if name in SKIP or name.startswith('.'):
            continue
        source = os.path.join('.', name)
        target = os.path.join(SITE, name)
        if os.path.isdir(source):
            shutil.copytree(source, target)
        else:
            shutil.copy2(source, target)


def allowed_authors():
    try:
        with open('course.json', encoding='utf-8') as handle:
            course = json.load(handle)
    except (OSError, ValueError):
        return None
    names = set()
    instructor = (course.get('course') or {}).get('instructor') or {}
    if instructor.get('username'):
        names.add(instructor['username'].lower())
    for member in course.get('members') or []:
        if member.get('username'):
            names.add(member['username'].lower())
    return names


def build_comments():
    allowed = allowed_authors()

    def ok(user):
        login = (user or {}).get('login', '')
        return allowed is None or login.lower() in allowed

    issues = [i for i in api_get_all('/issues?state=all') if 'pull_request' not in i and ok(i.get('user'))]
    replies = {}
    for comment in api_get_all('/issues/comments'):
        if not ok(comment.get('user')):
            continue
        number = int(comment['issue_url'].rstrip('/').split('/')[-1])
        replies.setdefault(number, []).append({
            'author': comment['user']['login'],
            'created': comment['created_at'],
            'edited': comment['updated_at'] != comment['created_at'],
            'body': comment.get('body') or '',
            'url': comment['html_url'],
        })
    threads = []
    for issue in issues:
        body = issue.get('body') or ''
        match = ANCHOR.search(body)
        threads.append({
            'number': issue['number'],
            'title': issue['title'],
            'state': issue['state'],
            'author': issue['user']['login'],
            'created': issue['created_at'],
            'updated': issue['updated_at'],
            'edited': False,
            'body': body,
            'url': issue['html_url'],
            'anchor': match.group(1) if match else '',
            'comments': sorted(replies.get(issue['number'], []), key=lambda c: c['created']),
        })
    threads.sort(key=lambda t: t['updated'], reverse=True)
    return {'threads': threads}


def build_history():
    logins = {}
    try:
        for commit in api_get_all('/commits?sha=main')[:300]:
            if commit.get('author'):
                logins[commit['sha']] = commit['author']['login']
    except Exception as error:  # history still builds from git alone
        print('Could not read commit authors from the API:', error)

    commits = []
    raw = git('log', 'main', '-n', '300', '--name-only', '--pretty=format:\x1e%H\x1f%an\x1f%aI\x1f%s')
    for block in raw.split('\x1e'):
        block = block.strip('\n')
        if not block:
            continue
        lines = block.split('\n')
        sha, name, date, message = lines[0].split('\x1f', 3)
        files = [line for line in lines[1:] if line.strip()]
        commits.append({'sha': sha, 'name': name, 'login': logins.get(sha, ''), 'date': date, 'message': message, 'files': files})

    tags = []
    for line in git('for-each-ref', 'refs/tags/snapshot-*', '--format=%(refname:short)\x1f%(objectname)\x1f%(creatordate:iso-strict)').splitlines():
        if line.strip():
            name, sha, date = line.split('\x1f')
            tags.append({'name': name, 'sha': sha, 'date': date})

    files = [f for f in git('ls-files').splitlines() if f]
    return {'commits': commits, 'tags': tags, 'files': files}


def main():
    copy_site()
    try:
        comments = build_comments()
    except Exception as error:
        print('Could not read comment threads:', error)
        comments = {'threads': []}
    history = build_history()
    with open(os.path.join(SITE, 'comments.json'), 'w', encoding='utf-8') as handle:
        json.dump(comments, handle, indent=1)
    with open(os.path.join(SITE, 'history.json'), 'w', encoding='utf-8') as handle:
        json.dump(history, handle, indent=1)
    print('Published', len(comments['threads']), 'threads and', len(history['commits']), 'changes.')


if __name__ == '__main__':
    main()
