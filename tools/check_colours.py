#!/usr/bin/env python3
"""
One colour vocabulary (CLAUDE.md, Designing screens).

A screen says what a colour MEANS -- var(--danger), var(--success),
var(--warning) -- and styles/tailwind.css says, once, what that looks like.
Typed colours drift: the screens had 27 distinct ones, two different ambers
for one meaning and a var(--destructive) nobody had defined. This fails on:

  * a hex colour in a screen or component, other than plain white or black;
  * a coloured rgba(); white and black overlays are neutral and allowed;
  * var(--x) for a variable the stylesheet does not define.

Allowed: the mobile-money providers' own brand colours (MTN, Airtel), which
are the providers' identity, not the theme's.
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent / 'web' / 'src'
CSS = (ROOT / 'styles' / 'tailwind.css').read_text(encoding='utf-8')
DEFINED = set(re.findall(r'(--[a-z0-9-]+)\s*:', CSS))
BRAND = {'#FFCC00', '#E40000'}
NEUTRAL_HEX = {'#FFF', '#FFFFFF', '#000', '#000000'}

bad = []
for f in sorted(list(ROOT.rglob('*.tsx')) + list(ROOT.rglob('*.ts'))):
    if 'node_modules' in f.parts:
        continue
    for n, line in enumerate(f.read_text(encoding='utf-8').splitlines(), 1):
        code = re.sub(r'//.*$', '', line)
        for h in re.findall(r"['\"`](#[0-9A-Fa-f]{3}(?:[0-9A-Fa-f]{3})?)['\"`]", code):
            if h.upper() not in NEUTRAL_HEX and h.upper() not in BRAND:
                bad.append(f'{f.relative_to(ROOT)}:{n}  {h}: use a theme colour, var(--danger) and the like')
        for r in re.findall(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)', code):
            if r not in {('255', '255', '255'), ('0', '0', '0')}:
                bad.append(f'{f.relative_to(ROOT)}:{n}  rgba({",".join(r)}, ..): use color-mix(in srgb, var(--token) N%, transparent)')
        for v in re.findall(r'var\((--[a-z0-9-]+)\)', code):
            if v not in DEFINED:
                bad.append(f'{f.relative_to(ROOT)}:{n}  var({v}) is not defined in styles/tailwind.css')

for b in bad:
    print('  X', b)
print(f'colours: {len(bad)} problem(s)' if bad else 'colours: every screen uses the theme')
sys.exit(1 if bad else 0)
