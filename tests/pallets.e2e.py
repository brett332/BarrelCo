# Drives the real page in a browser against tests/pallets-serve.mjs (fake Sheet). Run: python3 tests/pallets.e2e.py [screenshot folder]
import subprocess, sys, time, json, urllib.request
from playwright.sync_api import sync_playwright
out = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
B = 'http://localhost:8799'
srv = subprocess.Popen(['node', 'tests/pallets-serve.mjs'], stderr=subprocess.DEVNULL); time.sleep(1.5); ok = True
def say(n, c):
    global ok; ok = ok and bool(c); print('PASS' if c else 'FAIL', n)
rows = lambda: json.load(urllib.request.urlopen(B + '/__rows'))
try:
    with sync_playwright() as p:
        br = p.chromium.launch()
        for label, w, h in (('phone', 412, 915), ('desktop', 1280, 900)):
            urllib.request.urlopen(B + '/__reset'); pg = br.new_page(viewport={'width': w, 'height': h}); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e))); pg.goto(B + '/pallets?c=103')
            pg.screenshot(path=f'{out}/pal-{label}.png', full_page=True)
            say(f'{label}: code filled from the link', pg.input_value('#code') == '103')
            say(f'{label}: no sideways scroll', pg.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            say(f'{label}: tap targets 44px+', pg.evaluate("[...document.querySelectorAll('form input:not(#website):not(#textOk),select,button,label.ck')].every(e=>e.getBoundingClientRect().height>=44)"))
            pg.click('#go'); pg.wait_for_selector('#ferr'); say(f'{label}: empty form points at name', pg.evaluate("document.activeElement.id") == 'name')
            pg.fill('#name', 'Test Driver'); pg.fill('#cell', '555'); pg.click('#go'); pg.wait_for_selector('#cell.bad')
            say(f'{label}: one error at a time', pg.locator('.err:visible').count() == 1); pg.screenshot(path=f'{out}/pal-{label}-error.png')
            pg.fill('#cell', '410-555-0123'); pg.fill('#zip', '21230')
            pg.select_option('#vehicle', 'Pickup'); pg.select_option('#weekly', '11 to 25'); pg.select_option('#pay', 'Cash App'); pg.check('#textOk')
            urllib.request.urlopen(B + '/__fail'); pg.click('#go'); pg.wait_for_selector('#msg:visible')
            say(f'{label}: forced save failure is shown, answers kept', 'save that' in pg.inner_text('#msg') and pg.input_value('#name') == 'Test Driver' and pg.locator('#done').is_hidden())
            pg.dblclick('#go'); pg.wait_for_selector('#done:visible'); r = rows()
            say(f'{label}: double tap saves one row with the right code', len(r) == 1 and r[0]['Code'] == '103' and r[0]['Cell'] == '410-555-0123')
            say(f'{label}: no script errors', not errs); pg.screenshot(path=f'{out}/pal-{label}-done.png')
finally: srv.kill()
sys.exit(0 if ok else 1)
