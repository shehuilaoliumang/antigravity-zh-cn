// Synthetic stub for test fixture only.
function stub(entry) {
  return [
    {
      title: 'Choose another SSH config file',
      buttons: ['Choose Another File…', 'Cancel'],
    },
    {
      buttons: ['Stop Server', 'Cancel'],
      title: 'Stop SSH server',
      message: `Stop the Antigravity server on ${entry.label}?`,
      detail: 'Agents running on this host will stop and its window will close. ' +
                        'The server starts again the next time you connect.',
    },
  ];
}
