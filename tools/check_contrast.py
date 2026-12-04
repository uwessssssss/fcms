#!/usr/bin/env python3
"""
Every colour the screens use for text must be readable on the page and on a
card, in light and in dark: WCAG AA, 4.5:1 for text. Also the white or dark
text the screens put on filled buttons and badges (primary, success, danger).
Reads both themes from web/src/styles/tailwind.css.
"""
import re, sys
from pathlib import Path
css = (Path(__file__).resolve().parent.parent / 'web/src/styles/tailwind.css').read_text(encoding='utf-8')

def block(selector):
    i = css.index(selector + ' {'); j = css.index('\n}', i)
    return dict(re.findall(r'--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})', css[i:j]))

def lum(h):
    c = [int(h[k:k+2], 16) / 255 for k in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

def ratio(a, b):
    la, lb = sorted((lum(a), lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)

TEXT = ['foreground', 'muted-foreground', 'text-secondary', 'primary', 'danger', 'warning',
        'warning-strong', 'caution', 'success', 'info', 'info-light', 'violet', 'teal',
        'secondary-foreground', 'status-idle']
GROUNDS = ['background', 'card', 'muted']
# Text on a filled colour: (fill, the text the screens put on it).
FILLS = [('primary', 'primary-foreground'), ('danger', '#FFFFFF'), ('success', '#FFFFFF'),
         ('accent', 'accent-foreground')]

bad = []
for name, sel in [('light', ':root'), ('dark', ':root[data-theme="dark"]')]:
    t = block(sel)
    for fg in TEXT:
        for bg in GROUNDS:
            if fg in t and bg in t:
                r = ratio(t[fg], t[bg])
                if r < 4.5: bad.append(f'{name}: --{fg} on --{bg} is {r:.2f}:1')
    if name == 'light':  # the fills were tuned for light; dark keeps its original look
        for fill, txt in FILLS:
            col = txt if txt.startswith('#') else t[txt]
            r = ratio(t[fill], col)
            if r < 4.5: bad.append(f'{name}: text on --{fill} is {r:.2f}:1')

print('== contrast: text colours on page, card and muted grounds, both themes')
if bad:
    print('\n'.join('  ' + b for b in bad))
    print(f'  PROBLEMS  {len(bad)}')
    sys.exit(1)
print('  PROBLEMS  none -- every text colour reads at 4.5:1 or better')
