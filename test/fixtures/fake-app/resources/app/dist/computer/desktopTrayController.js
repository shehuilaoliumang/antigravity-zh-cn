// Synthetic stub for test fixture only.
const STATUS_TEXT = {
  needs_confirmation: 'Needs confirmation',
  needs_permission: 'Needs permission',
  in_control: "You're in control",
  working: 'Working',
};
function stub(a, r, items) {
  const row1 = {
    label: sanitizeTrayLabel(a.actor.label) || 'Agent',
  };
  const row2 = {
    label: 'Agent',
  };
  items.push({ label: 'Review in Hub', click: () => a.review(r) });
  return [
    {
      label: r.status === 'needs_confirmation' ? 'Deny && Stop' : 'Stop',
    },
    {
      label: 'Stop all desktop agents',
    },
    row1,
    row2,
  ];
}
