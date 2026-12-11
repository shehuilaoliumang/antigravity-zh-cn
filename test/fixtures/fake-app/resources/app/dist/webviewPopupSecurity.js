// Synthetic stub for test fixture only.
const POPUP_TITLE_SECURITY_LABELS = {
  insecure: 'Not secure',
  dangerous: '⚠ Not secure',
};
const NOT_SECURE_SUMMARY = [
  'Your connection to this site is not secure',
  'You should not enter any sensitive information on this site (for ' +
        'example, passwords or credit cards), because it could be stolen by ' +
        'attackers.',
];
const SECURITY_LEVEL_SUMMARIES = {
  secure: [
    'Connection is secure',
    'Your information (for example, passwords or credit card numbers) is ' +
            'private when it is sent to this site.',
  ],
  neutral: ['Connection security information is not available for this page'],
};
function formatDate(ms) { return ms > 0 ? String(ms) : 'unknown'; }
function stub(state, certificate, lines) {
  lines.push('', state.level === 'secure' ? 'Certificate is valid' : 'Certificate details');
  lines.push(`Error: ${state.certificateError}`);
  lines.push(`Issued to: ${certificate.subjectName}`, `Issued by: ${certificate.issuer}`, `Valid from: ${formatDate(certificate.validFromMs)}`, `Valid until: ${formatDate(certificate.validToMs)}`);
  lines.push(`Protocol: ${certificate.protocol}`);
  return {
    message: extractOrigin(state.url) ?? (state.url || 'This page'),
    label: 'Connection info…',
    title: 'Connection info',
    buttons: ['OK'],
  };
}
