const POLLUTED_OCR_ERROR_PATTERN =
  /(bill reader requires|configured gemini api key|settings\s*>\s*secrets|vercel\b.*environment variables|gemini api key error|gemini rate limit|quota reached while reading bills|requested gemini model is unavailable|api_key_invalid|api key not valid|permission_denied|resource_exhausted|invalid bill attachment format|unsupported bill file type|exceeds the 8 mb limit|could not read bill automatically|failed to read attached bill|failed to read expense bill|please attach or re-upload the bill photo|auto-read(?:ing)?\s+(?:fuel\s+)?(?:price|rate).*unavailable|bill photo attached\.)/i;

/**
 * Returns true if the stored OCR summary string is actually an error/diagnostic
 * message that was accidentally persisted into Google Sheets instead of a bill extraction.
 */
export function isPollutedBillOcrError(value?: string | null): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  return POLLUTED_OCR_ERROR_PATTERN.test(clean);
}

/**
 * Strips empty strings and accidentally-persisted OCR error messages from billExtractedSummary,
 * returning undefined so poisoned rows render cleanly.
 */
export function sanitizeBillExtractedSummary(value?: string | null): string | undefined {
  const clean = String(value || '').trim();
  if (!clean || isPollutedBillOcrError(clean)) {
    return undefined;
  }
  return clean;
}
