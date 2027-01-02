// Provisional review-only contracts. No external action is implemented.
const exact = (value, keys) =>
  value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));

// Reject content PostgreSQL JSONB cannot safely store, without altering what is reviewed.
const nonempty = (value, max) =>
  typeof value === 'string' && value.length <= max && value.trim().length > 0 &&
  value.isWellFormed() && !value.includes('\u0000');

export function validApprovalParameters(action, parameters) {
  switch (action) {
    case 'send_message':
      // Destination is intentionally not supplied by the caller.
      return exact(parameters, ['text']) && nonempty(parameters.text, 2000);
    case 'update_record':
      // The deal in the URL is the only proposed target.
      return exact(parameters, ['title']) && nonempty(parameters.title, 160);
    case 'change_budget':
      // Explicit currency and integer minor units avoid floating point ambiguity.
      return exact(parameters, ['campaignId', 'amountMinor', 'currency']) &&
        typeof parameters.campaignId === 'string' &&
        /^[A-Za-z0-9_-]{1,100}$/.test(parameters.campaignId) &&
        Number.isSafeInteger(parameters.amountMinor) && parameters.amountMinor > 0 &&
        ['ARS', 'USD'].includes(parameters.currency);
    default:
      return false;
  }
}
