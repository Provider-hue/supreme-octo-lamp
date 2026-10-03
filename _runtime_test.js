const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync('public/dashboard.html', 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.log('FAIL: no script found'); process.exit(1); }
const code = m[1];

const stubEl = () => ({
  value: '', textContent: '', innerHTML: '', disabled: false, src: '',
  style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  addEventListener() {}, offsetWidth: 0, querySelectorAll() { return []; },
  appendChild() {}, focus() {}, checked: false, files: [],
  removeAttribute() {}, setAttribute() {}, getAttribute() { return null; },
});
const document = {
  getElementById() { return stubEl(); },
  querySelectorAll() { return []; },
  querySelector() { return stubEl(); },
  createElement() { return stubEl(); },
  addEventListener() {},
  body: stubEl(), head: stubEl(),
};
const ctx = {
  document,
  window: { addEventListener() {}, scrollTo() {}, location: { href: '', replace() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  sessionStorage: { getItem: () => null, setItem() {} },
  navigator: { onLine: true, vibrate() {} },
  location: { href: '', replace() {}, reload() {} },
  fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]), text: () => Promise.resolve('') }),
  confirm: () => true, alert() {}, prompt: () => null,
  setTimeout, clearTimeout, setInterval: (fn) => { ctx.__intervalFn = fn; return 1; }, clearInterval, console, Date, Math, JSON, Promise,
  API_BASE: '', // may be defined inside; harmless extra
};
ctx.window = Object.assign(ctx.window, ctx);
ctx.globalThis = ctx;

const results = [];
function check(name, ok) { results.push((ok ? 'PASS' : 'FAIL') + ': ' + name); }

try {
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { timeout: 5000 });
  results.push('script executed without SyntaxError');
} catch (e) {
  results.push('EXEC ERROR: ' + e.message);
}

check('show defined globally', typeof ctx.show === 'function');
check('bcInit defined globally', typeof ctx.bcInit === 'function');
check('startBroadcast defined globally', typeof ctx.startBroadcast === 'function');
check('refreshBroadcast defined globally', typeof ctx.refreshBroadcast === 'function');
check('openOfferModal defined globally', typeof ctx.openOfferModal === 'function');
check('startOfferDrip defined globally', typeof ctx.startOfferDrip === 'function');
check('clearCustomerForm defined globally', typeof ctx.clearCustomerForm === 'function');
check('bcBannerPicked defined globally', typeof ctx.bcBannerPicked === 'function');
check('bcRemoveBanner defined globally', typeof ctx.bcRemoveBanner === 'function');
check('bcRenderBanner defined globally', typeof ctx.bcRenderBanner === 'function');
check('ofBannerPicked defined globally', typeof ctx.ofBannerPicked === 'function');
check('ofBannerClear defined globally', typeof ctx.ofBannerClear === 'function');
check('resizeBanner defined globally', typeof ctx.resizeBanner === 'function');
check('poll interval registered', typeof ctx.__intervalFn === 'function');

// calling show('broadcast') must not throw ReferenceError
try {
  ctx.show('broadcast');
  results.push('PASS: show("broadcast") ran without ReferenceError');
} catch (e) {
  results.push((e instanceof ReferenceError ? 'FAIL' : 'PASS(OtherErr)') + ': show("broadcast") -> ' + e.message);
}

// clearCustomerForm still works
try {
  ctx.clearCustomerForm();
  results.push('PASS: clearCustomerForm() runs');
} catch (e) {
  results.push('FAIL: clearCustomerForm() -> ' + e.message);
}

// banner render smoke: with and without banner, must not throw
try {
  ctx.bcRenderBanner(null);
  ctx.bcRenderBanner({ id: 'c1', hasImage: false });
  ctx.bcRenderBanner({ id: 'c2', hasImage: true, imageName: 'offer.jpg' });
  results.push('PASS: bcRenderBanner(null / no-image / with-image) runs');
} catch (e) {
  results.push('FAIL: bcRenderBanner -> ' + e.message);
}

// ofBannerClear resets modal state without throwing
try {
  ctx.ofBannerClear();
  results.push('PASS: ofBannerClear() runs');
} catch (e) {
  results.push('FAIL: ofBannerClear() -> ' + e.message);
}

// consent radio required on new-customer save (sync guard, no API call allowed)
check('POST includes marketingOptIn wiring', code.includes("marketingOptIn:consentChoice==='optin'"));
check('clearCustomerForm resets consent radios', code.includes("querySelectorAll('input[name=\"fConsent\"]')"));
try {
  const store = {};
  const el = (id) => { if (!store[id]) store[id] = stubEl(); return store[id]; };
  ctx.document.getElementById = el;
  el('fName').value = 'Asha';
  el('fWhatsapp').value = '9876543210';
  ctx.document.querySelector = () => null; // no radio selected
  let fetchCount = 0;
  const realFetch = ctx.fetch;
  ctx.fetch = (...a) => { fetchCount += 1; return realFetch(...a); };
  let toastMsg = null;
  ctx.toast = (m) => { toastMsg = String(m); };
  ctx.saveCustomer(); // sync portion runs until first await; guard must return before any fetch
  check('save blocked when consent unanswered', toastMsg !== null && /agreed to promotional offers/.test(toastMsg));
  check('save blocked with zero API calls', fetchCount === 0);
} catch (e) {
  results.push('FAIL: consent guard threw -> ' + e.message);
}

console.log(results.join('\n'));
process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);

