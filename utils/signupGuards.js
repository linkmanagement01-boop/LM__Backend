/**
 * Marketplace sign-up checks: password rules and the Cloudflare Turnstile captcha.
 *
 * Captcha keys (Cloudflare dashboard → Turnstile → Add site):
 *   backend   TURNSTILE_SECRET_KEY
 *   storefront VITE_TURNSTILE_SITE_KEY
 * Without TURNSTILE_SECRET_KEY the captcha check is skipped (so sign-up keeps working until the keys are added).
 */

/** Same rules as the storefront checklist (LM__Marketplace/src/components/PasswordField.jsx) */
const PASSWORD_RULES = [
    [(p) => p.length >= 8, 'at least 8 characters'],
    [(p) => /[A-Z]/.test(p), 'one capital letter'],
    [(p) => /[a-z]/.test(p), 'one small letter'],
    [(p) => /[0-9]/.test(p), 'one number'],
    [(p) => /[^A-Za-z0-9]/.test(p), 'one special character (e.g. ! @ # $)'],
];

/** null when the password is fine, otherwise a message naming what is missing */
const passwordProblem = (password) => {
    const p = String(password || '');
    if (p.length > 128) return 'Password is too long (max 128 characters)';
    const missing = PASSWORD_RULES.filter(([ok]) => !ok(p)).map(([, label]) => label);
    return missing.length ? `Password needs ${missing.join(', ')}` : null;
};

let warned = false;
/** { ok, message } – checks the Turnstile token with Cloudflare */
const verifyCaptcha = async (token, ip) => {
    const secret = process.env.TURNSTILE_SECRET_KEY;
    if (!secret) {
        if (!warned) { console.warn('⚠️  TURNSTILE_SECRET_KEY not set – marketplace sign-up captcha is not checked'); warned = true; }
        return { ok: true, skipped: true };
    }
    if (!token) return { ok: false, message: 'Please complete the captcha' };
    try {
        const body = new URLSearchParams({ secret, response: String(token) });
        if (ip) body.append('remoteip', ip);
        const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(10000) });
        const d = await r.json();
        if (d.success) return { ok: true };
        const expired = (d['error-codes'] || []).some(c => /timeout|duplicate/.test(c));
        return { ok: false, message: expired ? 'The captcha expired – please tick it again' : 'Captcha check failed – please try again' };
    } catch (err) {
        console.error('Turnstile check failed:', err.message);
        return { ok: false, message: 'Could not check the captcha right now – please try again' };
    }
};

module.exports = { PASSWORD_RULES, passwordProblem, verifyCaptcha };
