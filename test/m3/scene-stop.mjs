import { assertJudgeTextSafe } from '@eduharness-studio/engine';

const failureCodePattern = /^[a-z0-9][a-z0-9_.:-]{0,79}$/i;
const maxRawReasons = 32;
const maxReasons = 8;
const maxReasonLength = 220;

function isSafeDiagnosticText(text, credentials = []) {
  try {
    assertJudgeTextSafe(text, credentials);
    return true;
  } catch {
    return false;
  }
}

function sanitizeReason(value, credentials = []) {
  if (typeof value !== 'string') return undefined;
  if (!isSafeDiagnosticText(value, credentials)) return undefined;
  const normalized = value.replace(/[\r\n\t]+/g, ' ').trim();
  if (!normalized) return undefined;
  const bounded =
    normalized.length > maxReasonLength
      ? `${normalized.slice(0, maxReasonLength - 3)}...`
      : normalized;
  return isSafeDiagnosticText(bounded, credentials) ? bounded : undefined;
}

export function sanitizeFailureDetails(details, credentials = []) {
  if (!details || typeof details !== 'object') return {};
  const rawFailure = typeof details.failure === 'string' ? details.failure.trim() : undefined;
  const failure =
    rawFailure &&
    failureCodePattern.test(rawFailure) &&
    isSafeDiagnosticText(rawFailure, credentials)
      ? rawFailure
      : undefined;
  const reasons = [];
  if (Array.isArray(details.reasons)) {
    for (const entry of details.reasons.slice(0, maxRawReasons)) {
      const safe = sanitizeReason(entry, credentials);
      if (!safe) continue;
      reasons.push(safe);
      if (reasons.length >= maxReasons) break;
    }
  }
  return {
    ...(failure ? { failure } : {}),
    ...(reasons.length ? { reasons } : {}),
  };
}

function captureRawDetails(details) {
  if (!details || typeof details !== 'object') return undefined;
  const failure = typeof details.failure === 'string' ? details.failure : undefined;
  const reasons = Array.isArray(details.reasons)
    ? details.reasons.slice(0, maxRawReasons).filter((entry) => typeof entry === 'string')
    : undefined;
  if (failure === undefined && !reasons?.length) return undefined;
  return { failure, reasons };
}

// Only errors raised at a known scene boundary are eligible for live continuation.
export class SceneStop extends Error {
  #rawDetails;

  constructor(status, reason, responseUrl, details) {
    super(reason);
    this.status = status;
    this.responseUrl = responseUrl;
    this.#rawDetails = captureRawDetails(details);
  }

  safeDetails(credentials = []) {
    return sanitizeFailureDetails(this.#rawDetails, credentials);
  }
}
