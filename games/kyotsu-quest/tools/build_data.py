"""共通テスト化学クエストの data.js を作る。

使い方: python3 build_data.py <正誤問題フォルダの親>
  親フォルダの中の 無機正誤問題/全単元・無機正誤問題/銅・脂肪族正誤問題・芳香族正誤問題・高分子正誤問題 の
  作成用/*.json を読み、../data.js に書き出す。先生用の印（★、変えた所の種類）は書き出さない。
問題の id は「分野-単元の番号-問の番号」。記録とつながっているので、単元や問の並びは変えずに中身だけ直すこと。
"""
import json, sys
from pathlib import Path

SRC = Path(sys.argv[1])
FIELDS = [
    ('ino', '無機', '無機正誤問題/全単元/作成用/units.json'),
    ('ali', '脂肪族', '脂肪族正誤問題/作成用/units.json'),
    ('aro', '芳香族', '芳香族正誤問題/作成用/units.json'),
    ('pol', '高分子', '高分子正誤問題/作成用/units.json'),
]
COMBOS = ['正正正', '正正誤', '正誤正', '正誤誤', '誤正正', '誤正誤', '誤誤正', '誤誤誤']


def load(path):
    return json.loads((SRC / path).read_text(encoding='utf8'))


def check(unit, n, q):
    """正解の番号と、解説の「正しい／誤り」が合っているか"""
    where = f'{unit} 問{n}'
    marks = [e[0] for e in q['e']]
    assert len(q['o']) == len(q['e']) and len(set(q['o'])) == len(q['o']), where
    if q['k'] == '組':
        assert len(marks) == 3 and COMBOS[q['a'] - 1] == ''.join(marks), where
    else:
        assert len(marks) == 4 and set(marks) <= {'正', '誤'}, where
        assert marks.count(q['k']) == 1 and marks[q['a'] - 1] == q['k'], where


fields, categories, items = [], [], []
for key, label, path in FIELDS:
    units = load(path)
    if key == 'ino':  # 銅だけ別ファイル
        at = next(i for i, u in enumerate(units) if u['name'].startswith('No.4 ')) + 1
        units.insert(at, {'name': 'No.5 銅', 'q': load('無機正誤問題/銅/作成用/q.json')})
    fields.append({'key': key, 'name': label})
    for ui, u in enumerate(units, 1):
        cat = f"{label} {u['name']}"
        categories.append({'name': cat, 'label': u['name'], 'field': key, 'count': len(u['q'])})
        for qi, q in enumerate(u['q'], 1):
            check(cat, qi, q)
            items.append({'id': f'{key}-{ui:02d}-{qi:02d}', 'cat': cat, **{k: q[k] for k in 'tkaoe'}})

assert len({c['name'] for c in categories}) == len(categories)
body = ',\n'.join(json.dumps(x, ensure_ascii=False, separators=(',', ':')) for x in items)
out = Path(__file__).resolve().parent.parent / 'data.js'
out.write_text(
    '/* 自動生成: tools/build_data.py（手で編集しない）\n'
    '   t=題材 k=問いの種類(誤:誤りを含むものを選ぶ 正:正しいものを選ぶ 組:ア〜ウの正誤の組合せ) a=正解の番号 o=記述 e=解説 */\n'
    'const DATA = {\n"fields":' + json.dumps(fields, ensure_ascii=False)
    + ',\n"categories":' + json.dumps(categories, ensure_ascii=False)
    + ',\n"items":[\n' + body + '\n]};\n', encoding='utf8')
print(len(categories), '単元', len(items), '問')
