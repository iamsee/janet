#!/usr/bin/env python3
"""
生成 word_family（同源词形）表。

用法（宿主）：
  psql "$PG" -At -F'|' -c "select word, left(explains->>0,30), coalesce(uk_phonetic,''), coalesce(us_phonetic,'') from dict_words" > /tmp/dict.txt
  python3 scripts/build-word-family.py /tmp/dict.txt > /tmp/family.tsv
  psql "$PG" -c "\\copy word_family(base,variant,pos,uk,us) FROM '/tmp/family.tsv'"

规则：去派生后缀得到词干 → 按词干分组 → 要求组内 ≥2 个不同词性 →
基词取最短（同长取实词词性优先）。规则是启发式，宁少勿错。
"""
import re
import sys
import collections

SUF = sorted(
    ['ational', 'ation', 'ition', 'ution', 'sion', 'tion', 'ance', 'ence', 'ment', 'ness',
     'ity', 'ical', 'ics', 'ic', 'ive', 'ious', 'ous', 'iful', 'ful', 'less', 'able', 'ible',
     'ally', 'ly', 'ist', 'ism', 'ise', 'ize', 'ify', 'ing', 'ed', 'es', 'al', 'er', 'or',
     's', 'y', 'e'],
    key=len, reverse=True,
)
VERB = {'v.', 'vt.', 'vi.'}
POS_RANK = {'n.': 3, 'v.': 3, 'vt.': 3, 'vi.': 3, 'adj.': 2, 'adv.': 2}

rows = []
for line in open(sys.argv[1], encoding='utf-8'):
    line = line.rstrip('\n')
    if not line.strip():
        continue
    p = line.split('|')
    m = re.match(r'^([a-z]+\.)', (p[1] if len(p) > 1 else '').strip())
    rows.append({'w': p[0], 'pos': m.group(1) if m else '',
                 'uk': p[2] if len(p) > 2 else '', 'us': p[3] if len(p) > 3 else ''})

meta = {r['w']: r for r in rows}
words = set(meta)


def stem_once(w, s):
    if not w.endswith(s) or len(w) - len(s) < 4:
        return None
    if s == 's' and re.search(r'(ss|us|is|ous)$', w):
        return None
    if s == 'y' and re.search(r'[aeo]y$', w):
        return None
    if s in ('er', 'or'):
        b = w[:-2]
        if b not in words or meta[b]['pos'] not in VERB:
            return None
    return w[:-len(s)]


def keys(w):
    k = w
    for s in SUF:
        nk = stem_once(k, s)
        if nk:
            k = nk
            break
    out = {k}
    k2 = k.rstrip('eiyv')
    if len(k2) >= 4:
        out.add(k2)
    return out


groups = collections.defaultdict(set)
for w in words:
    groups[min(keys(w), key=lambda x: (len(x), x))].add(w)

for _, members in groups.items():
    members = {m for m in members if len(m) >= 4 and meta[m]['pos'] not in {'abbr.', 'int.'}}
    if len(members) < 2 or len(members) > 10:
        continue
    if len({meta[m]['pos'] for m in members}) < 2:
        continue
    base = sorted(members, key=lambda w: (len(w), -POS_RANK.get(meta[w]['pos'], 1), w))[0]
    for m in sorted(members, key=lambda x: (x != base, -POS_RANK.get(meta[x]['pos'], 1), len(x))):
        print('\t'.join([base, m, meta[m]['pos'], meta[m]['uk'], meta[m]['us']]))
