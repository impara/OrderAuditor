"""Offline Chromium regression: run with the workbench Playwright interpreter."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from defusedxml import ElementTree

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BASE = 'http://127.0.0.1:4173'
ID = 'G-PEHD1P2YQG'
TAG = 'https://www.googletagmanager.com/gtag/js?id=' + ID
STORE = 'https://apps.shopify.com/duplicate-guard'
KEY = 'dg.analytics.v1'


def check(browser, width):
    context = browser.new_context(offline=True, viewport={'width': width, 'height': 820})
    external, errors = [], []

    def route(request):
        url = request.request.url
        if not url.startswith(BASE + '/'):
            external.append(url)
            request.abort()
            return
        path = ROOT / (urlsplit(url).path.lstrip('/') or 'index.html')
        assert path.resolve().is_relative_to(ROOT)
        request.fulfill(path=path) if path.is_file() else request.abort()

    context.route('**/*', route)
    page = context.new_page()
    page.set_default_timeout(4000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    allow = page.get_by_role('button', name='Allow analytics')
    decline = page.get_by_role('button', name='Decline')
    settings = page.get_by_role('button', name='Analytics settings')
    sitemap = {urlsplit(x.text).path for x in ElementTree.parse(ROOT / 'sitemap.xml').findall('.//{*}loc')}
    paths = ['/' if p.name == 'index.html' else '/' + p.name for p in sorted(ROOT.glob('*.html'))]
    assert sitemap.issubset(paths)
    legacy = 'order-merger-alternative-page-2026-05-24.html'
    assert '/' + legacy not in sitemap
    assert f'RUN cp order-merger-alternative.html {legacy}' in (ROOT / 'Dockerfile').read_text().splitlines()
    for path in paths:
        name = path.strip('/') or 'index.html'
        html = (ROOT / ('order-merger-alternative.html' if name == legacy else name)).read_text()
        assert 'approval_required_before_publish:' not in html and 'claim_safety_notes:' not in html, path
    page.add_init_script('''window.addEventListener('click', e => {
      if (e.target.closest('a')) { window.blockedByPage = e.defaultPrevented; e.preventDefault(); }
    });''')

    def click_all():
        links = page.locator(f'a[href="{STORE}"]')
        for link in links.all():
            link.evaluate('el => el.click()')
            assert page.evaluate('window.blockedByPage') is False
        return links.count()

    def events():
        return page.evaluate('Array.from(window.dataLayer || [], a => Array.from(a))')

    for path in paths:
        page.goto(BASE + path)
        assert decline.is_visible() and allow.is_visible()
        assert page.evaluate('document.querySelector("aside[aria-label=\'Optional analytics\']").scrollWidth <= innerWidth')
        click_all()
        assert not events() and not external, (path, external)
    decline.click()
    page.goto(BASE + '/')
    assert not allow.is_visible()
    assert click_all() == 5 and not events() and not external
    settings.click()
    allow.focus()
    allow.press('Enter')
    page.wait_for_function('window.dataLayer?.length === 3')
    settings.click()
    allow.click()
    assert len(events()) == 3
    total = indexed = 0
    for path in paths:
        page.goto(BASE + path + '?email=private@example.com#private')
        consent, js, config = events()
        assert consent == ['consent', 'default', {'analytics_storage': 'granted', 'ad_user_data': 'denied', 'ad_personalization': 'denied', 'ad_storage': 'denied'}]
        assert js[0] == 'js' and config[:2] == ['config', ID]
        assert config[2]['page_location'] == BASE + path and not config[2]['allow_google_signals']
        count = click_all()
        total += count
        if path in sitemap:
            indexed += count
        page.evaluate('''() => {for (const href of ['https://apps.shopify.com/other', 'https://apps.shopify.com/duplicate-guard-trap', 'https://apps.shopify.com.example.org/duplicate-guard', '/privacy.html']) {
          const a = document.createElement('a'); a.href = href; document.body.append(a); a.click(); a.remove();
        }}''')
        clicks = events()[3:]
        assert len(clicks) == count and 'private' not in str(events()), (path, clicks)
        for command, name, data in clicks:
            assert [command, name] == ['event', 'app_store_click']
            assert data['send_to'] == ID and data['page_path'] == path and data['location']
        assert len({x[2]['location'] for x in clicks}) == count
    assert indexed == 16 and external == [TAG] * (len(paths) + 1), external
    # A second open page must also stop if the user withdraws consent.
    other = context.new_page()
    other.goto(BASE + '/')
    assert other.evaluate('window.dataLayer.length') == 3
    page.evaluate('document.cookie="_ga=fixture; Path=/"')
    settings.click()
    with page.expect_navigation(), other.expect_navigation():
        decline.click()
    assert not events() and not other.evaluate('window.dataLayer') and not context.cookies()
    other.close()
    external.clear()
    for signal, value in [('globalPrivacyControl', 'true'), ('doNotTrack', '"1"')]:
        protected = context.new_page()
        protected.add_init_script(f'''Object.defineProperty(navigator, "{signal}", {{value: {value}}});
          localStorage.setItem("{KEY}", JSON.stringify({{allow: true, until: Date.now() + 60000}}));''')
        protected.goto(BASE + '/')
        protected.get_by_role('button', name='Analytics settings').click()
        assert protected.get_by_role('button', name='Allow analytics').is_disabled()
        assert not protected.evaluate('window.dataLayer')
        protected.close()
        page.wait_for_function('window.dataLayer?.length === 3')
        settings.click()
        with page.expect_navigation():
            decline.click()
        assert external == [TAG]
        external.clear()
    for value in ['broken', '{"allow":true,"until":1}', '{"allow":"false","until":9999999999999}']:
        page.evaluate('([k,v])=>localStorage.setItem(k,v)', [KEY, value])
        page.reload()
        assert allow.is_visible() and not events()
    page.add_init_script('Object.defineProperty(window, "localStorage", {get(){throw new Error("blocked")}})')
    page.reload()
    allow.click()
    assert not events() and not external and not errors, (errors, external)
    context.close()
    print(f'{width}px: {len(paths)} pages, {total} links ({indexed} in sitemap); opt-in, refusal, withdrawal, expiry and blocked storage passed')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(chromium_sandbox=True, executable_path=os.getenv('CHROMIUM_BIN'))
        try:
            for size in (390, 1280):
                check(browser, size)
        finally:
            browser.close()
            assert not browser.is_connected()
