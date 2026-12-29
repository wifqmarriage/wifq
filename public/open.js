// The door of a private preview. The share link carries its key after #, which browsers never send to a
// server by themselves, so it is not in any log. It leaves the address at once.
const ml = document.documentElement.lang === 'ml', t = (en, m) => ml ? m : en, $ = (id) => document.getElementById(id), error = document.querySelector('.error');
const key = location.pathname === '/open' ? location.hash.slice(1) : '';
if (key) history.replaceState(null, '', '/open');
const text = (title, lead) => { $('title').textContent = title; $('lead').textContent = lead; };
async function open(what) {
  let res;
  try { res = await fetch('/api/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) }); }
  catch { throw new Error(t('No connection. Please check your internet and try again.', 'ഇന്റർനെറ്റ് കിട്ടുന്നില്ല. പരിശോധിച്ച് വീണ്ടും ശ്രമിക്കുക.')); }
  // An invite code after # stays for the app to read.
  if (res.ok) return location.pathname === '/open' ? location.replace('/') : location.reload();
  if (res.status !== 401) throw new Error(t('Something went wrong. Please try again.', 'എന്തോ പിശക് പറ്റി. വീണ്ടും ശ്രമിക്കുക.'));
  throw new Error(what.key ? t('This link does not work any more. Ask for a new one.', 'ഈ ലിങ്ക് ഇപ്പോൾ പ്രവർത്തിക്കുന്നില്ല. പുതിയത് ചോദിക്കുക.') : t('That password is not right.', 'പാസ്‌വേഡ് ശരിയല്ല.'));
}
function ask(message = '') {
  text(t('This is a private test', 'ഇത് ഒരു സ്വകാര്യ ടെസ്റ്റ് ആണ്'), t('Open the link you were sent, or type the password.', 'നിങ്ങൾക്ക് അയച്ച ലിങ്ക് തുറക്കുക, അല്ലെങ്കിൽ പാസ്‌വേഡ് കൊടുക്കുക.'));
  $('label').textContent = t('Password', 'പാസ്‌വേഡ്'); $('go').textContent = t('Open', 'തുറക്കുക'); $('form').hidden = false; error.textContent = message;
}
$('form').addEventListener('submit', async (e) => {
  e.preventDefault(); $('go').disabled = true; error.textContent = '';
  try { await open({ password: $('password').value }); } catch (x) { error.textContent = x.message; } finally { $('go').disabled = false; }
});
if (key) { text(t('Opening Wifq', 'Wifq തുറക്കുന്നു'), ''); open({ key }).catch((x) => ask(x.message)); } else ask();
