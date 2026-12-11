// Synthetic stub for test fixture only.
function stub(details, accountLabels) {
  const rpLabel = details.relyingPartyId || 'this site';
  return {
    title: 'Choose a Passkey',
    message: `Sign in to ${rpLabel}`,
    detail: 'Select a passkey account to continue:',
    buttons: [...accountLabels, 'Cancel'],
  };
}
