// Applies the saved theme before first paint to avoid a flash. Kept as a file so the
// Content Security Policy can stay strict (no inline scripts).
try {
  var t = localStorage.getItem('pg-theme');
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
} catch (e) {
  /* storage can be blocked; the OS theme is used */
}
