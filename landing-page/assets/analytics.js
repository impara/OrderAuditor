// Same-origin asset copied by the landing Dockerfile. Google's dynamic tag is loaded only on opt-in.
(() => {
  const id = 'G-PEHD1P2YQG';
  const key = 'dg.analytics.v1';
  const lifetime = 180 * 86400 * 1000;
  const disabled = `ga-disable-${id}`;
  window[disabled] = true;
  let started = false;
  let timer;

  const panel = document.createElement('aside');
  panel.setAttribute('aria-label', 'Optional analytics');
  panel.style.cssText = 'background:#eef7f4;color:#202223;padding:1rem;text-align:center;font:1rem/1.5 system-ui,sans-serif';
  // Static markup only. Never interpolate page, visitor or storage data here.
  panel.innerHTML = `
    <div>May we use Google Analytics cookies to measure page visits and clicks to the Shopify App Store?
      <a style="color:#005a45;text-decoration:underline" href="/privacy.html#website-analytics">Privacy details</a>
    </div>
    <button type="button">Decline</button> <button type="button">Allow analytics</button>
    <div role="status"></div>`;
  const [decline, allow] = panel.querySelectorAll('button');
  const status = panel.querySelector('[role=status]');
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.textContent = 'Analytics settings';
  for (const button of [allow, decline, settings]) {
    button.style.cssText = 'cursor:pointer;font:inherit;color:#005a45;background:white;border:1px solid #00664d;border-radius:6px;padding:.6rem .8rem;margin:.5rem auto;min-height:44px';
  }
  settings.style.display = 'block';
  document.body.prepend(panel);
  document.body.append(settings);
  settings.onclick = () => {
    panel.hidden = false;
    panel.scrollIntoView({block: 'start'});
    decline.focus({preventScroll: true});
  };

  function choice() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      const now = Date.now();
      if (typeof saved?.allow === 'boolean' && Number.isSafeInteger(saved.until) &&
          saved.until > now && saved.until <= now + lifetime) return saved;
      if (saved) localStorage.removeItem(key);
    } catch { /* Missing or inaccessible storage never implies consent. */ }
    return null;
  }

  function gtag() { window.dataLayer.push(arguments); }
  function start() {
    started = true;
    window[disabled] = false;
    window.dataLayer = window.dataLayer || [];
    gtag('consent', 'default', {
      analytics_storage: 'granted', ad_storage: 'denied',
      ad_user_data: 'denied', ad_personalization: 'denied',
    });
    gtag('js', new Date());
    gtag('config', id, {
      allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_domain: 'none', cookie_expires: lifetime / 1000, cookie_update: false,
      page_location: location.origin + location.pathname,
      page_referrer: document.referrer ? new URL(document.referrer).origin : '',
    });
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
    document.head.append(script);
  }

  function stop() {
    window[disabled] = true;
    started = false;
    // Remove this site's host-only GA cookies, never cookies belonging to sibling sites.
    try {
      for (const name of ['_ga', '_ga_' + id.slice(2)]) {
        document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
      }
    } catch { /* Cookie access can be disabled independently of storage. */ }
    // Unload the tag and any listeners it registered, without sending a consent ping.
    if (!choice()?.allow) location.reload();
  }

  function sync() {
    clearTimeout(timer);
    const saved = choice();
    const blocked = navigator.globalPrivacyControl || navigator.doNotTrack === '1';
    panel.hidden = Boolean(saved || blocked);
    allow.disabled = Boolean(blocked);
    status.textContent = blocked ? 'Analytics is off because of your browser privacy settings.' :
      saved ? `Analytics is ${saved.allow ? 'on' : 'off'}.` : '';
    if (saved) timer = setTimeout(sync, Math.min(2147483647, saved.until - Date.now()));
    if (!saved?.allow || blocked) {
      if (started) stop();
    } else if (!started) start();
  }

  function save(value) {
    try {
      localStorage.setItem(key, JSON.stringify({allow: value, until: Date.now() + lifetime}));
    } catch {
      if (started) {
        try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
        stop();
      }
      status.textContent = 'Your choice could not be saved. Analytics is off for this page. Clear site data to reset your choice.';
      if (!value) panel.hidden = true;
      return;
    }
    sync();
  }
  decline.onclick = () => save(false);
  allow.onclick = () => save(true);
  window.addEventListener('storage', e => { if (e.key === key || e.key === null) sync(); });
  window.addEventListener('pageshow', e => { if (e.persisted) sync(); });
  document.addEventListener('click', event => {
    if (!started || window[disabled] || !choice()?.allow) return;
    const link = event.target.closest('a[href]');
    if (!link || link.origin !== 'https://apps.shopify.com' || link.pathname !== '/duplicate-guard' ||
        link.username || link.password) return;
    gtag('event', 'app_store_click', {
      send_to: id, app: 'duplicate_guard', page_path: location.pathname,
      location: link.dataset.cta || (link.closest('header') ? 'guide_header' : 'guide_body'),
    });
  });
  sync();
})();
